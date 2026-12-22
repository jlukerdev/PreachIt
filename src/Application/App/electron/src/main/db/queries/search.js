'use strict';

/**
 * Unified search (search:query): a scripture reference at the start of the
 * query gives the passage section; the rest of the query is full-text
 * searched (sermons_fts, via src/main/db/fts.js) and also narrows the
 * passage hits; entity chips and facets come with it.
 */

const fts = require('../fts');
const {
  FILTER_SQL, PLANNED_SQL, DATE_KEY_SQL, filterParams, intOption, sortOption, sermonRowsById, asciiLower, byDate, uniqueNames,
  SERIES_NAME_SQL,
} = require('./common');
const { passageHits, countByRole, toPassageRef, overlapMatches } = require('./passage');
const { suggestText } = require('./suggest');

/** @typedef {import('./types').SearchParams} SearchParams */
/** @typedef {import('./types').SearchResult} SearchResult */

const MAX_QUERY_LENGTH = 500;
const MAX_TOPIC_ENTITIES = 8;
const MAX_SERIES_ENTITIES = 5;

// Every sermon matching, with its bm25 score (ranked and paged in JS: the
// library is a few hundred sermons, and facets need the whole set anyway)
const TEXT_MATCH_SQL = `
SELECT sermons_fts.rowid AS id, ${fts.BM25_SQL} AS score, ${DATE_KEY_SQL} AS date_key, s.title,
       ${PLANNED_SQL} AS planned
FROM sermons_fts
JOIN v_sermons s ON s.id = sermons_fts.rowid
WHERE sermons_fts MATCH :match AND ${FILTER_SQL}
`;

const MARKS = `'${fts.MARK_OPEN}', '${fts.MARK_CLOSE}'`;
const BODY_INDEX = fts.FTS_COLUMNS.indexOf('body');
const SNIPPET_SQL = `
SELECT rowid AS id,
       ${fts.FTS_COLUMNS.map((column, i) => (column === 'body' ? null
    : `highlight(sermons_fts, ${i}, ${MARKS}) AS h_${column}`)).filter(Boolean).join(',\n       ')},
       snippet(sermons_fts, ${BODY_INDEX}, ${MARKS}, '…', 24) AS s_body,
       snippet(sermons_fts, -1, ${MARKS}, '…', 24) AS s_best
FROM sermons_fts
WHERE sermons_fts MATCH :match AND rowid IN (SELECT value FROM json_each(:ids))
`;

// Facet counts over a set of sermon ids, one statement
const FACETS_SQL = `
WITH ids(id) AS (SELECT DISTINCT value FROM json_each(:ids)),
picked AS (SELECT s.* FROM v_sermons s JOIN ids ON ids.id = s.id)
SELECT 'year' AS facet, preached_year AS value, NULL AS label,
       NULL AS extra, COUNT(*) AS count
FROM picked WHERE preached_year IS NOT NULL GROUP BY 2
UNION ALL
SELECT 'location', preached_location, NULL, NULL, COUNT(*)
FROM picked WHERE preached_location IS NOT NULL AND preached_location != '' GROUP BY 2
UNION ALL
SELECT 'series', p.series_id, ${SERIES_NAME_SQL}, NULL, COUNT(*)
FROM picked p JOIN series ser ON ser.id = p.series_id GROUP BY 2
UNION ALL
SELECT 'book', b.id, b.book_name, b.testament, COUNT(DISTINCT r.sermon_id)
FROM scripture_refs r JOIN ids ON ids.id = r.sermon_id JOIN bible_books b ON b.id = r.book_id
GROUP BY b.id
`;

// Topic and series names with their sermon counts
const TOPIC_NAMES_SQL = `
SELECT t.name, COUNT(*) AS count, SUM(${PLANNED_SQL}) AS plannedCount,
       (SELECT group_concat(a.alias, char(1)) FROM topic_aliases a WHERE a.topic_id = t.id) AS aliases
FROM topics t
JOIN sermon_topics st ON st.topic_id = t.id
JOIN v_sermons s ON s.id = st.sermon_id AND ${FILTER_SQL}
GROUP BY t.id
`;
const SERIES_NAMES_SQL = `
SELECT ser.id, ${SERIES_NAME_SQL} AS name, ser.name AS plain_name, COUNT(*) AS count, SUM(${PLANNED_SQL}) AS plannedCount
FROM series ser JOIN v_sermons s ON s.series_id = ser.id AND ${FILTER_SQL}
GROUP BY ser.id
`;

