'use strict';

/**
 * Scripture queries over `scripture_refs`: the passage (overlap) query,
 * per-book and per-chapter counts, and parsing input into passages.
 *
 * Counts and the passage query agree by construction: a book or chapter
 * count is the number of sermons the overlap query returns for that whole
 * book or chapter under the same filters. Only parsed references take part
 * (an unparsed one has no position).
 */

const { formatReference, BOOK_FACTOR, CHAPTER_FACTOR } = require('../scripture');
const {
  ROLE_WEIGHT, ROLES, FILTER_SQL, DATE_KEY_SQL, filterParams, sortOption, sermonRowsById, byDate, byText,
} = require('./common');

/** @typedef {import('./types').PassageRef} PassageRef */
/** @typedef {import('./types').PassageResult} PassageResult */
/** @typedef {import('./types').Filters} Filters */

const roleWeightSql = (t) =>
  `CASE ${t}.role WHEN 'main' THEN 3 WHEN 'reading' THEN 2 WHEN 'supporting' THEN 1 ELSE 0 END`;

/**
 * The overlap query. `:ranges` is a JSON array of [qs, qe, qso, qeo]
 * (positions and canon verse numbers of each searched range). One row per
 * sermon passing the filters, with its best match (role, then relevance =
 * overlap / union in verses, then narrowest, then citation order) and all
 * its matches.
 */
function overlapSql(withText) {
  return `
WITH q(qs, qe, qso, qeo) AS (
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'),
           json_extract(value, '$[2]'), json_extract(value, '$[3]')
    FROM json_each(:ranges)
),
m AS (
    SELECT r.id, r.sermon_id, r.role, r.display, r.context, r.ordinal,
           ${roleWeightSql('r')} AS role_w,
           r.end_ord - r.start_ord + 1 AS width,
           MAX((MIN(r.end_ord, q.qeo) - MAX(r.start_ord, q.qso) + 1) * 1.0
               / (q.qeo - q.qso + 1)) AS coverage,
           MAX((MIN(r.end_ord, q.qeo) - MAX(r.start_ord, q.qso) + 1) * 1.0
               / (MAX(r.end_ord, q.qeo) - MIN(r.start_ord, q.qso) + 1)) AS relevance
    FROM q
    JOIN scripture_refs r ON r.start_idx <= q.qe AND r.end_idx >= q.qs
    GROUP BY r.id
),
best AS (
    SELECT m.*, ROW_NUMBER() OVER (
        PARTITION BY m.sermon_id
        ORDER BY m.role_w DESC, m.relevance DESC, m.width ASC, m.ordinal) AS rn
    FROM m
),
agg AS (
    SELECT sermon_id, json_group_array(json_object(
        'ref', display, 'role', role, 'context', context, 'ordinal', ordinal,
        'coverage', coverage, 'relevance', relevance, 'width', width)) AS matches
    FROM m
    GROUP BY sermon_id
)
SELECT b.sermon_id AS id, b.role, b.role_w, b.coverage, b.relevance, b.width,
       agg.matches, ${DATE_KEY_SQL} AS date_key, s.title
FROM best b
JOIN agg ON agg.sermon_id = b.sermon_id
JOIN v_sermons s ON s.id = b.sermon_id
WHERE b.rn = 1 AND ${FILTER_SQL}
${withText ? 'AND s.id IN (SELECT rowid FROM sermons_fts WHERE sermons_fts MATCH :match)' : ''}
`;
}
const OVERLAP_SQL = overlapSql(false);
const OVERLAP_TEXT_SQL = overlapSql(true);

// Matches within a sermon: best role, most relevant, narrowest, then citation order
function sortMatches(matches) {
  return matches.sort((a, b) =>
    ROLE_WEIGHT[b.role] - ROLE_WEIGHT[a.role]
    || (b.relevance ?? 0) - (a.relevance ?? 0)
    || (a.width ?? Infinity) - (b.width ?? Infinity)
    || a.ordinal - b.ordinal);
}

