'use strict';

/**
 * Shared pieces of the query layer: filter parameters, the one filter clause
 * every query uses (so archived handling and every other filter mean the same
 * thing everywhere), the grouped sermon-row query, and sorting.
 *
 * Query functions take the DatabaseService (`svc`) and run their SQL through
 * `svc.statement(sql)`, so statements are prepared once per connection. SQL
 * text is static: optional filters are NULL-able named parameters (lists as
 * JSON arrays read with json_each), never spliced in.
 */

/** @typedef {import('./types').Filters} Filters */
/** @typedef {import('./types').SermonRow} SermonRow */

const ROLE_WEIGHT = { main: 3, reading: 2, supporting: 1, mention: 0 };
const ROLES = ['main', 'reading', 'supporting', 'mention'];

/** Local date as 'YYYY-MM-DD'. */
function localToday() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Whether a sermon is planned: its date is after today (or, without a full
 * date, its year is after this one). Worked out at every read and never
 * stored, so it counts as preached from the day itself on. PLANNED_SQL is
 * the same over `s` (a v_sermons row), with :f_today from filterParams().
 */
const isPlanned = (date, year, today = localToday()) => (/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')
  ? date > today
  : year !== null && year !== undefined && year > Number(today.slice(0, 4)));
const PLANNED_SQL = `(CASE WHEN s.preached_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      THEN s.preached_date > :f_today
      ELSE IFNULL(s.preached_year > CAST(substr(:f_today, 1, 4) AS INTEGER), 0) END)`;

/**
 * WHERE clause over `s` (a v_sermons row) applying Filters; bind the named
 * parameters from filterParams(). Reads effective (edited) date/location.
 * A sermon with a year but no date (preached_year) counts in that year and
 * in a date range whose years include it; undated means neither.
 */
const FILTER_SQL = `(
    (:f_archived = 1 OR IFNULL(s.archived, 0) = 0)
    AND (:f_planned IS NULL OR ${PLANNED_SQL} = :f_planned)
    AND (:f_years IS NULL OR s.preached_year IN (SELECT value FROM json_each(:f_years)))
    AND (:f_undated = 0 OR (s.preached_date IS NULL AND s.preached_year IS NULL))
    AND (:f_from IS NULL OR s.preached_date >= :f_from
         OR (s.preached_date IS NULL AND s.preached_year >= CAST(substr(:f_from, 1, 4) AS INTEGER)))
    AND (:f_to IS NULL OR s.preached_date <= :f_to
         OR (s.preached_date IS NULL AND s.preached_year <= CAST(substr(:f_to, 1, 4) AS INTEGER)))
    AND (:f_locations IS NULL OR s.preached_location IN (SELECT value FROM json_each(:f_locations)))
    AND (:f_series IS NULL OR s.series_id IN (SELECT value FROM json_each(:f_series)))
    AND (:f_books IS NULL OR EXISTS (
        SELECT 1 FROM scripture_refs fr
        WHERE fr.sermon_id = s.id AND fr.book_id IN (SELECT value FROM json_each(:f_books))))
    AND (:f_testament IS NULL OR EXISTS (
        SELECT 1 FROM scripture_refs fr JOIN bible_books fb ON fb.id = fr.book_id
        WHERE fr.sermon_id = s.id AND fb.testament = :f_testament))
    AND (:f_topics IS NULL OR (
        SELECT COUNT(*) FROM sermon_topics ft JOIN topics t ON t.id = ft.topic_id
        WHERE ft.sermon_id = s.id AND lower(t.name) IN (SELECT value FROM json_each(:f_topics))
    ) >= CASE WHEN :f_topic_any = 1 THEN 1 ELSE json_array_length(:f_topics) END)
)`;

// SQLite's lower() folds ASCII only; fold user input the same way
// Topic and group names: at most this long (topics.MAX_NAME_LENGTH)
const MAX_NAME_LENGTH = 60;