/**
 * Full-text hits for `text` under the filters.
 * @returns {{hits: import('./types').TextHit[], total: number, plannedCount: number, mode: 'all'|'any'|null, ids: number[]}}
 */
function textSearch(svc, text, { params, sort, limit, offset, keep = null }) {
  const none = { hits: [], total: 0, plannedCount: 0, mode: null, ids: [], matchedIds: [] };
  if (!text || !svc.hasSearchIndex()) return none;
  const { all, any } = fts.buildMatchQueries(text);
  if (!all) return none;

  const stmt = svc.statement(TEXT_MATCH_SQL);
  let mode = 'all';
  let match = all;
  let rows = stmt.all({ ...params, match });
  if (rows.length === 0 && any) {
    mode = 'any';
    match = any;
    rows = stmt.all({ ...params, match });
  }
  // `keep` narrows the rows after the all/any choice, so a narrowed search
  // uses the same mode as the one it narrows (matchedIds: before narrowing)
  const matchedIds = rows.map((r) => r.id);
  if (keep) rows = rows.filter((r) => keep(r.id));
  if (sort === 'newest' || sort === 'oldest') {
    const dir = sort === 'newest' ? -1 : 1;
    rows.sort((a, b) => byDate(a.date_key, b.date_key, dir) || a.score - b.score || a.id - b.id);
  } else {
    rows.sort((a, b) => a.score - b.score || a.id - b.id);
  }

  const page = rows.slice(offset, offset + limit);
  const ids = page.map((r) => r.id);
  const marked = new Map(ids.length
    ? svc.statement(SNIPPET_SQL).all({ match, ids: JSON.stringify(ids) }).map((r) => [r.id, r])
    : []);
  const sermons = sermonRowsById(svc, ids, params.f_today);
  const hits = page.map(({ id, score }) => {
    const m = marked.get(id) || {};
    return {
      ...sermons.get(id),
      snippet: fts.markedToHtml(fts.hasMark(m.s_body) ? m.s_body : m.s_best),
      matchedIn: fts.FTS_COLUMNS.filter((column) =>
        fts.hasMark(column === 'body' ? m.s_body : m[`h_${column}`])),
      score,
    };
  });
  return { hits, total: rows.length, plannedCount: rows.filter((r) => r.planned).length, mode, ids: rows.map((r) => r.id), matchedIds };
}

/**
 * Facet counts over a result set.
 * @param {'text'|'passage'} source
 * @param {number[]} ids
 * @returns {import('./types').Facets}
 */
function facetsFor(svc, source, ids) {
  const facets = { source, years: [], locations: [], series: [], books: [] };
  if (ids.length === 0) return facets;
  for (const row of svc.statement(FACETS_SQL).all({ ids: JSON.stringify(ids) })) {
    if (row.facet === 'year') facets.years.push({ value: row.value, count: row.count });
    else if (row.facet === 'location') facets.locations.push({ value: row.value, count: row.count });
    else if (row.facet === 'series') facets.series.push({ id: row.value, name: row.label, count: row.count });
    else facets.books.push({ id: row.value, name: row.label, testament: row.extra, count: row.count });
  }
  const byCount = (key) => (a, b) => b.count - a.count || (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);
  facets.years.sort((a, b) => b.value - a.value);
  facets.locations.sort(byCount('value'));
  facets.series.sort(byCount('name'));
  facets.books.sort((a, b) => a.id - b.id);
  return facets;
}

/** Words to match entity names with: letters/digits only, 2+ characters, lower-cased. */
function entityWords(text) {
  return asciiLower(text).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
}

/**
 * Topic and series names containing every word.
 * @returns {{topics: import('./types').EntityTopic[], series: import('./types').EntitySeries[]}}
 */
