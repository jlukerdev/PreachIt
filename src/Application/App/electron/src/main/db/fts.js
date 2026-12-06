'use strict';

/**
 * Full-text search helpers for the `sermons_fts` FTS5 index (schema:
 * src/Application/Indexer/migrations/m0005_search.py).
 *
 * User input never reaches MATCH as-is. `parseQuery` reads it as:
 * - words, ANDed;
 * - `"quoted phrases"` (an unclosed quote runs to the end);
 * - `-word` / `-"phrase"` (or `NOT word`) to exclude;
 * - `OR` (upper case) between words or groups of words; `AND` is accepted
 *   and ignored.
 * Every word and phrase becomes an FTS5 string ("..."), so no punctuation can
 * be read as FTS5 syntax; pieces with nothing searchable in them (no letter,
 * digit or private-use character, which is what the unicode61 tokenizer
 * indexes) are dropped. When the input ends with a positive word (or a
 * phrase whose quote isn't closed yet), with no space after it, that term
 * matches as a prefix (`"wor"*`, `"prodigal so"*`), for search-as-you-type;
 * "faith " or "faith OR" don't.
 *
 * @example
 *   const { buildMatchQueries } = require('./fts');
 *   buildMatchQueries('faith works');
 *   // { all: '"faith" "works"*', any: '"faith" OR "works"*' }
 *   buildMatchQueries('"prodigal son" -elder');
 *   // { all: '("prodigal son") NOT "elder"', any: null }
 */

/** Index columns, in order. Must match the sermons_fts definition. */
const FTS_COLUMNS = ['title', 'summary', 'topics', 'scriptures', 'application_points', 'series', 'body'];

/** bm25() weight per column (a title hit counts 10x a body hit). */
const BM25_WEIGHTS = {
  title: 10,
  summary: 3,
  topics: 5,
  scriptures: 6,
  application_points: 2,
  series: 2,
  body: 1,
};

/** `bm25(sermons_fts, 10, 3, ...)`: the weights in column order. */
const BM25_SQL = `bm25(sermons_fts, ${FTS_COLUMNS.map((c) => BM25_WEIGHTS[c]).join(', ')})`;

/**
 * Match markers passed to snippet()/highlight(). Control characters can't
 * occur in .docx text (XML forbids them), so they can't be confused with the
 * document's own text; `markedToHtml` turns them into <mark> tags.
 */
const MARK_OPEN = '\u0002';
const MARK_CLOSE = '\u0003';

const MAX_INPUT_LENGTH = 500;
const MAX_TERMS = 32;
const SEARCHABLE = /[\p{L}\p{N}\p{Co}]/u;
const QUOTES = /["“”„]/;
const SPACE = /\s/;

/**
 * @typedef {Object} Term
 * @property {string} text    the word or phrase as typed (never contains '"')
 * @property {boolean} phrase came from "quotes"
 * @property {boolean} prefix match as a prefix (only ever the last term)
 * @property {number} start   where `text` begins in the input
 *
 * @typedef {Object} ParsedQuery
 * @property {Term[][]} groups  OR-separated groups of ANDed terms (no empty groups)
 * @property {Term[]} excludes  terms no result may contain
 */

/** Split input into raw words and phrases. */
function scan(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (SPACE.test(ch)) {
      i += 1;
      continue;
    }
    if (QUOTES.test(ch)) {
      let end = i + 1;
      while (end < text.length && !QUOTES.test(text[end])) end += 1;
      tokens.push({ kind: 'phrase', text: text.slice(i + 1, end), open: end >= text.length, start: i + 1 });
      i = end + 1;
      continue;
    }
    let end = i;
    while (end < text.length && !SPACE.test(text[end]) && !QUOTES.test(text[end])) end += 1;
    const word = text.slice(i, end);
    if (/^-+$/.test(word) && end < text.length && QUOTES.test(text[end])) {
      tokens.push({ kind: 'minus' }); // -"phrase"
    } else {
      tokens.push({ kind: 'word', text: word, start: i });
    }
    i = end;
  }
  return tokens;
}

/**
 * Read search input into groups of terms and exclusions.
 * @param {string} input
 * @returns {ParsedQuery}
 */