/** Passage ranking: role, relevance, width, newest, title, id. */
function byRelevance(a, b) {
  return b.role_w - a.role_w
    || b.relevance - a.relevance
    || a.width - b.width
    || byDate(a.date_key, b.date_key, -1)
    || byText(a.title, b.title)
    || a.id - b.id;
}

/**
 * Ranked overlap matches: one entry per sermon passing the filters.
 * @param {*} svc DatabaseService
 * @param {Array<{start_idx: number, end_idx: number, start_ord: number|null, end_ord: number|null}>} ranges
 * @param {{filters?: Filters, params?: object, match?: string|null, sort?: string}} [options]
 *   match: an FTS5 MATCH expression the sermon must also satisfy
 * @returns {Array<{id: number, role: string, role_w: number, coverage: number,
 *   relevance: number, width: number, date_key: string|null, title: string|null,
 *   matches: import('./types').PassageMatch[]}>}
 */
function overlapMatches(svc, ranges, { filters, params, match = null, sort = 'relevance' } = {}) {
  if (!ranges.length) return [];
  const bound = {
    ...(params || filterParams(filters)),
    ranges: JSON.stringify(ranges.map((r) => [r.start_idx, r.end_idx, r.start_ord, r.end_ord])),
  };
  const rows = match
    ? svc.statement(OVERLAP_TEXT_SQL).all({ ...bound, match })
    : svc.statement(OVERLAP_SQL).all(bound);
  for (const row of rows) row.matches = sortMatches(JSON.parse(row.matches));
  if (sort === 'newest' || sort === 'oldest') {
    const dir = sort === 'newest' ? -1 : 1;
    return rows.sort((a, b) => byDate(a.date_key, b.date_key, dir) || byRelevance(a, b));
  }
  return rows.sort(byRelevance);
}

// ----- positions and passages

const offsetsCache = new WeakMap();

/** Verses before each chapter, across the canon, per book id (null without verse counts). */
function chapterOffsets(parser) {
  if (!offsetsCache.has(parser)) {
    const ids = [...parser.books.keys()].sort((a, b) => a - b);
    let offsets = new Map();
    let total = 0;
    for (const id of ids) {
      const counts = parser.books.get(id).verse_counts;
      if (!counts) {
        offsets = null;
        break;
      }
      offsets.set(id, counts.map((n) => {
        const start = total;
        total += n;
        return start;
      }));
    }
    offsetsCache.set(parser, offsets);
  }
  return offsetsCache.get(parser);
}

const lastVerse = (book, chapter) => (book.verse_counts ? book.verse_counts[chapter - 1] : 999);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/**
 * A parser ref (snake_case) as a PassageRef.
 * @returns {PassageRef}
 */
function toPassageRef(ref) {
  return {
    bookId: ref.book_id,
    book: ref.book,
    chapterStart: ref.chapter_start,
    verseStart: ref.verse_start,
    chapterEnd: ref.chapter_end,
    verseEnd: ref.verse_end,
    startIdx: ref.start_idx,
    endIdx: ref.end_idx,
    startOrd: ref.start_ord ?? null,
    endOrd: ref.end_ord ?? null,
    display: ref.display,
  };
}

/**
 * The passage between two positions in one book; verses and chapters are
 * clamped into the book (verse 0 = the chapter's first, 999 = its last).
 * @returns {PassageRef}
 */