// Which of a sermon's raw terms count (keep in step with topics.EFFECTIVE_KIND):
// once an analysis returned a topics list, only those and the suggestions;
// older analyses (themes and a category) count whole.
const EFFECTIVE_KIND = "(r.kind IN ('topic', 'suggestion') OR NOT EXISTS ("
  + "SELECT 1 FROM sermon_raw_themes r2 WHERE r2.sermon_id = r.sermon_id AND r2.kind = 'topic'))";

const asciiLower = (text) => String(text).replace(/[A-Z]/g, (c) => c.toLowerCase());

function invalid(name) {
  return new Error(`Invalid filter: ${name}`);
}

/** A scalar or list filter value as a non-empty array, or null when absent. */
function toList(value, name, coerce) {
  if (value === undefined || value === null || value === '') return null;
  const list = (Array.isArray(value) ? value : [value]).map((v) => {
    const out = coerce(v);
    if (out === undefined) throw invalid(name);
    return out;
  });
  return list.length ? [...new Set(list)] : null;
}

const toInt = (min, max) => (v) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined;
};
const toText = (v) => (typeof v === 'string' && v !== '' ? v : undefined);
const DATE_PREFIX = /^\d{4}(-\d{2}(-\d{2})?)?$/;

function toDate(value, name) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !DATE_PREFIX.test(value)) throw invalid(name);
  return value;
}

/**
 * Normalise user filters into the named parameters of FILTER_SQL.
 * @param {Filters} [filters]
 * @returns {Record<string, string|number|null>}
 */
function filterParams(filters) {
  const f = filters ?? {};
  if (typeof f !== 'object' || Array.isArray(f)) throw invalid('filters');
  const json = (list) => (list ? JSON.stringify(list) : null);
  const testament = f.testament === undefined || f.testament === null || f.testament === '' ? null : f.testament;
  if (testament !== null && testament !== 'OT' && testament !== 'NT') throw invalid('testament');
  const dateTo = toDate(f.dateTo, 'dateTo');
  const topicMatch = f.topicMatch === undefined || f.topicMatch === null || f.topicMatch === '' ? 'all' : f.topicMatch;
  if (topicMatch !== 'all' && topicMatch !== 'any') throw invalid('topicMatch');
  const planned = f.planned ?? null;
  if (planned !== null && typeof planned !== 'boolean') throw invalid('planned');
  const today = f.today ?? localToday();
  if (typeof today !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(today)) throw invalid('today');
  return {
    f_archived: f.includeArchived ? 1 : 0,
    f_planned: planned === null ? null : Number(planned),
    f_today: today,
    f_years: json(toList(f.year, 'year', toInt(1, 9999))),
    f_undated: f.undated ? 1 : 0,
    f_from: toDate(f.dateFrom, 'dateFrom'),
    // '~' sorts after digits and '-': "2023" or "2023-05" then covers the whole period
    f_to: dateTo === null ? null : `${dateTo}~`,
    f_locations: json(toList(f.location, 'location', toText)),
    f_series: json(toList(f.seriesId, 'seriesId', toInt(1, Number.MAX_SAFE_INTEGER))),
    f_books: json(toList(f.bookId, 'bookId', toInt(1, 66))),
    f_testament: testament,
    f_topics: json(toList(f.topic, 'topic', (v) => (toText(v) ? asciiLower(v) : undefined))),
    f_topic_any: topicMatch === 'any' ? 1 : 0,
  };
}

