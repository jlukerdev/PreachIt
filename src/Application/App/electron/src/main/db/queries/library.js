'use strict';

/**
 * Library views: the Sermons table, the detail pane, Series, locations and
 * the Overview.
 */

const {
  FILTER_SQL, ROLE_WEIGHT, filterParams, sortOption, fetchSermonRows, rowComparator, uniqueNames,
  localToday, isPlanned, PLANNED_SQL, SERIES_NAME_SQL, SERIES_YEAR_SQL,
} = require('./common');
const fs = require('node:fs');
const { bookStats } = require('./passage');

const documentExists = (absolutePath) => {
  try {
    return !!absolutePath && fs.statSync(absolutePath).isFile();
  } catch {
    return false;
  }
};

/** @typedef {import('./types').Filters} Filters */
/** @typedef {import('./types').SermonRow} SermonRow */

/**
 * Every sermon matching the filters, with grouped tags (sermons:list).
 * @param {*} svc DatabaseService
 * @param {{filters?: Filters, sort?: import('./types').ListSort}} [options]
 * @returns {SermonRow[]}
 */
function listSermons(svc, { filters, sort } = {}) {
  const order = sortOption(sort, ['newest', 'oldest', 'title', 'series'], 'newest');
  return fetchSermonRows(svc, { filters }).sort(rowComparator(order));
}

// ----- detail

const DETAIL_SQL = `
SELECT s.*, ${SERIES_NAME_SQL} AS series_name, ser.folder_path AS series_folder_path
FROM v_sermons s
LEFT JOIN series ser ON ser.id = s.series_id
WHERE s.id = :id
`;
const DETAIL_REFS_SQL = `
SELECT r.*, b.book_name
FROM scripture_refs r
LEFT JOIN bible_books b ON b.id = r.book_id
WHERE r.sermon_id = :id
ORDER BY r.ordinal, r.id
`;
const DETAIL_TOPICS_SQL = `
SELECT t.id, t.name, g.id AS group_id, g.name AS group_name, st.source
FROM sermon_topics st
JOIN topics t ON t.id = st.topic_id
LEFT JOIN topic_groups g ON g.id = t.parent_id
WHERE st.sermon_id = :id
ORDER BY st.rank, t.id
`;
const DETAIL_RAW_TOPICS_SQL = `
SELECT raw FROM sermon_raw_themes
WHERE sermon_id = :id AND kind != 'suggestion'
ORDER BY CASE kind WHEN 'topic' THEN 0 WHEN 'theme' THEN 1 ELSE 2 END, ordinal
`;
// Non-archived members, plus the sermon itself even when archived
const DETAIL_SIBLINGS_SQL = `
SELECT s.id, s.title, s.filename, s.series_order, s.preached_date, s.preached_year, s.archived
FROM v_sermons s
WHERE s.series_id = :series AND (IFNULL(s.archived, 0) = 0 OR s.id = :id)
`;

/** A sermon's citations, grouped from its refs (one per ordinal), main first. */
function toCitations(refs) {
  const byOrdinal = new Map();
  for (const r of refs) {
    if (!byOrdinal.has(r.ordinal)) byOrdinal.set(r.ordinal, []);
    byOrdinal.get(r.ordinal).push(r);
  }
  const citations = [...byOrdinal.values()].map((rows) => {
    const parsed = rows.filter((r) => r.start_idx !== null);
    return {
      ordinal: rows[0].ordinal,
      reference: rows.map((r) => r.display ?? r.raw).join('; '),
      raw: rows[0].raw,
      role: rows[0].role,
      context: rows[0].context,
      parsed: parsed.length === rows.length,
      refs: parsed.map((r) => ({
        bookId: r.book_id,
        book: r.book_name,
        chapterStart: r.chapter_start,
        verseStart: r.verse_start,
        chapterEnd: r.chapter_end,
        verseEnd: r.verse_end,
        startIdx: r.start_idx,
        endIdx: r.end_idx,
        startOrd: r.start_ord,
        endOrd: r.end_ord,
        display: r.display,
      })),
    };
  });
  return citations.sort((a, b) => ROLE_WEIGHT[b.role] - ROLE_WEIGHT[a.role] || a.ordinal - b.ordinal);
}