function refFromPositions(parser, qs, qe) {
  if (!Number.isInteger(qs) || !Number.isInteger(qe)) throw new Error('Invalid passage position');
  const bookId = Math.floor(qs / BOOK_FACTOR);
  const book = parser.books.get(bookId);
  if (!book || Math.floor(qe / BOOK_FACTOR) !== bookId || qe < qs) {
    throw new Error('A passage must start and end in the same book');
  }
  const c1 = clamp(Math.floor((qs % BOOK_FACTOR) / CHAPTER_FACTOR), 1, book.chapter_count);
  const c2 = clamp(Math.floor((qe % BOOK_FACTOR) / CHAPTER_FACTOR), c1, book.chapter_count);
  const v1 = clamp(qs % CHAPTER_FACTOR, 1, lastVerse(book, c1));
  const v2 = clamp(qe % CHAPTER_FACTOR, c2 === c1 ? v1 : 1, lastVerse(book, c2));
  const offsets = chapterOffsets(parser);
  return {
    bookId,
    book: book.name,
    chapterStart: c1,
    verseStart: v1,
    chapterEnd: c2,
    verseEnd: v2,
    startIdx: bookId * BOOK_FACTOR + c1 * CHAPTER_FACTOR + v1,
    endIdx: bookId * BOOK_FACTOR + c2 * CHAPTER_FACTOR + v2,
    startOrd: offsets ? offsets.get(bookId)[c1 - 1] + v1 : null,
    endOrd: offsets ? offsets.get(bookId)[c2 - 1] + v2 : null,
    display: formatReference(book, c1, v1, c2, v2),
  };
}

/** A whole book, or one chapter of it. */
function refForBook(parser, bookId, chapter = null) {
  const book = parser.books.get(Number(bookId));
  if (!book) throw new Error(`Unknown book id: ${bookId}`);
  const base = book.id * BOOK_FACTOR;
  if (chapter === null || chapter === undefined) {
    return refFromPositions(parser, base + CHAPTER_FACTOR + 1,
      base + book.chapter_count * CHAPTER_FACTOR + lastVerse(book, book.chapter_count));
  }
  const ch = Number(chapter);
  if (!Number.isInteger(ch) || ch < 1 || ch > book.chapter_count) {
    throw new Error(`${book.name} has no chapter ${chapter}`);
  }
  return refFromPositions(parser, base + ch * CHAPTER_FACTOR + 1, base + ch * CHAPTER_FACTOR + lastVerse(book, ch));
}

function requireParser(svc) {
  const parser = svc.getScriptureParser();
  if (!parser) throw new Error('This database has no Bible book data (upgrade it)');
  return parser;
}

/**
 * Read text as scripture references.
 * @param {*} svc DatabaseService
 * @param {string} text
 * @param {{prefix?: boolean}} [options] prefix: read references at the start
 *   of a search query and return the rest ("rom 8 hope" -> Romans 8, "hope")
 * @returns {import('./types').ParsedScripture}
 */
function parseScripture(svc, text, { prefix = false } = {}) {
  const parser = requireParser(svc);
  const input = String(text ?? '').slice(0, 500);
  const result = prefix ? parser.findReferencePrefix(input) : parser.parse(input);
  const refs = result.refs.map(toPassageRef);
  return {
    refs,
    display: refs.length ? refs.map((r) => r.display).join('; ') : null,
    rest: prefix ? result.rest : null,
    error: result.error,
  };
}

/** The passage a PassageParams names: {refs, error}. */
function resolvePassage(svc, params) {
  const parser = requireParser(svc);
  if (typeof params.q === 'string') {
    const { refs, error } = parser.parse(params.q.slice(0, 500));
    return { refs: refs.map(toPassageRef), error };
  }
  if (Array.isArray(params.refs)) {
    return { refs: params.refs.map((r) => refFromPositions(parser, r.startIdx, r.endIdx)), error: null };
  }
  if (params.qs !== undefined && params.qe !== undefined) {
    return { refs: [refFromPositions(parser, params.qs, params.qe)], error: null };
  }
  if (params.bookId !== undefined && params.bookId !== null) {
    return { refs: [refForBook(parser, params.bookId, params.chapter)], error: null };
  }
  throw new Error('No passage given (q, refs, qs/qe or bookId)');
}

