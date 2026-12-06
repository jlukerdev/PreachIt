'use strict';

/**
 * "Did you mean": when no sermon has every searched word, replace each searched
 * word that occurs nowhere in the library with the closest word that does
 * (edit distance, then how common it is), and offer the corrected query if
 * it finds something.
 *
 * The vocabulary is built from the searchable text (v_search_docs: what the
 * full-text index holds) the first time it is needed on a connection, and
 * reused until the database is reopened (main reopens it after indexing).
 * Words are the documents' own spellings, not the index's porter stems, so a
 * suggestion is always a real word.
 */

const fts = require('../fts');
const { FILTER_SQL } = require('./common');

const MIN_WORD = 3;
const MAX_WORD = 24;

const DOCS_SQL = `
SELECT title, summary, topics, scriptures, application_points, series, body FROM v_search_docs
`;
const TERM_HITS_SQL = 'SELECT COUNT(*) AS n FROM sermons_fts WHERE sermons_fts MATCH :match';
const FILTERED_HITS_SQL = `
SELECT COUNT(*) AS n FROM sermons_fts JOIN v_sermons s ON s.id = sermons_fts.rowid
WHERE sermons_fts MATCH :match AND ${FILTER_SQL}
`;

const vocabularies = new WeakMap();

// Lower-case and strip accents, as the index's unicode61 tokenizer does
const fold = (word) => word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * Word → occurrences across the searchable text, bucketed by length.
 * @returns {Map<number, Array<[string, number]>>}
 */
function vocabulary(svc) {
  const key = svc.db;
  if (vocabularies.has(key)) return vocabularies.get(key);
  const counts = new Map();
  for (const row of svc.statement(DOCS_SQL).iterate()) {
    for (const value of Object.values(row)) {
      if (!value) continue;
      // Contractions whole ("didn't", not "didn" + "t"), so a fragment is never offered
      for (const [word] of String(value).matchAll(/\p{L}+(?:['’]\p{L}+)*/gu)) {
        if (word.length < MIN_WORD || word.length > MAX_WORD) continue;
        const w = fold(word).replace(/’/g, "'");
        counts.set(w, (counts.get(w) || 0) + 1);
      }
    }
  }
  const byLength = new Map();
  for (const entry of counts) {
    const list = byLength.get(entry[0].length) || [];
    list.push(entry);
    byLength.set(entry[0].length, list);
  }
  vocabularies.set(key, byLength);
  return byLength;
}

/**
 * Edit distance with adjacent transpositions (optimal string alignment),
 * or max + 1 once it is certain to exceed `max`.
 */
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d = Math.min(d, prev2[j - 2] + 1);
      }
      row.push(d);
      if (d < best) best = d;
    }
    if (best > max) return max + 1;
    prev2 = prev;
    prev = row;
  }
  return prev[b.length];
}

/** The closest common word to `word`, or null when none is close enough. */
function closestWord(svc, word) {
  const w = fold(word);
  const max = w.length <= 4 ? 1 : 2;
  const byLength = vocabulary(svc);
  let best = null;
  for (let len = w.length - max; len <= w.length + max; len += 1) {
    for (const [candidate, count] of byLength.get(len) || []) {
      const d = editDistance(w, candidate, max);
      if (d > max) continue;
      if (!best || d < best.d || (d === best.d && count > best.count)) best = { word: candidate, d, count };
    }
  }
  return best ? best.word : null;
}

/** Whether a single word occurs anywhere in the index (as typed, or as a prefix while being typed). */
function wordOccurs(svc, term) {
  const stmt = svc.statement(TERM_HITS_SQL);
  const exact = stmt.get({ match: `"${term.text}"` }).n > 0;
  return exact || (term.prefix && stmt.get({ match: `"${term.text}"*` }).n > 0);
}

/** The replacement in the typed word's case: "Salvaton" → "Salvation", "GRASE" → "GRACE". */
function matchCase(typed, word) {
  if (typed.length > 1 && typed === typed.toUpperCase()) return word.toUpperCase();
  if (typed[0] === typed[0].toUpperCase()) return word[0].toUpperCase() + word.slice(1);
  return word;
}

/**
 * A corrected version of `text` that finds sermons under the filters, or null.
 * @param {*} svc DatabaseService
 * @param {string} text  the text part of a search (no leading reference)
 * @param {object} params  filterParams() of the search's filters
 * @param {{anyFound?: boolean}} [options] anyFound: the search already found
 *   sermons with any of the words, so the correction must find one with all
 *   of them (else it would find nothing new)
 * @returns {string|null}
 */
function suggestText(svc, text, params, { anyFound = false } = {}) {
  if (!text || !svc.hasSearchIndex()) return null;
  // Only the words searched for: phrases and exclusions stay as typed
  const replacements = [];
  for (const term of fts.parseQuery(text).groups.flat()) {
    if (term.phrase || !/^\p{L}+$/u.test(term.text) || term.text.length < MIN_WORD) continue;
    if (wordOccurs(svc, term)) continue;
    const replacement = closestWord(svc, term.text);
    if (!replacement || replacement === fold(term.text)) continue;
    replacements.push({ start: term.start, end: term.start + term.text.length, word: matchCase(term.text, replacement) });
  }
  if (!replacements.length) return null;
  let corrected = text;
  for (const r of replacements.sort((a, b) => b.start - a.start)) {
    corrected = corrected.slice(0, r.start) + r.word + corrected.slice(r.end);
  }
  const { all, any } = fts.buildMatchQueries(corrected.trimEnd() + ' ');
  const stmt = svc.statement(FILTERED_HITS_SQL);
  const finds = (match) => !!match && stmt.get({ ...params, match }).n > 0;
  return finds(all) || (!anyFound && finds(any)) ? corrected.trim() : null;
}

/** Drop the cached vocabulary (after a write that changes the searchable text, e.g. a topic rename). */
function forgetVocabulary(svc) {
  if (svc.db) vocabularies.delete(svc.db);
}

module.exports = { suggestText, editDistance, closestWord, vocabulary, forgetVocabulary };
