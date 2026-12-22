'use strict';

/**
 * Reading sermon text, for the chat's tools (src/main/chat/tools.js):
 * - sermonText: a sermon's body (sermon_text.body) a page at a time;
 * - searchSnippets: a few sentences around each full-text match.
 * Plain text out, never HTML: what these return goes to Claude, not to the
 * page.
 */

const fts = require('../fts');
const { FILTER_SQL, filterParams, intOption, isPlanned, PLANNED_SQL } = require('./common');

/** @typedef {import('./types').SermonTextPage} SermonTextPage */
/** @typedef {import('./types').SnippetParams} SnippetParams */
/** @typedef {import('./types').SnippetResult} SnippetResult */

const PAGE_CHARS = 12000;
const MIN_PAGE_CHARS = 1000;
const MAX_PAGE_CHARS = 50000;

/**
 * Markers around a match in a snippet: readable for Claude, not markup.
 * snippet() marks with fts.js's control characters (which .docx text can't
 * hold); they become these once any « » of the sermon's own are made plain
 * quotes, so a marker is always a match.
 */
const SNIPPET_OPEN = '«';
const SNIPPET_CLOSE = '»';
const SNIPPET_TOKENS = 32;
const MAX_SNIPPETS = 50;
const MAX_IDS = 500;

const TEXT_SQL = `
SELECT s.id, s.title, s.archived, s.preached_date, s.preached_year, st.body
FROM v_sermons s
LEFT JOIN sermon_text st ON st.sermon_id = s.id
WHERE s.id = :id
`;

function positiveId(value, what = 'sermon id') {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`Invalid ${what}`);
  return value;
}

/**
 * Where a page ending near `limit` should end: after the last line break in
 * its second half, else after the last space, else at `limit` (never inside
 * a surrogate pair).
 */
function pageEnd(body, start, limit) {
  const half = start + Math.floor((limit - start) / 2);
  const newline = body.lastIndexOf('\n', limit - 1);
  if (newline >= half) return newline + 1;
  const space = body.lastIndexOf(' ', limit - 1);
  if (space >= half) return space + 1;
  const code = body.charCodeAt(limit - 1);
  return code >= 0xd800 && code <= 0xdbff ? limit - 1 : limit;
}

/**
 * A page of a sermon's body text, breaking at a paragraph near maxChars.
 * Archived sermons are readable by id (flagged). null when there is no such
 * sermon; a sermon with no stored text gives an empty page.
 * @param {*} svc
 * @param {number} id
 * @param {{offset?: number, maxChars?: number}} [options]
 * @returns {SermonTextPage|null}
 */
function sermonText(svc, id, options = {}) {
  const row = svc.statement(TEXT_SQL).get({ id: positiveId(id) });
  if (!row) return null;
  // A document that gave no text can still have a row: blank counts as none
  const hasText = typeof row.body === 'string' && row.body.trim() !== '';
  const body = hasText ? row.body : '';
  const total = body.length;
  const maxChars = intOption(options.maxChars, MIN_PAGE_CHARS, MAX_PAGE_CHARS, PAGE_CHARS);
  let offset = intOption(options.offset, 0, total, 0);
  // Never start inside a surrogate pair (an offset Claude made up)
  const first = body.charCodeAt(offset);
  if (first >= 0xdc00 && first <= 0xdfff && offset > 0) offset += 1;
  const limit = offset + maxChars;
  const end = limit >= total ? total : pageEnd(body, offset, limit);
  return {
    id: row.id,
    title: row.title,
    date: row.preached_date ?? null,
    year: row.preached_year ?? null,
    archived: !!row.archived,
    planned: isPlanned(row.preached_date, row.preached_year),
    hasText,
    text: body.slice(offset, end),
    offset,
    nextOffset: end < total ? end : null,
    totalChars: total,
  };
}

const BODY_INDEX = fts.FTS_COLUMNS.indexOf('body');
const MARKS = `'${fts.MARK_OPEN}', '${fts.MARK_CLOSE}'`;

/** snippet() output as plain text with « » around the matches */
const LENGTH_SQL = 'SELECT body FROM sermon_text WHERE sermon_id = :id';

/**
 * How many characters of text a sermon has (0 for none), counted as
 * sermonText counts them (UTF-16 code units, not SQLite's code points), so
 * it agrees with totalChars and the page offsets.
 */
function sermonTextLength(svc, id) {
  const row = svc.statement(LENGTH_SQL).get({ id: positiveId(id) });
  return row && typeof row.body === 'string' && row.body.trim() !== '' ? row.body.length : 0;
}

function readableSnippet(text) {
  return String(text ?? '')
    .replace(/[«»]/g, '"')
    .split(fts.MARK_OPEN).join(SNIPPET_OPEN)
    .split(fts.MARK_CLOSE).join(SNIPPET_CLOSE);
}