const toRange = (ref) => ({
  start_idx: ref.startIdx, end_idx: ref.endIdx, start_ord: ref.startOrd, end_ord: ref.endOrd,
});

/**
 * Passage hits with their sermon rows (tags from one grouped query).
 * @returns {import('./types').PassageHit[]}
 */
function passageHits(svc, refs, { params, match = null, sort = 'relevance' }) {
  const ranked = overlapMatches(svc, refs.map(toRange), { params, match, sort });
  const rows = sermonRowsById(svc, ranked.map((r) => r.id), params.f_today);
  return ranked.map((r) => ({
    ...rows.get(r.id),
    role: r.role,
    coverage: r.coverage,
    relevance: r.relevance,
    width: r.width,
    matches: r.matches,
  }));
}

function countByRole(hits) {
  const byRole = Object.fromEntries(ROLES.map((role) => [role, 0]));
  for (const hit of hits) byRole[hit.role] += 1;
  return byRole;
}

/**
 * Sermons citing any verse of a passage (scripture:passage), one per sermon,
 * all of them.
 * @param {*} svc DatabaseService
 * @param {import('./types').PassageParams} [params]
 * @returns {PassageResult}
 */
function scripturePassage(svc, params = {}) {
  const sort = sortOption(params.sort, ['relevance', 'newest', 'oldest'], 'relevance');
  const filterArgs = filterParams(params.filters);
  const { refs, error } = resolvePassage(svc, params);
  const hits = refs.length ? passageHits(svc, refs, { params: filterArgs, sort }) : [];
  return {
    refs,
    display: refs.length ? refs.map((r) => r.display).join('; ') : null,
    error: refs.length ? null : error,
    hits,
    total: hits.length,
    byRole: countByRole(hits),
  };
}

const BOOK_STATS_SQL = `
SELECT b.id, b.book_name AS name, b.testament, b.chapter_count AS chapterCount,
       COUNT(DISTINCT s.id) AS sermonCount,
       COUNT(DISTINCT CASE WHEN r.role = 'main' THEN s.id END) AS mainCount
FROM bible_books b
LEFT JOIN scripture_refs r ON r.book_id = b.id
LEFT JOIN v_sermons s ON s.id = r.sermon_id AND ${FILTER_SQL}
GROUP BY b.id
ORDER BY b.sort_order
`;

/**
 * Sermons per book (scripture:books), canonical order, all 66.
 * @param {*} svc DatabaseService
 * @param {{filters?: Filters}} [options]
 * @returns {import('./types').BookStat[]}
 */
function bookStats(svc, { filters } = {}) {
  return svc.statement(BOOK_STATS_SQL).all(filterParams(filters));
}

// Chapters 1..chapter_count; a reference counts for every chapter it touches
const CHAPTER_STATS_SQL = `
WITH RECURSIVE ch(n) AS (
    SELECT 1 WHERE EXISTS (SELECT 1 FROM bible_books WHERE id = :book)
    UNION ALL
    SELECT n + 1 FROM ch WHERE n < (SELECT chapter_count FROM bible_books WHERE id = :book)
)
SELECT ch.n AS chapter,
       COUNT(DISTINCT s.id) AS sermonCount,
       COUNT(DISTINCT CASE WHEN r.role = 'main' THEN s.id END) AS mainCount
FROM ch
LEFT JOIN scripture_refs r
       ON r.book_id = :book
      AND r.start_idx <= :book * ${BOOK_FACTOR} + ch.n * ${CHAPTER_FACTOR} + 999
      AND r.end_idx >= :book * ${BOOK_FACTOR} + ch.n * ${CHAPTER_FACTOR}
LEFT JOIN v_sermons s ON s.id = r.sermon_id AND ${FILTER_SQL}
GROUP BY ch.n
ORDER BY ch.n
`;

/**
 * Sermons per chapter of a book (scripture:chapters), zeros included.
 * @param {*} svc DatabaseService
 * @param {number} bookId
 * @param {{filters?: Filters}} [options]
 * @returns {import('./types').ChapterStats}
 */