/** Clamp an optional integer option. */
function intOption(value, min, max, fallback) {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

/** A sort option from `allowed`, or the fallback. */
function sortOption(value, allowed, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (!allowed.includes(value)) throw new Error(`Invalid sort: ${value}`);
  return value;
}

/**
 * Over `ser` (a series row): the year folder of a series in a managed
 * library ("2025/Series/Easter"), else NULL; and the name to show, with that
 * year when another series with sermons has the same name ("Easter (2025)").
 */
const SERIES_YEAR_SQL = `CASE WHEN ser.folder_path GLOB '[0-9][0-9][0-9][0-9]/*/*'
      AND lower(substr(ser.folder_path, 6, 7)) = 'series/' THEN CAST(substr(ser.folder_path, 1, 4) AS INTEGER) END`;
const SERIES_NAME_SQL = `(ser.name || CASE
      WHEN (${SERIES_YEAR_SQL}) IS NOT NULL
        AND EXISTS (SELECT 1 FROM series other WHERE other.id != ser.id AND other.name = ser.name COLLATE NOCASE
                    AND EXISTS (SELECT 1 FROM sermons WHERE series_id = other.id))
      THEN ' (' || (${SERIES_YEAR_SQL}) || ')' ELSE '' END)`;

/**
 * Sermon rows with their tags in one statement: v_sermons + series, and
 * grouped sub-queries for main texts, topics and cited books (GROUP BY
 * sermon, no per-sermon queries). `:ids` (JSON array or NULL) restricts it.
 */
const SERMON_ROWS_SQL = `
WITH picked AS (
    SELECT s.id, s.title, s.filename, s.preached_date, s.preached_year, s.preached_location,
           s.series_id, s.series_order, s.archived, s.edited_fields, ${PLANNED_SQL} AS planned
    FROM v_sermons s
    WHERE ${FILTER_SQL}
      AND (:ids IS NULL OR s.id IN (SELECT value FROM json_each(:ids)))
),
citations AS (
    SELECT r.sermon_id, r.ordinal,
           group_concat(COALESCE(r.display, r.raw), '; ' ORDER BY r.id) AS ref
    FROM scripture_refs r
    WHERE r.role = 'main' AND r.sermon_id IN (SELECT id FROM picked)
    GROUP BY r.sermon_id, r.ordinal
),
mains AS (
    SELECT sermon_id, json_group_array(ref ORDER BY ordinal) AS main_texts
    FROM citations GROUP BY sermon_id
),
books AS (
    SELECT sermon_id, json_group_array(book_id ORDER BY book_id) AS book_ids
    FROM (SELECT DISTINCT sermon_id, book_id FROM scripture_refs
          WHERE book_id IS NOT NULL AND sermon_id IN (SELECT id FROM picked))
    GROUP BY sermon_id
),
tags AS (
    SELECT st.sermon_id, json_group_array(t.name ORDER BY st.rank, t.id) AS topics
    FROM sermon_topics st JOIN topics t ON t.id = st.topic_id
    WHERE st.sermon_id IN (SELECT id FROM picked)
    GROUP BY st.sermon_id
)
SELECT p.*, ${SERIES_NAME_SQL} AS series_name, mains.main_texts, books.book_ids, tags.topics
FROM picked p
LEFT JOIN series ser ON ser.id = p.series_id
LEFT JOIN mains ON mains.sermon_id = p.id
LEFT JOIN books ON books.sermon_id = p.id
LEFT JOIN tags ON tags.sermon_id = p.id
`;

/** Names de-duplicated case-insensitively (ASCII, as SQLite NOCASE), first spelling kept. */
function uniqueNames(names) {
  const seen = new Set();
  return names.filter((name) => {
    const key = asciiLower(name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * What sermons sort on by date: the date, or for a sermon with only a year,
 * that year after its dates ('2019-99'); null (last) for undated sermons.
 * DATE_KEY_SQL is the same over `s` (a v_sermons row).
 */
const dateKey = (date, year) => date ?? (year === null || year === undefined ? null : `${year}-99`);
const DATE_KEY_SQL = "COALESCE(s.preached_date, s.preached_year || '-99')";

/** @returns {SermonRow} */
function toSermonRow(row) {
  const editedFields = row.edited_fields ? row.edited_fields.split(',') : [];
  return {
    id: row.id,
    title: row.title,
    filename: row.filename,
    preachedDate: row.preached_date ?? null,
    year: row.preached_year ?? null,
    preachedLocation: row.preached_location ?? null,
    seriesId: row.series_id ?? null,
    seriesName: row.series_name ?? null,
    seriesOrder: row.series_order ?? null,
    archived: !!row.archived,
    planned: !!row.planned,
    edited: editedFields.length > 0,
    editedFields,
    mainTexts: row.main_texts ? JSON.parse(row.main_texts) : [],
    topics: row.topics ? uniqueNames(JSON.parse(row.topics)) : [],
    bookIds: row.book_ids ? JSON.parse(row.book_ids) : [],
  };
}

/**
 * Sermon rows matching the filters (and, when given, these ids), unsorted.
 * @param {*} svc DatabaseService
 * @param {{filters?: Filters, params?: object, ids?: number[]|null}} options
 *   params: already-normalised filterParams (instead of filters)
 * @returns {SermonRow[]}
 */
function fetchSermonRows(svc, { filters, params, ids = null } = {}) {
  if (ids && ids.length === 0) return [];
  return svc.statement(SERMON_ROWS_SQL)
    .all({ ...(params || filterParams(filters)), ids: ids ? JSON.stringify(ids) : null })
    .map(toSermonRow);
}

/**
 * Rows for these ids, archived or not: the caller has already applied the
 * filters (e.g. in a ranking query) and only needs the row fields and tags.
 * today: the date those filters went by (their f_today).
 * @returns {Map<number, SermonRow>}
 */
function sermonRowsById(svc, ids, today) {
  const rows = fetchSermonRows(svc, { params: filterParams({ includeArchived: true, today }), ids });
  return new Map(rows.map((r) => [r.id, r]));
}

// ----- sorting

// Dates: missing ones last, whichever the direction
function byDate(a, b, dir) {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  return a < b ? -dir : dir;
}
// Plain code-point order, like SQLite's BINARY collation
const byText = (a, b) => (a === b ? 0 : a === null || a === undefined ? 1
  : b === null || b === undefined ? -1 : a < b ? -1 : 1);
const byTextNoCase = (a, b) => byText(a == null ? a : a.toLowerCase(), b == null ? b : b.toLowerCase());
const byNumber = (a, b) => (a === b ? 0 : a === null || a === undefined ? 1
  : b === null || b === undefined ? -1 : a - b);

const key = (row) => dateKey(row.preachedDate, row.year);

/**
 * Comparator for rows with preachedDate/year/title/id (and series fields for 'series').
 * @param {string} sort 'newest' | 'oldest' | 'title' | 'series'
 */
function rowComparator(sort) {
  switch (sort) {
    case 'oldest':
      return (a, b) => byDate(key(a), key(b), 1) || byText(a.title, b.title) || a.id - b.id;
    case 'title':
      return (a, b) => byTextNoCase(a.title, b.title) || byDate(key(a), key(b), -1) || a.id - b.id;
    case 'series':
      return (a, b) => byTextNoCase(a.seriesName, b.seriesName) || byNumber(a.seriesOrder, b.seriesOrder)
        || byDate(key(a), key(b), 1) || byText(a.filename, b.filename) || a.id - b.id;
    case 'newest':
    default:
      return (a, b) => byDate(key(a), key(b), -1) || byText(a.title, b.title) || a.id - b.id;
  }
}

module.exports = {
  EFFECTIVE_KIND,
  MAX_NAME_LENGTH,
  ROLE_WEIGHT,
  ROLES,
  FILTER_SQL,
  SERMON_ROWS_SQL,
  SERIES_NAME_SQL,
  SERIES_YEAR_SQL,
  asciiLower,
  filterParams,
  intOption,
  sortOption,
  fetchSermonRows,
  sermonRowsById,
  toSermonRow,
  uniqueNames,
  dateKey,
  DATE_KEY_SQL,
  byDate,
  byText,
  rowComparator,
  localToday,
  isPlanned,
  PLANNED_SQL,
};