function findEntities(svc, text, includeArchived) {
  const words = entityWords(text);
  if (words.length === 0) return { topics: [], series: [] };
  const params = filterParams({ includeArchived });
  const matches = (name) => {
    const lower = asciiLower(name);
    return words.every((w) => lower.includes(w));
  };
  // An exact name first, then the most used
  const whole = words.join(' ');
  const exact = (name) => (entityWords(name).join(' ') === whole ? 0 : 1);
  // (a series also by its own name, when it is shown with its year)
  const exactness = (e) => Math.min(exact(e.name), exact(e.plain_name ?? e.name));
  const rank = (a, b) => exactness(a) - exactness(b) || b.count - a.count
    || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  // A topic is found by its name or by an old term merged into it (an alias)
  const topics = svc.statement(TOPIC_NAMES_SQL).all(params)
    .filter((t) => matches(t.name) || (t.aliases ? t.aliases.split('\u0001').some(matches) : false))
    .map(({ name, count, plannedCount }) => ({ name, count, plannedCount }))
    .sort(rank).slice(0, MAX_TOPIC_ENTITIES);
  const series = svc.statement(SERIES_NAMES_SQL).all(params)
    .filter((s) => matches(s.name)).sort(rank).slice(0, MAX_SERIES_ENTITIES)
    .map(({ id, name, count, plannedCount }) => ({ id, name, count, plannedCount }));
  return { topics, series };
}

/**
 * One search across passages, text and names.
 * @param {*} svc DatabaseService
 * @param {SearchParams} [params]
 * @returns {SearchResult}
 */
function searchUnified(svc, params = {}) {
  const q = String(params.q ?? '').slice(0, MAX_QUERY_LENGTH);
  const filters = params.filters || {};
  const filterArgs = filterParams(filters);
  const sort = sortOption(params.sort, ['relevance', 'newest', 'oldest'], 'relevance');
  const limit = intOption(params.limit, 1, 500, 50);
  const offset = intOption(params.offset, 0, Number.MAX_SAFE_INTEGER, 0);

  let text = q.trim();
  let passage = null;
  const parser = text ? svc.getScriptureParser() : null;
  const prefix = parser ? parser.findReferencePrefix(text) : null;
  if (prefix && prefix.refs.length) {
    text = prefix.rest;
    const refs = prefix.refs.map(toPassageRef);
    const all = text && svc.hasSearchIndex() ? fts.buildMatchQueries(text).all : null;
    const hits = passageHits(svc, refs, { params: filterArgs, match: all, sort });
    const passageTotal = all
      ? overlapMatches(svc, prefix.refs, { params: filterArgs }).length
      : hits.length;
    passage = {
      refs,
      display: refs.map((r) => r.display).join('; '),
      error: null,
      hits,
      total: hits.length,
      byRole: countByRole(hits),
      passageTotal,
      textFilter: all ? text : null,
    };
  }

  const found = textSearch(svc, text, { params: filterArgs, sort, limit, offset });
  // Nothing has every word: offer the query with misspelt words corrected
  let suggestion = null;
  if (text && (found.total === 0 || found.mode === 'any')) {
    const corrected = suggestText(svc, text, filterArgs, { anyFound: found.total > 0 });
    const whole = q.trim();
    const head = whole.endsWith(text) ? whole.slice(0, whole.length - text.length) : '';
    if (corrected) suggestion = head + corrected;
  }
  // Name chips: the text's positive terms (not -exclusions); for a bare
  // passage ("Romans 8"), its book names
  const entityText = text
    ? fts.parseQuery(text).groups.flat().map((t) => t.text).join(' ')
    : passage ? uniqueNames(passage.refs.map((r) => r.book)).join(' ') : '';
  const entities = findEntities(svc, entityText, !!filters.includeArchived);

  let facets = null;
  if (found.mode) facets = facetsFor(svc, 'text', found.ids);
  else if (passage) facets = facetsFor(svc, 'passage', passage.hits.map((h) => h.id));

  return {
    query: { q, passage: passage ? passage.display : null, text },
    passage,
    text: { hits: found.hits, total: found.total, plannedCount: found.plannedCount, mode: found.mode, suggestion },
    entities,
    facets,
  };
}

module.exports = { searchUnified, textSearch, facetsFor, findEntities };