function chapterStats(svc, bookId, { filters } = {}) {
  const id = Number(bookId);
  const params = filterParams(filters);
  const book = Number.isInteger(id) ? bookStats(svc, { filters }).find((b) => b.id === id) : null;
  if (!book) throw new Error(`Unknown book id: ${bookId}`);
  return { book, chapters: svc.statement(CHAPTER_STATS_SQL).all({ ...params, book: id }) };
}

// Parsed references touching one chapter, from sermons passing the filters
const CHAPTER_REFS_SQL = `
SELECT r.sermon_id AS id, r.role, r.start_idx, r.end_idx
FROM scripture_refs r
JOIN v_sermons s ON s.id = r.sermon_id
WHERE r.book_id = :book AND r.start_idx <= :ce AND r.end_idx >= :cs AND ${FILTER_SQL}
`;

/**
 * Sermons per verse of one chapter (scripture:verses), for the coverage
 * ribbon. A reference counts for every verse it covers; one covering the
 * whole chapter (or more) counts in sermonCount but not in specificCount.
 * @param {*} svc DatabaseService
 * @param {number} bookId
 * @param {number} chapter
 * @param {{filters?: Filters}} [options]
 * @returns {import('./types').VerseStats}
 */
function verseStats(svc, bookId, chapter, { filters } = {}) {
  const parser = requireParser(svc);
  const book = parser.books.get(Number(bookId));
  if (!book) throw new Error(`Unknown book id: ${bookId}`);
  const ch = Number(chapter);
  if (!Number.isInteger(ch) || ch < 1 || ch > book.chapter_count) {
    throw new Error(`${book.name} has no chapter ${chapter}`);
  }
  const base = book.id * BOOK_FACTOR + ch * CHAPTER_FACTOR;
  const rows = svc.statement(CHAPTER_REFS_SQL).all({
    ...filterParams(filters), book: book.id, cs: base, ce: base + CHAPTER_FACTOR - 1,
  });
  // Without verse counts, the chapter is as long as its highest cited verse
  const known = book.verse_counts ? book.verse_counts[ch - 1] : null;
  const verseCount = known ?? Math.max(1, ...rows
    .flatMap((r) => [r.start_idx, r.end_idx])
    .filter((idx) => idx >= base && idx < base + CHAPTER_FACTOR)
    .map((idx) => Math.min(idx % CHAPTER_FACTOR, CHAPTER_FACTOR - 2)));

  const sets = Array.from({ length: verseCount }, () => ({ all: new Set(), main: new Set(), specific: new Set() }));
  const whole = new Set();
  for (const r of rows) {
    const v1 = r.start_idx < base ? 1 : clamp(r.start_idx % CHAPTER_FACTOR, 1, verseCount);
    const v2 = r.end_idx >= base + CHAPTER_FACTOR ? verseCount : clamp(r.end_idx % CHAPTER_FACTOR, v1, verseCount);
    const isWhole = v1 === 1 && v2 === verseCount;
    if (isWhole) whole.add(r.id);
    for (let v = v1; v <= v2; v += 1) {
      const set = sets[v - 1];
      set.all.add(r.id);
      if (r.role === 'main') set.main.add(r.id);
      if (!isWhole) set.specific.add(r.id);
    }
  }
  return {
    book: { id: book.id, name: book.name },
    chapter: ch,
    verseCount,
    wholeChapter: whole.size,
    verses: sets.map((set, i) => ({
      verse: i + 1,
      sermonCount: set.all.size,
      mainCount: set.main.size,
      specificCount: set.specific.size,
    })),
  };
}

module.exports = {
  verseStats,
  overlapMatches,
  sortMatches,
  passageHits,
  countByRole,
  scripturePassage,
  parseScripture,
  bookStats,
  chapterStats,
  refFromPositions,
  refForBook,
  toPassageRef,
};