function parseQuery(input) {
  const text = String(input ?? '').slice(0, MAX_INPUT_LENGTH);
  const groups = [[]];
  const excludes = [];
  let negateNext = false;
  let last = null; // the last token, when it was a kept positive term
  let count = 0;

  for (const token of scan(text)) {
    last = null;
    if (token.kind === 'minus') {
      negateNext = true;
      continue;
    }
    if (token.kind === 'word') {
      if (token.text === 'OR') {
        if (groups[groups.length - 1].length > 0) groups.push([]);
        negateNext = false;
        continue;
      }
      if (token.text === 'AND') continue;
      if (token.text === 'NOT') {
        negateNext = true;
        continue;
      }
    }

    let termText = token.text;
    let start = token.start;
    let negated = negateNext;
    negateNext = false;
    if (token.kind === 'word' && termText.startsWith('-')) {
      negated = true;
      const stripped = termText.replace(/^-+/, '');
      start += termText.length - stripped.length;
      termText = stripped;
    }
    if (!SEARCHABLE.test(termText) || count >= MAX_TERMS) continue;
    count += 1;

    const term = { text: termText, phrase: token.kind === 'phrase', prefix: false, start };
    (negated ? excludes : groups[groups.length - 1]).push(term);
    if (!negated) last = { term, open: !!token.open };
  }

  // Only a term still being typed is a prefix: the input ends with it (no
  // trailing space, operator or dropped punctuation), and a phrase only
  // while its quote is open
  if (last && !SPACE.test(text.slice(-1)) && (!last.term.phrase || last.open)) last.term.prefix = true;
  return { groups: groups.filter((g) => g.length > 0), excludes };
}

/** A term as an FTS5 string, e.g. `"son"*`. */
function formatTerm(term) {
  return `"${term.text.replace(/"/g, '""')}"${term.prefix ? '*' : ''}`;
}

/**
 * The FTS5 MATCH expression for a parsed query, or null when there is
 * nothing to search for (empty input, punctuation only, or only exclusions).
 * @param {ParsedQuery} parsed
 * @param {{any?: boolean}} [options] any: OR every term together instead
 * @returns {string|null}
 */
function toMatchExpression(parsed, { any = false } = {}) {
  const { groups, excludes } = parsed;
  if (groups.length === 0) return null;

  let positive;
  if (any) {
    positive = groups.flat().map(formatTerm).join(' OR ');
  } else if (groups.length === 1) {
    positive = groups[0].map(formatTerm).join(' ');
  } else {
    positive = groups.map((g) => `(${g.map(formatTerm).join(' ')})`).join(' OR ');
  }
  if (excludes.length === 0) return positive;
  return `(${positive})${excludes.map((t) => ` NOT ${formatTerm(t)}`).join('')}`;
}

/**
 * MATCH expressions for search input: `all` (as typed: words ANDed) and
 * `any` (every word ORed, the fallback when `all` finds nothing; null when
 * it would be the same query).
 * @param {string} input
 * @returns {{all: string|null, any: string|null, parsed: ParsedQuery}}
 */
function buildMatchQueries(input) {
  const parsed = parseQuery(input);
  const all = toMatchExpression(parsed);
  const any = toMatchExpression(parsed, { any: true });
  return { all, any: any === all ? null : any, parsed };
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * snippet()/highlight() output (with MARK_OPEN/MARK_CLOSE) as HTML: all
 * text escaped, matches wrapped in <mark>…</mark>, which are the only tags.
 * @param {string|null} text
 * @returns {string}
 */
function markedToHtml(text) {
  if (text === null || text === undefined) return '';
  return escapeHtml(String(text))
    .split(MARK_OPEN).join('<mark>')
    .split(MARK_CLOSE).join('</mark>');
}

/** Whether snippet()/highlight() output marks a match. */
function hasMark(text) {
  return typeof text === 'string' && text.includes(MARK_OPEN);
}

module.exports = {
  FTS_COLUMNS,
  BM25_WEIGHTS,
  BM25_SQL,
  MARK_OPEN,
  MARK_CLOSE,
  parseQuery,
  toMatchExpression,
  buildMatchQueries,
  markedToHtml,
  hasMark,
};