/** additional_metadata as an object ({} when missing or not JSON). */
function parseMetadata(text) {
  if (!text) return {};
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function applicationPoints(metadata) {
  const points = Array.isArray(metadata.application_points) ? metadata.application_points : [];
  return points.map((p) => {
    if (typeof p === 'string') return { point: p, description: null };
    if (p && typeof p === 'object') {
      return { point: String(p.point ?? ''), description: p.description == null ? null : String(p.description) };
    }
    return null;
  }).filter((p) => p && (p.point || p.description));
}

const SOURCES = ['filename', 'folder', 'document'];

/**
 * Where the indexed date, location, year and title came from (the indexer's
 * preached_source: 'filename' | 'folder' | 'document' | null each), or null
 * for a sermon indexed before folder layouts.
 */
function preachedSource(metadata) {
  const source = metadata.preached_source;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const read = (key) => (SOURCES.includes(source[key]) ? source[key] : null);
  return { date: read('date'), location: read('location'), year: read('year'), title: read('title') };
}

function toneList(metadata) {
  const tone = metadata.tone;
  if (Array.isArray(tone)) return tone.filter((t) => typeof t === 'string');
  return typeof tone === 'string' && tone ? [tone] : [];
}

/**
 * Everything the detail pane shows (sermons:detail).
 * @param {*} svc DatabaseService
 * @param {number} sermonId
 * @returns {import('./types').SermonDetail|null}
 */
function getSermonDetail(svc, sermonId) {
  const id = Number(sermonId);
  if (!Number.isInteger(id)) throw new Error('Invalid sermon id');
  const s = svc.statement(DETAIL_SQL).get({ id });
  if (!s) return null;

  const citations = toCitations(svc.statement(DETAIL_REFS_SQL).all({ id }));
  const tags = svc.statement(DETAIL_TOPICS_SQL).all({ id });
  const metadata = parseMetadata(s.additional_metadata);
  const editedFields = s.edited_fields ? s.edited_fields.split(',') : [];

  let series = null;
  if (s.series_id !== null && s.series_id !== undefined) {
    const members = svc.statement(DETAIL_SIBLINGS_SQL).all({ series: s.series_id, id })
      .map((m) => ({
        id: m.id,
        title: m.title,
        filename: m.filename,
        seriesOrder: m.series_order ?? null,
        preachedDate: m.preached_date ?? null,
        year: m.preached_year ?? null,
        archived: !!m.archived,
        planned: isPlanned(m.preached_date, m.preached_year),
        current: m.id === id,
      }))
      .sort(rowComparator('series'))
      .map(({ filename, ...m }) => m);
    const index = members.findIndex((m) => m.current);
    series = {
      id: s.series_id,
      name: s.series_name,
      folderPath: s.series_folder_path,
      absolutePath: svc.resolveDocumentPath(s.series_folder_path),
      position: index + 1,
      count: members.length,
      prev: index > 0 ? members[index - 1] : null,
      next: index < members.length - 1 ? members[index + 1] : null,
      sermons: members,
    };
  }

  return {
    id: s.id,
    filename: s.filename,
    filepath: s.filepath,
    absolutePath: svc.resolveDocumentPath(s.filepath),
    documentExists: documentExists(svc.resolveDocumentPath(s.filepath)),
    title: s.title,
    summary: s.summary,
    preachedDate: s.preached_date ?? null,
    year: s.preached_year ?? null,
    preachedLocation: s.preached_location ?? null,
    preachedLocationWritten: s.preached_location_written ?? null,
    indexed: {
      title: s.indexed_title,
      summary: s.indexed_summary,
      preachedDate: s.indexed_preached_date ?? null,
      preachedYear: s.indexed_preached_year ?? null,
      preachedLocation: s.indexed_preached_location ?? null,
    },
    edited: editedFields.length > 0,
    editedFields,
    archived: !!s.archived,
    planned: isPlanned(s.preached_date, s.preached_year),
    analyzed: !!s.file_hash,
    indexedAt: s.indexed_at ?? null,
    lastModified: s.last_modified ?? null,
    mainTexts: citations.filter((c) => c.role === 'main'),
    citations,
    topics: tags.map((t) => t.name),
    topicTags: tags.map((t) => ({ id: t.id, name: t.name, groupId: t.group_id ?? null, groupName: t.group_name ?? null })),
    topicsEdited: tags.some((t) => t.source === 'user'),
    rawTopics: uniqueNames(svc.statement(DETAIL_RAW_TOPICS_SQL).all({ id }).map((r) => r.raw)),
    applicationPoints: applicationPoints(metadata),
    preachedSource: preachedSource(metadata),
    tone: toneList(metadata),
    series,
  };
}

// ----- series and locations

const SERIES_SQL = `
WITH members AS (
    SELECT s.id, s.series_id, s.preached_date, s.preached_year, ${PLANNED_SQL} AS planned
    FROM v_sermons s
    WHERE s.series_id IS NOT NULL AND ${FILTER_SQL}
),
counts AS (
    SELECT series_id, COUNT(*) AS n, SUM(planned) AS planned, MIN(preached_date) AS first_date, MAX(preached_date) AS last_date,
           MIN(preached_year) AS first_year, MAX(preached_year) AS last_year
    FROM members GROUP BY series_id
),
book_counts AS (
    SELECT m.series_id, b.id, b.book_name, COUNT(DISTINCT m.id) AS n
    FROM members m
    JOIN scripture_refs r ON r.sermon_id = m.id AND r.role = 'main'
    JOIN bible_books b ON b.id = r.book_id
    GROUP BY m.series_id, b.id
),
books AS (
    SELECT series_id,
           json_group_array(json_object('id', id, 'name', book_name, 'sermonCount', n) ORDER BY id) AS books
    FROM book_counts GROUP BY series_id
)
SELECT ser.id, ${SERIES_NAME_SQL} AS name, ${SERIES_YEAR_SQL} AS year, ser.folder_path, ser.description,
       counts.n, counts.planned, counts.first_date, counts.last_date, counts.first_year, counts.last_year, books.books
FROM series ser
JOIN counts ON counts.series_id = ser.id
LEFT JOIN books ON books.series_id = ser.id
ORDER BY ser.name COLLATE NOCASE, ${SERIES_YEAR_SQL}, ser.id
`;

/**
 * Series with at least one sermon under the filters (series:list).
 * @param {*} svc DatabaseService
 * @param {{filters?: Filters}} [options]
 * @returns {import('./types').SeriesSummary[]}
 */
function listSeries(svc, { filters } = {}) {
  return svc.statement(SERIES_SQL).all(filterParams(filters)).map((row) => ({
    id: row.id,
    name: row.name,
    year: row.year ?? null,
    group: String(row.folder_path || '').split(/[\\/]/)[0] || row.name,
    folderPath: row.folder_path,
    absolutePath: svc.resolveDocumentPath(row.folder_path),
    description: row.description ?? null,
    sermonCount: row.n,
    plannedCount: row.planned,
    firstDate: row.first_date ?? null,
    lastDate: row.last_date ?? null,
    firstYear: row.first_year ?? null,
    lastYear: row.last_year ?? null,
    books: row.books ? JSON.parse(row.books) : [],
  }));
}

const LOCATIONS_SQL = `
SELECT s.preached_location AS name, COUNT(*) AS count, SUM(${PLANNED_SQL}) AS plannedCount,
       MAX(CASE WHEN NOT ${PLANNED_SQL} THEN s.preached_date END) AS lastPreached
FROM v_sermons s
WHERE s.preached_location IS NOT NULL AND s.preached_location != '' AND ${FILTER_SQL}
GROUP BY s.preached_location
ORDER BY count DESC, name
`;

/**
 * Distinct effective locations with counts (locations:list).
 * @param {*} svc DatabaseService
 * @param {{filters?: Filters}} [options]
 * @returns {import('./types').LocationCount[]}
 */
function listLocations(svc, { filters } = {}) {
  return svc.statement(LOCATIONS_SQL).all(filterParams(filters));
}

// ----- overview

const DAY_MS = 24 * 60 * 60 * 1000;
const THIS_WEEK_DAYS = 3;
const RECENT_COUNT = 8;

const utcDay = (y, m, d) => Date.UTC(y, m - 1, d);

/**
 * Whole years since a date within THIS_WEEK_DAYS of today's month/day in an
 * earlier year, else null. Compares against the anniversary in the year
 * before, of and after the date, so late December meets early January.
 */
function yearsAgoThisWeek(date, today) {
  const [ty, tm, td] = today.split('-').map(Number);
  const [y, m, d] = date.split('-').map(Number);
  const day = utcDay(y, m, d);
  for (const anchorYear of [y - 1, y, y + 1]) {
    if (anchorYear >= ty) continue;
    if (Math.abs(day - utcDay(anchorYear, tm, td)) <= THIS_WEEK_DAYS * DAY_MS) return ty - anchorYear;
  }
  return null;
}

const ARCHIVED_COUNT_SQL = 'SELECT COUNT(*) AS n FROM sermons WHERE IFNULL(archived, 0) != 0';

/** How many different values `key` has in the rows, over those it has in `others` (null isn't one) */
const onlyIn = (rows, others, key) => {
  const known = new Set(others.map((r) => r[key]));
  return new Set(rows.map((r) => r[key]).filter((v) => v !== null && v !== '' && !known.has(v))).size;
};

/**
 * Dashboard numbers (stats:overview). Everything counts preached sermons;
 * the planned ones are in `upcoming` and `planned`.
 * @param {*} svc DatabaseService
 * @param {{today?: string, includeArchived?: boolean}} [options]
 * @returns {import('./types').OverviewStats}
 */
function overviewStats(svc, { today, includeArchived = false } = {}) {
  const day = today ?? localToday();
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('today must be YYYY-MM-DD');
  const every = listSermons(svc, { filters: { includeArchived: !!includeArchived, today: day }, sort: 'newest' });
  const rows = every.filter((r) => !r.planned);
  const planned = every.filter((r) => r.planned).sort(rowComparator('oldest'));
  const filters = { includeArchived: !!includeArchived, today: day, planned: false };
  const dated = rows.filter((r) => r.preachedDate && /^\d{4}-\d{2}-\d{2}$/.test(r.preachedDate));

  const thisWeek = [];
  for (const row of dated) {
    const yearsAgo = yearsAgoThisWeek(row.preachedDate, day);
    if (yearsAgo !== null) thisWeek.push({ ...row, yearsAgo });
  }

  const years = new Map();
  for (const row of rows) {
    if (row.year !== null) years.set(row.year, (years.get(row.year) || 0) + 1);
  }
  const books = bookStats(svc, { filters });
  return {
    recent: dated.slice(0, RECENT_COUNT),
    upcoming: planned.slice(0, RECENT_COUNT),
    planned: {
      sermons: planned.length,
      series: onlyIn(planned, rows, 'seriesId'),
      locations: onlyIn(planned, rows, 'preachedLocation'),
    },
    thisWeek,
    perYear: [...years].sort((a, b) => a[0] - b[0]).map(([year, count]) => ({ year, count })),
    undated: rows.filter((r) => r.preachedDate === null && r.year === null).length,
    bookCoverage: books,
    totals: {
      sermons: rows.length,
      archived: includeArchived ? 0 : svc.statement(ARCHIVED_COUNT_SQL).get().n,
      series: listSeries(svc, { filters }).length,
      locations: listLocations(svc, { filters }).length,
      booksPreached: books.filter((b) => b.sermonCount > 0).length,
      booksWithMainText: books.filter((b) => b.mainCount > 0).length,
    },
    lastIndexed: svc.getLastIndexed(),
  };
}

module.exports = {
  listSermons,
  getSermonDetail,
  listSeries,
  listLocations,
  overviewStats,
  yearsAgoThisWeek,
};