// Every matching sermon, with its score (ranked in JS, as search:query does)
const MATCH_SQL = `
SELECT sermons_fts.rowid AS id, ${fts.BM25_SQL} AS score, ${PLANNED_SQL} AS planned
FROM sermons_fts
JOIN v_sermons s ON s.id = sermons_fts.rowid
WHERE sermons_fts MATCH :match AND ${FILTER_SQL}
  AND (:ids IS NULL OR s.id IN (SELECT value FROM json_each(:ids)))
`;

// The snippets for one page of them: from the body, or (when the match is
// only in the title, summary, topics…) from the best column
const SNIPPET_SQL = `
SELECT sermons_fts.rowid AS id, s.title, s.preached_date, s.preached_year, s.archived,
       snippet(sermons_fts, ${BODY_INDEX}, ${MARKS}, '…', ${SNIPPET_TOKENS}) AS s_body,
       snippet(sermons_fts, -1, ${MARKS}, '…', ${SNIPPET_TOKENS}) AS s_best
FROM sermons_fts
JOIN v_sermons s ON s.id = sermons_fts.rowid
WHERE sermons_fts MATCH :match AND sermons_fts.rowid IN (SELECT value FROM json_each(:ids))
`;

function idList(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw new Error('sermonIds must be a list');
  const ids = [...new Set(value.map((v) => positiveId(v)))];
  if (ids.length > MAX_IDS) throw new Error(`At most ${MAX_IDS} sermon ids at a time`);
  return ids;
}

/**
 * Full-text matches with the words around them. The query is read as the
 * Search page reads it (src/main/db/fts.js): words ANDed, "phrases", -word;
 * when nothing has every word, any word (mode 'any'). Sermons named in
 * sermonIds are searched even when archived (as sermonText reads them);
 * otherwise archived ones are left out unless filters.includeArchived.
 * @param {*} svc
 * @param {SnippetParams} params
 * @returns {SnippetResult}
 */
function searchSnippets(svc, params = {}) {
  const q = typeof params.q === 'string' ? params.q : '';
  const limit = intOption(params.limit, 1, MAX_SNIPPETS, 10);
  const ids = idList(params.sermonIds);
  const empty = { query: q, mode: null, total: 0, plannedCount: 0, truncated: false, hits: [] };
  if (!q.trim() || (ids && ids.length === 0) || !svc.hasSearchIndex()) return empty;
  const { all, any } = fts.buildMatchQueries(q);
  if (!all) return empty;

  const filters = filterParams(params.filters);
  if (ids) filters.f_archived = 1;
  const base = { ...filters, ids: ids ? JSON.stringify(ids) : null };
  const stmt = svc.statement(MATCH_SQL);
  let mode = 'all';
  let match = all;
  let rows = stmt.all({ ...base, match });
  if (rows.length === 0 && any) {
    mode = 'any';
    match = any;
    rows = stmt.all({ ...base, match });
  }
  if (!rows.length) return empty;
  rows.sort((a, b) => a.score - b.score || a.id - b.id);
  const page = rows.slice(0, limit);
  const byId = new Map(svc.statement(SNIPPET_SQL)
    .all({ match, ids: JSON.stringify(page.map((r) => r.id)) })
    .map((r) => [r.id, r]));
  const hits = [];
  for (const { id } of page) {
    // Gone between the two statements (the indexer may be writing)
    const r = byId.get(id);
    if (!r) continue;
    const inBody = fts.hasMark(r.s_body);
    hits.push({
      id,
      title: r.title,
      date: r.preached_date ?? null,
      year: r.preached_year ?? null,
      archived: !!r.archived,
      planned: isPlanned(r.preached_date, r.preached_year, filters.f_today),
      inBody,
      snippet: readableSnippet(inBody ? r.s_body : r.s_best),
    });
  }
  return { query: q, mode, total: rows.length, plannedCount: rows.filter((r) => r.planned).length, truncated: rows.length > page.length, hits };
}

const SUMMARIES_SQL = `
SELECT s.id, s.summary, (trim(IFNULL(st.body, '')) <> '') AS has_text
FROM v_sermons s
LEFT JOIN sermon_text st ON st.sermon_id = s.id
WHERE s.id IN (SELECT value FROM json_each(:ids))
`;

/**
 * Summaries (as edited) for some sermons, and whether each has text to read:
 * id → {summary, hasText}
 * @returns {Map<number, {summary: string|null, hasText: boolean}>}
 */
function sermonSummaries(svc, ids) {
  if (!ids.length) return new Map();
  return new Map(svc.statement(SUMMARIES_SQL).all({ ids: JSON.stringify(ids) })
    .map((r) => [r.id, { summary: r.summary ?? null, hasText: !!r.has_text }]));
}

module.exports = { sermonText, sermonTextLength, searchSnippets, sermonSummaries, PAGE_CHARS, SNIPPET_OPEN, SNIPPET_CLOSE };
