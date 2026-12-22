'use strict';

/**
 * How a sermon folder is organized, and what that says about each document:
 * the same rules as the indexer's library_layout.py,
 * for the setup preview and for library-scan.js, which must agree with
 * the indexer about which documents are in the library.
 * tests/fixtures/layout_cases.json keeps the two in step: a change here
 * needs the same change there.
 *
 * - markers mode: series are the folders holding a .library file, named from
 *   the last two parts of their path; documents in the sermon folder too.
 * - levels mode: each folder level below the sermon folder has a role
 *   (location, year, series or group); every Word document is indexed.
 * - managed mode: the structure the app itself keeps (managedPlace()):
 *   [year]/[sermon] and [year]/Series/[name]/[sermon], where a sermon with
 *   extra files has a folder of its own, and Inbox holds what isn't filed
 *   yet. It has no options.
 * The first two can read a date and a title from the file name. In managed
 * mode the file name is the title when nothing else gives one, and dates are
 * only in the database.
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const { EXTENSIONS, documentExtension, documentStem, isDocumentName } = require('./sermon-files');

const VERSION = 1;
const MODES = ['markers', 'levels', 'managed'];
const ROLES = ['location', 'year', 'series', 'group'];
const UNIQUE_ROLES = ['location', 'year', 'series'];
const SERIES_NAMES = ['folder', 'folderWithYear', 'folderWithLocation'];
const DATE_ORDERS = ['YMD', 'MDY', 'DMY', 'MD', 'DM'];

/** The layout of a library that has none saved: today's behaviour. */
const DEFAULT_LAYOUT = Object.freeze({
  version: VERSION,
  mode: 'markers',
  levels: [],
  notSeries: [],
  seriesName: 'folder',
  filename: { date: null, title: false },
});

const YEAR_MISMATCH = 'yearMismatch';
const YEAR_FOLDER_UNMATCHED = 'yearFolderUnmatched';
const TWO_DIGIT_YEAR_PIVOT = 70;

// Managed mode's own folders (matched in any case)
const INBOX_FOLDER = 'Inbox'; // in the library's root
const ASIDE_FOLDER = 'Set Aside'; // beside it: files the user keeps there, never read
const SERIES_FOLDER = 'Series'; // in a year folder

// Why scan() left something out of a managed library
const CHOOSE_SERMON = 'chooseSermon'; // a sermon folder where several documents could be the sermon
const OUTSIDE_STRUCTURE = 'outsideStructure'; // a document where the structure has no place for one

class LayoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LayoutError';
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
// A key's value, or the default when the key is absent (an explicit null is a value, as in Python)
const valueOf = (object, key, fallback) => (has(object, key) ? object[key] : fallback);
const cleanFolder = (p) => p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');

/**
 * The layout with every key filled in; throws LayoutError. Unknown keys and
 * values are refused rather than ignored.
 */
function validate(layout) {
  if (!isObject(layout)) throw new LayoutError('A layout must be an object');
  const unknown = Object.keys(layout).filter((k) => !has(DEFAULT_LAYOUT, k));
  if (unknown.length) throw new LayoutError(`Unknown layout key(s): ${unknown.sort().join(', ')}`);
  if (layout.version !== VERSION) {
    throw new LayoutError(`Unsupported layout version ${JSON.stringify(layout.version)} (expected ${VERSION})`);
  }
  const mode = valueOf(layout, 'mode', DEFAULT_LAYOUT.mode);
  if (!MODES.includes(mode)) throw new LayoutError(`Unknown layout mode ${JSON.stringify(mode)}`);

  const levels = valueOf(layout, 'levels', []);
  if (!Array.isArray(levels)) throw new LayoutError('levels must be a list of folder roles');
  for (const role of levels) {
    if (!ROLES.includes(role)) {
      throw new LayoutError(`Unknown folder role ${JSON.stringify(role)} (roles: ${ROLES.join(', ')})`);
    }
  }
  for (const role of UNIQUE_ROLES) {
    if (levels.filter((r) => r === role).length > 1) throw new LayoutError(`Only one folder level can be '${role}'`);
  }

  const notSeries = valueOf(layout, 'notSeries', []);
  if (!Array.isArray(notSeries) || !notSeries.every((p) => typeof p === 'string')) {
    throw new LayoutError('notSeries must be a list of folder paths');
  }
  const seriesName = valueOf(layout, 'seriesName', DEFAULT_LAYOUT.seriesName);
  if (!SERIES_NAMES.includes(seriesName)) throw new LayoutError(`Unknown seriesName ${JSON.stringify(seriesName)}`);

  const filename = valueOf(layout, 'filename', {});
  if (!isObject(filename)) throw new LayoutError('filename must be an object');
  const unknownFilename = Object.keys(filename).filter((k) => !has(DEFAULT_LAYOUT.filename, k));
  if (unknownFilename.length) throw new LayoutError(`Unknown filename key(s): ${unknownFilename.sort().join(', ')}`);
  const date = valueOf(filename, 'date', null);
  if (date !== null && !DATE_ORDERS.includes(date)) {
    throw new LayoutError(`Unknown date order ${JSON.stringify(date)} (orders: ${DATE_ORDERS.join(', ')})`);
  }
  const title = valueOf(filename, 'title', false);
  if (typeof title !== 'boolean') throw new LayoutError('filename.title must be true or false');

  if (mode === 'managed'
      && (levels.length || notSeries.length || seriesName !== DEFAULT_LAYOUT.seriesName || date !== null || title)) {
    throw new LayoutError("A managed library's structure is fixed: it takes no other layout settings");
  }

  return {
    version: VERSION,
    mode,
    levels: [...levels],
    notSeries: notSeries.map(cleanFolder),
    seriesName,
    filename: { date, title },
  };
}

// ---------------------------------------------------------------- dates in file names

// A month name (group mn), not the start of a longer word ("Marriage")
const MONTH = '(?<![a-z])(?<mn>jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?'
  + '|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![a-z])\\.?';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ORDINAL = '(?:st|nd|rd|th)?';

const NUMERIC = {
  YMD: [
    '(?<!\\d)(?<y>\\d{4})(?<s>[-._ ])(?<m>\\d{1,2})\\k<s>(?<d>\\d{1,2})(?!\\d)',
    '(?<!\\d)(?<y>\\d{4})(?<m>\\d{2})(?<d>\\d{2})(?!\\d)',
  ],
  MDY: [
    '(?<!\\d)(?<m>\\d{1,2})(?<s>[-._ ])(?<d>\\d{1,2})\\k<s>(?:(?<y>\\d{4})|(?<y2>\\d{2}))(?!\\d)',
    '(?<!\\d)(?<m>\\d{2})(?<d>\\d{2})(?<y>\\d{4})(?!\\d)',
  ],
  DMY: [
    '(?<!\\d)(?<d>\\d{1,2})(?<s>[-._ ])(?<m>\\d{1,2})\\k<s>(?:(?<y>\\d{4})|(?<y2>\\d{2}))(?!\\d)',
    '(?<!\\d)(?<d>\\d{2})(?<m>\\d{2})(?<y>\\d{4})(?!\\d)',
  ],
  // No year: not next to another separated number, so a full date isn't half-read
  MD: ['(?<!\\d)(?<!\\d[-._])(?<m>\\d{1,2})[-._](?<d>\\d{1,2})(?!\\d)(?![-._]\\d)'],
  DM: ['(?<!\\d)(?<!\\d[-._])(?<d>\\d{1,2})[-._](?<m>\\d{1,2})(?!\\d)(?![-._]\\d)'],
};

// Month names are unambiguous, so they are read whatever the order; the year is optional
const NAMED = [
  // March 4, 2019 · Mar 4 · Mar. 4th 2019
  `${MONTH}[ ._-]*(?<d>\\d{1,2})${ORDINAL}(?![a-z\\d])(?:,?[ ._-]*(?<y>\\d{4}))?(?!\\d)`,
  // 4 March 2019 · 4-Mar-2019 · 4th of March
  `(?<!\\d)(?<d>\\d{1,2})${ORDINAL}[ ._-]*(?:of[ ._-]+)?${MONTH}(?:,?[ ._-]*(?<y>\\d{4}))?(?!\\d)`,
  // 2019 March 4 · 2019-Sep-08
  `(?<!\\d)(?<y>\\d{4})[ ._-]+${MONTH}[ ._-]*(?<d>\\d{1,2})${ORDINAL}(?!\\d)`,
];

const COMPILED = Object.fromEntries(
  DATE_ORDERS.map((order) => [order, [...NUMERIC[order], ...NAMED].map((p) => new RegExp(p, 'gi'))]),
);
const MD_PATTERNS = new Set(['MD', 'DM'].flatMap((order) => COMPILED[order].slice(0, NUMERIC[order].length)));
const DAY_FIRST_PATTERNS = new Set(DATE_ORDERS.map((order) => COMPILED[order][NUMERIC[order].length + 1]));
const MAY_CONTEXT = /(st|nd|rd|th|of)(?![a-z])|[0-9]{4}/i;

/**
 * Whether a month/day with no year ("03-04") stands where a date would: at
 * the start of the name with two-digit numbers, in brackets, or at the end
 * after a dash. Not a chapter and verse ("Romans 1.11", "Psalm 23 1-6") or a
 * book range ("1-2 Kings").
 */
function mdInPlace(stem, start, end, text) {
  const before = stem.slice(0, start);
  const after = stem.slice(end);
  if (/[([]$/.test(before.trimEnd()) && /^[)\]]/.test(after.trimStart())) return true;
  if (!strip(before, ' _-([') && /^[0-9]{2}[-._][0-9]{2}$/.test(text)) return true;
  return !strip(after, ' _-)]') && /[-_\u2013\u2014]\s*$/.test(before);
}

const daysIn = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
const isValid = (year, month, day) => month >= 1 && month <= 12 && day >= 1 && day <= daysIn(year, month);

/**
 * The first date in a file name (without its extension) for this date
 * order, or null: {start, end, year (null when the name has none), month, day}.
 * A month and day with no year only count where a date would stand
 * (mdInPlace), and "May" before a day only with a year, an ordinal or "of".
 */
function findDate(stem, order) {
  if (order == null) return null;
  const found = [];
  for (const pattern of COMPILED[order]) {
    pattern.lastIndex = 0;
    for (const m of stem.matchAll(pattern)) {
      if (MD_PATTERNS.has(pattern) && !mdInPlace(stem, m.index, m.index + m[0].length, m[0])) continue;
      const g = m.groups;
      if (DAY_FIRST_PATTERNS.has(pattern) && g.mn.toLowerCase() === 'may' && !MAY_CONTEXT.test(m[0])) continue;
      const month = g.mn ? MONTHS.indexOf(g.mn.slice(0, 3).toLowerCase()) + 1 : Number(g.m);
      const day = Number(g.d);
      let year = null;
      if (g.y) {
        year = Number(g.y);
        if (year < 1900 || year > 2100) continue;
      } else if (g.y2) {
        const yy = Number(g.y2);
        year = (yy < TWO_DIGIT_YEAR_PIVOT ? 2000 : 1900) + yy;
      }
      if (!isValid(year ?? 2000, month, day)) continue;
      found.push({ start: m.index, end: m.index + m[0].length, year, month, day });
    }
  }
  if (!found.length) return null;
  // The earliest in the name; at the same place, the longest
  found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  return found[0];
}

// ---------------------------------------------------------------- titles and order

const SEPARATORS = ' \t-–—_.,;:';
const lstrip = (s, chars = SEPARATORS) => {
  let i = 0;
  while (i < s.length && chars.includes(s[i])) i += 1;
  return s.slice(i);
};
const rstrip = (s, chars = SEPARATORS) => {
  let i = s.length;
  while (i > 0 && chars.includes(s[i - 1])) i -= 1;
  return s.slice(0, i);
};
const strip = (s, chars = SEPARATORS) => lstrip(rstrip(s, chars), chars);

const YEAR_IN_NAME = /(?<![0-9])(19[0-9][0-9]|20[0-9][0-9]|2100)(?![0-9])/;
// A range of years: "2019-2020", "2019-20", "2019/2020"
const YEAR_RANGE = /(?<![0-9])(19[0-9][0-9]|20[0-9][0-9])\s*[-\u2013/]\s*([0-9]{4}|[0-9]{2})(?![0-9])/;
// "01_", "1. ", "3) ", "01 " -- not "1-2 Kings" or "1 Corinthians"
const LEADING_NUMBER = /^\s*(?:[0-9]{1,3}\s*[-_.)]+(?![0-9])|0[0-9]{0,2}(?=\s))\s*/;
// Larger numbers aren't an order (and don't fit an INTEGER column)
const MAX_ORDER = 2 ** 31 - 1;

/** The first year (1900-2100) in a folder name: "2019", "2019-2020 season", "FY2021". */
function yearInName(name) {
  const m = YEAR_IN_NAME.exec(name);
  return m ? Number(m[1]) : null;
}

/** Whether a folder name spans two years ("2019-2020 season"), so its first year may not be the date's. */
function isYearRange(name) {
  const m = YEAR_RANGE.exec(name);
  if (!m) return false;
  const first = Number(m[1]);
  const second = m[2].length === 4 ? Number(m[2]) : Math.floor(first / 100) * 100 + Number(m[2]);
  return second === first + 1;
}

/** The name with the date (and the separators and brackets around it) taken out. */
function withoutDate(stem, match, joiner) {
  if (!match) return stem;
  let left = stem.slice(0, match.start).trimEnd();
  let right = stem.slice(match.end).trimStart();
  if ((left.endsWith('(') || left.endsWith('[')) && (right.startsWith(')') || right.startsWith(']'))) {
    left = left.slice(0, -1);
    right = right.slice(1);
  }
  left = rstrip(left);
  right = lstrip(right);
  return [left, right].filter(Boolean).join(joiner);
}

/**
 * A title from the file name: without the date, the separators around it and
 * a leading order number ("01_", "1. "); underscores become spaces. "Part 3"
 * and a book number ("1 Corinthians") are kept. null if nothing is left.
 */
function titleFromName(stem, match) {
  let text = withoutDate(stem, match, ' - ');
  const stripped = text.replace(LEADING_NUMBER, '');
  if (strip(stripped)) text = stripped;
  text = strip(text.replace(/_/g, ' ').replace(/\s+/g, ' '));
  return text || null;
}

/** A document's place in its series from its name: "Part N", "Week N"/"Session N", "01_", "Message N". */
function orderFromName(stem) {
  for (const pattern of [/part\s*([0-9]+)/i, /(?:week|session)\s*([0-9]+)/i, /^([0-9]+)/, /message\s*([0-9]+)/i]) {
    const m = pattern.exec(stem);
    if (m) return m[1].replace(/^0+/, '').length <= 10 && Number(m[1]) <= MAX_ORDER ? Number(m[1]) : null;
  }
  return null;
}

// ---------------------------------------------------------------- the managed structure

// No series has more parts: a larger number in a name is a year or a date
const MAX_PART = 999;
const NAMED_PART = /(?:part|week|session|message)\s*[0-9]+/i;

const YEAR_FOLDER = /^(?:19[0-9]{2}|20[0-9]{2}|2100)$/;

// Where managedPlace() says a document is
const IN_LIBRARY = 'loose'; // [year]/x or [year]/Series/[name]/x: a sermon
const IN_SERMON_FOLDER = 'folder'; // one folder further down: the sermon or one of its extras
const EXTRA = 'extra'; // deeper in a sermon folder
const INBOX = 'inbox';
const ASIDE = 'aside';
const OUTSIDE = 'outside';
const HIDDEN = 'hidden';

/**
 * What a folder (its path as parts, from the library's root) is for in a
 * managed library. As the indexer's library_layout.managed_place.
 * @param {string[]} folders
 * @returns {{place: string, year: number|null, series: string|null}} series: its folder's path
 */
function managedPlace(folders) {
  const nowhere = (place) => ({ place, year: null, series: null });
  if (folders.some((f) => f.startsWith('.'))) return nowhere(HIDDEN);
  if (folders.length && folders[0].toLowerCase() === INBOX_FOLDER.toLowerCase()) return nowhere(INBOX);
  if (folders.length && folders[0].toLowerCase() === ASIDE_FOLDER.toLowerCase()) return nowhere(ASIDE);
  if (!folders.length || !YEAR_FOLDER.test(folders[0])) return nowhere(OUTSIDE);
  let rest = folders.slice(1);
  let series = null;
  if (rest.length && rest[0].toLowerCase() === SERIES_FOLDER.toLowerCase()) {
    if (rest.length === 1) return nowhere(OUTSIDE);
    series = folders.slice(0, 3).join('/');
    rest = rest.slice(2);
  }
  return { place: [IN_LIBRARY, IN_SERMON_FOLDER, EXTRA][Math.min(rest.length, 2)], year: Number(folders[0]), series };
}

/**
 * orderFromName() for a managed library's names, where a full date isn't read
 * as a number: "2025-03-04 Hope" and "2024 Focus" have none. A number called
 * a part, week, session or message is it whatever else is there ("Part 3 -
 * December 7"), and a date with no year isn't looked for ("3 - December").
 * As the indexer's part_number.
 */
function partNumber(stem) {
  const named = NAMED_PART.exec(stem);
  const match = named ? null
    : ['YMD', 'MDY', 'DMY'].map((order) => findDate(stem, order)).find((d) => d && d.year !== null) ?? null;
  const number = orderFromName(named ? named[0] : withoutDate(stem, match, ' '));
  return number !== null && number <= MAX_PART ? number : null;
}

/** Whether a stored document path is in a managed library's inbox. */
const inInbox = (storedPath) => storedPath.toLowerCase().startsWith(`${INBOX_FOLDER.toLowerCase()}/`);

/**
 * A name or path as compared: in any case, and with accents composed or
 * decomposed (macOS and OneDrive differ). As the indexer's same_name.
 */
const sameName = (text) => casefold(text.normalize('NFC')).normalize('NFC');

/**
 * Which of a sermon folder's documents is the sermon: the one with the
 * folder's name (of two types, the preferred one), else the only one. null
 * when that doesn't settle it. As the indexer's sermon_in_folder.
 */
function sermonInFolder(folderName, names) {
  const named = names.filter((n) => sameName(documentStem(n)) === sameName(folderName));
  if (named.length) {
    const rank = (n) => EXTENSIONS.indexOf(documentExtension(n));
    const lowest = Math.min(...named.map(rank));
    const best = named.filter((n) => rank(n) === lowest);
    return best.length === 1 ? best[0] : null;
  }
  return names.length === 1 ? names[0] : null;
}

// ---------------------------------------------------------------- one document

const splitPath = (relativePath) => relativePath.replace(/\\/g, '/').split('/').filter(Boolean);

const empty = (indexed) => ({
  indexed, series: null, location: null, year: null, seriesYear: false, date: null, title: null, order: null, warnings: [],
});

/**
 * What the file system says about one document (path relative to the sermon
 * folder, either separator). The layout must already be validated. In managed
 * mode, a document in a sermon folder resolves as that sermon: which of
 * several it is takes the folder's contents (scan()).
 * @param {string} relativePath
 * @param {object} layout
 * @param {{marked?: Iterable<string>}} [options] marked: in markers mode, the
 *   folders (relative, "/") holding a .library file
 */
function resolve(relativePath, layout, { marked } = {}) {
  return resolveParts(splitPath(relativePath), layout, marked);
}

// A stored path that is absolute on any system (one path_migration couldn't convert)
const ABSOLUTE_STORED = /^[\\/]|^[A-Za-z]:[\\/]/;

/**
 * resolve() for a path stored in the database: relative, split on "/" only
 * (as collect() splits, so a "\\" in a file name stays in it). An absolute
 * path isn't in the library: nothing. As the indexer's resolve_stored.
 */
function resolveStored(storedPath, layout, { marked } = {}) {
  if (ABSOLUTE_STORED.test(storedPath)) return resolveParts([], layout, marked);
  return resolveParts(storedPath.split('/').filter(Boolean), layout, marked);
}

/** resolve() for a path already split into folders and the file name. */
function resolveParts(parts, layout, marked) {
  if (!parts.length || !isDocumentName(parts[parts.length - 1])) return empty(false);
  const folders = parts.slice(0, -1);
  const name = parts[parts.length - 1];
  const stem = documentStem(name);
  const result = empty(true);
  if (layout.mode === 'managed') {
    const where = managedPlace(folders);
    if (where.place !== IN_LIBRARY && where.place !== IN_SERMON_FOLDER) return empty(false);
    return {
      ...result,
      series: where.series ? { folder: where.series, name: folders[2].trim() } : null,
      year: where.year,
      seriesYear: where.series !== null,
      title: titleFromName(stem, null),
      order: where.series ? partNumber(stem) : null,
    };
  }

  let series = null;
  let location = null;
  let folderYear = null;
  let yearRange = false;
  if (layout.mode === 'markers') {
    if (folders.length) {
      const folder = folders.join('/');
      const markedSet = marked instanceof Set ? marked : new Set(marked ?? []);
      if (!markedSet.has(folder)) return empty(false);
      series = { folder, name: folders.slice(-2).join(': ') };
    }
  } else {
    if (folders.some((f) => f.startsWith('.'))) return empty(false);
    const roles = Object.fromEntries(layout.levels.map((role, i) => [role, i]));
    if ('location' in roles && roles.location < folders.length) {
      location = folders[roles.location].trim() || null;
    }
    if ('year' in roles && roles.year < folders.length) {
      folderYear = yearInName(folders[roles.year]);
      yearRange = isYearRange(folders[roles.year]);
      if (folderYear === null) result.warnings.push(YEAR_FOLDER_UNMATCHED);
    }
    if ('series' in roles && roles.series < folders.length) {
      const index = roles.series;
      const folder = folders.slice(0, index + 1).join('/');
      const excluded = new Set(layout.notSeries.map((p) => p.toLowerCase()));
      if (!excluded.has(folder.toLowerCase())) {
        let seriesName = folders[index].trim();
        let extra = null;
        if (layout.seriesName === 'folderWithYear' && (roles.year ?? index) < index) {
          extra = yearInName(folders[roles.year]);
        } else if (layout.seriesName === 'folderWithLocation' && (roles.location ?? index) < index) {
          extra = folders[roles.location].trim() || null;
        }
        if (extra !== null) seriesName = `${seriesName} (${extra})`;
        series = { folder, name: seriesName };
      }
    }
  }

  const match = findDate(stem, layout.filename.date);
  let date = null;
  if (match) {
    // A folder spanning two years ("2019-2020 season") can't say which a month and day are in
    const year = match.year ?? (yearRange ? null : folderYear);
    if (year !== null && isValid(year, match.month, match.day)) {
      const pad = (n) => String(n).padStart(2, '0');
      date = `${String(year).padStart(4, '0')}-${pad(match.month)}-${pad(match.day)}`;
      const inFolder = folderYear === null || match.year === folderYear || (yearRange && match.year === folderYear + 1);
      if (match.year !== null && !inFolder) result.warnings.push(YEAR_MISMATCH);
    }
  }

  return {
    ...result,
    series,
    location,
    date,
    year: date ? Number(date.slice(0, 4)) : folderYear,
    title: layout.filename.title ? titleFromName(stem, match) : null,
    order: series ? orderFromName(withoutDate(stem, match, ' ')) : null,
  };
}

// ---------------------------------------------------------------- the file system and the document together

/** The year a stored date starts with ('2019-03-04' -> 2019), or null. */
function yearOf(date) {
  return typeof date === 'string' && /^[0-9]{4}/.test(date) ? Number(date.slice(0, 4)) : null;
}

// A date from the document that looks like a number (a year alone, 20190304)
// gives only its year: stored in a DATE column it would become a number.
const NUMBER_LIKE = /^\s*[-+]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][-+]?[0-9]+)?\s*$/;

/**
 * A sermon's indexed values from what the file system says (resolve()) and
 * what the document says (Claude's analysis: {date, location, title}, any of
 * them null). The file system wins; the document fills the gaps. But a year
 * that is only when the series started (seriesYear) gives way to one the
 * document says. As the
 * indexer's library_layout.merge.
 * @returns {{preached_date: string|null, preached_location: string|null, preached_year: number|null,
 *   title: string, source: {date: string|null, location: string|null, year: string|null, title: string|null}}}
 */
function merge(resolution, document) {
  const source = { date: null, location: null, year: null, title: null };
  const documentDate = document.date === null || document.date === undefined ? null : String(document.date);
  let date = resolution.date || null;
  if (date) source.date = 'filename';
  else if (documentDate && !NUMBER_LIKE.test(documentDate)) {
    date = documentDate;
    source.date = 'document';
  }
  let location = resolution.location || null;
  if (location) source.location = 'folder';
  else if (document.location) {
    location = document.location;
    source.location = 'document';
  }
  let year = yearOf(date);
  if (year !== null) source.year = source.date;
  else if (resolution.year !== null && resolution.year !== undefined
    && !(resolution.seriesYear && yearOf(documentDate) !== null)) {
    year = resolution.year;
    source.year = 'folder';
  } else if (yearOf(documentDate) !== null) {
    year = yearOf(documentDate);
    source.year = 'document';
  }
  let title = document.title;
  if (title) source.title = 'document';
  else if (resolution.title) {
    title = resolution.title;
    source.title = 'filename';
  } else {
    title = '';
  }
  return { preached_date: date || null, preached_location: location || null, preached_year: year, title, source };
}

/**
 * What the document (Claude's analysis) said about an indexed sermon, from
 * its stored columns: [{date, location, title}, its additional_metadata
 * object]. As the indexer's library_layout.stored_document_values.
 */
function storedDocumentValues(title, date, location, additionalMetadata) {
  // Metadata that isn't a JSON object (older versions) is kept aside
  let meta = {};
  if (additionalMetadata) {
    try {
      meta = JSON.parse(additionalMetadata);
    } catch {
      meta = { legacy_metadata: additionalMetadata };
    }
  }
  if (!isObject(meta)) meta = meta === null || meta === '' ? {} : { legacy_metadata: meta };
  const source = meta.preached_source;
  const stored = meta.preached_document;
  let values;
  if (isObject(stored)) values = { date: stored.date ?? null, location: stored.location ?? null };
  else if (!isObject(source)) values = { date, location };
  else values = { date: null, location: null };
  const fromDocument = isObject(source) ? source.title === 'document' : !!title;
  values.title = fromDocument ? title : null;
  return [values, meta];
}

// Near enough Python's str.casefold ("ß" -> "ss")
const casefold = (text) => String(text ?? '').toUpperCase().toLowerCase();

/**
 * Order for a series none of whose documents has a number in its name: by
 * date (a year-only sermon after its year's dates), then by file name.
 * @param {Array<[number, string|null, number|null, string]>} members [sermon id, date, year, file name]
 * @returns {Map<number, number>} sermon id -> 1..n
 */
function dateOrdered(members) {
  return new Map(sortedMembers(members, (m) => [casefold(m[3])]).map(([id], i) => [id, i + 1]));
}

/**
 * Order for a managed library's series, whether or not its names are
 * numbered: by date, then by the number in the name, then by name. Undated
 * sermons come last: the year they have is only their series' folder's. As
 * the indexer's managed_order.
 * @param {Array<[number, string|null, number|null, string]>} members as for dateOrdered
 * @returns {Map<number, number>} sermon id -> the number in its name when
 *   every name has its own and those of the dated sermons rise with their
 *   dates (so "Part 22" stays 22 with part 20 missing, and an undated part
 *   has its place by number), else 1..n
 */
function managedOrder(members) {
  const number = (m) => partNumber(documentStem(m[3]));
  const undated = members.map(([id, date, , filename]) => [id, date, null, filename]);
  const sorted = sortedMembers(undated, (m) => [number(m) === null ? 1 : 0, number(m) ?? 0, casefold(m[3])]);
  const numbers = sorted.map(number);
  const dated = numbers.filter((_, i) => sorted[i][1]);
  const keep = !numbers.includes(null) && new Set(numbers).size === numbers.length
    && dated.every((n, i) => i === 0 || dated[i - 1] < n);
  return new Map(sorted.map(([id], i) => [id, keep ? numbers[i] : i + 1]));
}

/** Members by date, then by what `rest` gives, then by id. */
function sortedMembers(members, rest) {
  const key = (member) => {
    const [id, date, year] = member;
    const sortDate = date ? String(date) : year !== null && year !== undefined ? `${year}-99` : null;
    return [sortDate === null ? 1 : 0, sortDate ?? '', ...rest(member), id];
  };
  // Strings by code point, as Python compares them (not UTF-16 units)
  const order = (a, b) => {
    if (typeof a !== 'string') return a < b ? -1 : a > b ? 1 : 0;
    const x = [...a];
    const y = [...b];
    for (let i = 0; i < Math.min(x.length, y.length); i += 1) {
      const d = x[i].codePointAt(0) - y[i].codePointAt(0);
      if (d) return d < 0 ? -1 : 1;
    }
    return x.length - y.length < 0 ? -1 : x.length > y.length ? 1 : 0;
  };
  const compare = (a, b) => {
    for (let i = 0; i < a.length; i += 1) {
      const d = order(a[i], b[i]);
      if (d) return d;
    }
    return 0;
  };
  return members.map((m) => [key(m), m]).sort((a, b) => compare(a[0], b[0])).map(([, m]) => m);
}

// ---------------------------------------------------------------- every document

async function readDir(dir) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * Entries as files or folders, as the indexer's os.walk sees them: a
 * symbolic link to a file is a file; one to a folder isn't gone into.
 */
async function classify(dir, entries) {
  return Promise.all(entries.map(async (e) => {
    if (!e.isSymbolicLink()) return { name: e.name, file: e.isFile(), directory: e.isDirectory() };
    try {
      return { name: e.name, file: (await fsp.stat(path.join(dir, e.name))).isFile(), directory: false };
    } catch {
      return { name: e.name, file: false, directory: false };
    }
  }));
}

const byName = (a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0);

/**
 * Every folder under root (root included, first; then each subfolder
 * and everything in it, by name, as the indexer's os.walk goes): whether
 * it holds a .library file, and its Word documents (sorted by name).
 * @param {string} root
 * @param {{skipHidden?: boolean}} [options] skipHidden: don't go into folders whose name starts with "."
 * @returns {Promise<Array<{dir: string, relative: string, marked: boolean, documents: string[]}>>}
 */
async function walk(root, { skipHidden = false } = {}) {
  const out = [];
  const pending = [root];
  while (pending.length) {
    const dir = pending.pop();
    const entries = await classify(dir, await readDir(dir));
    const names = entries.filter((e) => e.file).map((e) => e.name);
    out.push({
      dir,
      relative: dir === root ? '' : path.relative(root, dir).split(path.sep).join('/'),
      marked: dir !== root && names.some((name) => name.endsWith('.library')),
      documents: names.filter(isDocumentName).sort(byName),
    });
    const subfolders = entries
      .filter((e) => e.directory && !(skipHidden && e.name.startsWith('.')))
      .map((e) => e.name)
      .sort(byName);
    for (const name of subfolders.reverse()) pending.push(path.join(dir, name));
  }
  return out;
}

/** Every sermon document in a managed library's inbox, its folders included: [{path, relative}]. */
async function inboxDocuments(root) {
  const entries = await classify(root, await readDir(root));
  const found = [];
  for (const { name, directory } of entries) {
    if (!directory || name.toLowerCase() !== INBOX_FOLDER.toLowerCase()) continue;
    for (const folder of await walk(path.join(root, name), { skipHidden: true })) {
      for (const document of folder.documents) {
        found.push({
          path: path.join(folder.dir, document),
          relative: [name, folder.relative, document].filter(Boolean).join('/'),
        });
      }
    }
  }
  return found;
}

/**
 * Every document an index run reads, with what the layout says about it.
 * @param {string} root the sermon folder
 * @param {object} layout a validated layout
 * @param {Awaited<ReturnType<typeof walk>>} [folders] walk()'s result, if already read
 * @returns {Promise<Array<{path: string, relative: string, folder: string, resolution: object}>>}
 */
async function collect(root, layout, folders) {
  return (await scan(root, layout, folders)).documents;
}

/**
 * collect(), and in managed mode what the user has to sort out for it to be
 * read: notIndexed [{path, reason}], with a folder's path for CHOOSE_SERMON
 * and a document's for OUTSIDE_STRUCTURE. Extra files, the inbox and what
 * was set aside aren't listed. As the indexer's library_layout.scan.
 */
async function scan(root, layout, folders) {
  const markers = layout.mode === 'markers';
  const tree = folders ?? (await walk(root, { skipHidden: !markers }));
  const marked = new Set(tree.filter((f) => f.marked).map((f) => f.relative));
  const documents = [];
  const notIndexed = [];
  const sermonFolders = new Set(); // managed mode: those with a document of their own
  for (const folder of tree) {
    if (markers && folder.relative && !marked.has(folder.relative)) continue;
    let names = folder.documents;
    if (layout.mode === 'managed' && names.length) {
      const folderParts = folder.relative ? folder.relative.split('/') : [];
      const { place, series } = managedPlace(folderParts);
      // Deeper documents are a sermon's extras, unless there is no sermon
      // above them (folders come before their subfolders)
      const extraOfNothing = place === EXTRA && !sermonFolders.has(folderParts.slice(0, series ? 4 : 2).join('/'));
      if (place === IN_SERMON_FOLDER) {
        sermonFolders.add(folder.relative);
        const sermon = sermonInFolder(path.basename(folder.dir), names);
        if (sermon === null) notIndexed.push({ path: folder.relative, reason: CHOOSE_SERMON });
        names = sermon === null ? [] : [sermon];
      } else if (place === OUTSIDE || extraOfNothing) {
        for (const name of names) {
          notIndexed.push({ path: folder.relative ? `${folder.relative}/${name}` : name, reason: OUTSIDE_STRUCTURE });
        }
      }
    }
    for (const name of names) {
      const relative = folder.relative ? `${folder.relative}/${name}` : name;
      // Split here, not by resolve(): on macOS and Linux a backslash is part of a name
      const parts = [...(folder.relative ? folder.relative.split('/') : []), name];
      const resolution = resolveParts(parts, layout, marked);
      if (resolution.indexed) {
        documents.push({ path: path.join(folder.dir, name), relative, folder: folder.dir, resolution });
      }
    }
  }
  return { documents, notIndexed };
}

// ---------------------------------------------------------------- suggesting a layout

const SWAPPED = { MDY: 'DMY', DMY: 'MDY', MD: 'DM', DM: 'MD' };
// When two orders read as many names, the earlier one is suggested
const ORDER_PREFERENCE = ['YMD', 'MDY', 'DMY', 'MD', 'DM'];

/** A folder name that is a year and little else: "2019", "FY2021", "2019-20". */
function isPureYear(name) {
  if (yearInName(name) === null) return false;
  return name.replace(/\d/g, '').replace(/[^a-z]/gi, '').length <= 3;
}

/**
 * The date order the file names use: the order that reads the most names,
 * and whether the names can't tell month-first from day-first.
 * @param {string[]} stems file names without their extension
 */
function suggestDateOrder(stems) {
  const reads = Object.fromEntries(DATE_ORDERS.map((order) => [order, stems.map((s) => findDate(s, order))]));
  const count = (order) => reads[order].filter(Boolean).length;
  let best = null;
  for (const order of ORDER_PREFERENCE) {
    if (count(order) > 0 && (best === null || count(order) > count(best))) best = order;
  }
  if (best === null) return { order: null, matched: 0, ambiguous: null, example: null, confidence: null };
  let ambiguous = null;
  const swapped = SWAPPED[best];
  if (swapped && count(swapped) === count(best)) {
    // Both read the same names: ambiguous if they read some of them differently
    const differ = stems.some((_, i) => {
      const a = reads[best][i];
      const b = reads[swapped][i];
      return a && b && (a.month !== b.month || a.day !== b.day);
    });
    if (differ) ambiguous = best.startsWith('M') ? [best, swapped] : [swapped, best];
  }
  // A name the two orders read differently, to ask the user about
  let example = null;
  if (ambiguous) {
    const i = stems.findIndex((_, k) => {
      const a = reads[ambiguous[0]][k];
      const b = reads[ambiguous[1]][k];
      return a && b && (a.month !== b.month || a.day !== b.day);
    });
    const read = (m) => ({ month: m.month, day: m.day, year: m.year });
    example = { name: stems[i], [ambiguous[0]]: read(reads[ambiguous[0]][i]), [ambiguous[1]]: read(reads[ambiguous[1]][i]) };
  }
  const share = count(best) / stems.length;
  return {
    order: best,
    matched: count(best),
    ambiguous,
    example,
    confidence: share >= 0.5 && !ambiguous ? 'high' : 'low',
  };
}

/** A folder named for a month: "March", "03", "03 March", "3-Mar". */
function isMonthName(name) {
  const text = name.trim();
  if (/^(0?[1-9]|1[0-2])$/.test(text)) return true;
  return new RegExp(`^(?:[0-9]{1,2}[ ._-]*)?${MONTH}$`, 'i').test(text);
}

/**
 * A layout for a sermon folder, from its documents' paths:
 * - a level whose names are all years is `year`;
 * - a level above the series with a few names repeated under many parents,
 *   or directly above a year level, is `location`;
 * - the most common depth of a document's folder gives the `series` level;
 * - the date order is the one that reads the most file names.
 * Every choice comes with a confidence ('high' or 'low'): low ones are for
 * the user to check. dateAmbiguous names the two orders the names can't
 * tell apart (e.g. every day is 12 or less), for the user to choose.
 * @param {string[]} paths every Word document, relative to the sermon folder ("/" or "\\")
 * @param {{marked?: number}} [options] marked: folders holding a .library
 *   file; with any, markers mode is suggested (the library is set up that
 *   way) with today's file-name rules; levels and dateOrder are still worked
 *   out, for a switch to levels mode
 */
function suggest(paths, { marked = 0 } = {}) {
  const documents = paths.map(splitPath).filter((parts) => parts.length && isDocumentName(parts[parts.length - 1]));
  const stems = documents.map((parts) => documentStem(parts[parts.length - 1]));
  const date = suggestDateOrder(stems);

  // The series are at the depth with the most folders holding documents
  // (folders, not documents: a Handouts folder with many files doesn't
  // outweigh the series above it; ties go to the shallower depth). Documents
  // in the sermon folder itself say nothing about the levels.
  const below = documents.filter((parts) => parts.length > 1);
  const holders = new Map(); // folder path -> its parts
  for (const parts of below) holders.set(parts.slice(0, -1).join('/'), parts.slice(0, -1));
  const foldersAtDepth = new Map();
  for (const folder of holders.values()) {
    if (!foldersAtDepth.has(folder.length)) foldersAtDepth.set(folder.length, []);
    foldersAtDepth.get(folder.length).push(folder);
  }
  // Not a depth whose folders all have one name under several parents ("Handouts")
  const candidates = [...foldersAtDepth].filter(([, folders]) => {
    const names = new Set(folders.map((f) => f[f.length - 1].trim().toLowerCase()));
    return !(names.size === 1 && folders.length > 1);
  });
  candidates.sort((a, b) => b[1].length - a[1].length || a[0] - b[0]);
  const depth = candidates.length ? candidates[0][0] : 0;
  const tied = candidates.length > 1 && candidates[1][1].length === candidates[0][1].length;
  const reaching = below.filter((parts) => parts.length - 1 >= depth).length;

  // The folders at each level (as paths, so the same name under two parents counts twice)
  const levelFolders = Array.from({ length: depth }, () => new Set());
  for (const parts of below) {
    for (let i = 0; i < Math.min(depth, parts.length - 1); i += 1) levelFolders[i].add(parts.slice(0, i + 1).join('/'));
  }
  const namesAt = (i) => [...levelFolders[i]].map((p) => p.slice(p.lastIndexOf('/') + 1));

  const levels = Array(depth).fill('group');
  const confidence = Array(depth).fill('low');
  for (let i = 0; i < depth; i += 1) {
    const names = namesAt(i);
    const pure = names.filter(isPureYear).length / names.length;
    const withYear = names.filter((n) => yearInName(n) !== null).length / names.length;
    if (!levels.includes('year') && (pure === 1 || (withYear === 1 && i < depth - 1) || pure >= 0.8)) {
      levels[i] = 'year';
      confidence[i] = pure === 1 ? 'high' : 'low';
    }
  }
  const seriesLevel = depth - 1;
  // Months (Year > Month) aren't series
  if (depth > 0 && levels[seriesLevel] === 'group' && !namesAt(seriesLevel).every(isMonthName)) {
    levels[seriesLevel] = 'series';
    confidence[seriesLevel] = !tied && reaching / below.length >= 0.7 ? 'high' : 'low';
  }
  // Location: the best of the levels above the series that aren't years
  let location = null;
  for (let i = 0; i < seriesLevel; i += 1) {
    if (levels[i] !== 'group') continue;
    const names = namesAt(i);
    const distinct = new Set(names.map((n) => n.trim().toLowerCase())).size;
    const repeated = names.length >= 2 && distinct / names.length <= 0.5;
    const besideYear = (levels[i + 1] === 'year' || levels[i - 1] === 'year') && distinct <= 12;
    const score = repeated ? 2 : besideYear ? 1 : 0;
    if (score && (location === null || score > location.score)) location = { index: i, score };
  }
  if (location) {
    levels[location.index] = 'location';
    confidence[location.index] = location.score === 2 || levels[location.index + 1] === 'year' ? 'high' : 'low';
  }

  // A series name that comes back in other years (Advent) gets its year, or else its location
  let seriesName = 'folder';
  if (levels[seriesLevel] === 'series') {
    const names = namesAt(seriesLevel).map((n) => n.trim().toLowerCase());
    if (new Set(names).size < names.length) {
      if (levels.indexOf('year') !== -1 && levels.indexOf('year') < seriesLevel) seriesName = 'folderWithYear';
      else if (levels.indexOf('location') !== -1) seriesName = 'folderWithLocation';
    }
  }

  // A month and day with no year need a year folder; and they are easily
  // something else (a chapter and verse), so the user checks them
  let dateOrder = date.order;
  let dateConfidence = date.confidence;
  let dateAmbiguous = date.ambiguous;
  let dateExample = date.example;
  if (dateOrder === 'MD' || dateOrder === 'DM') {
    if (!levels.includes('year')) {
      dateOrder = null;
      dateConfidence = null;
      dateAmbiguous = null;
      dateExample = null;
    } else {
      dateConfidence = 'low';
    }
  }

  return {
    layout: validate({
      version: VERSION,
      mode: marked > 0 ? 'markers' : 'levels',
      levels,
      seriesName,
      // Markers mode is today's set-up: it keeps today's behaviour unless the user changes it
      filename: marked > 0 ? { ...DEFAULT_LAYOUT.filename } : { date: dateOrder, title: true },
    }),
    confidence: { levels: confidence, date: dateConfidence },
    dateOrder,
    dateAmbiguous,
    // When ambiguous: a file name (without .docx) and how each order reads it ({month, day, year|null})
    dateExample,
    dateMatched: date.matched,
    documents: documents.length,
  };
}

module.exports = {
  VERSION,
  MODES,
  ROLES,
  SERIES_NAMES,
  DATE_ORDERS,
  DEFAULT_LAYOUT,
  YEAR_MISMATCH,
  YEAR_FOLDER_UNMATCHED,
  INBOX_FOLDER,
  ASIDE_FOLDER,
  IN_SERMON_FOLDER,
  managedPlace,
  YEAR_FOLDER,
  SERIES_FOLDER,
  CHOOSE_SERMON,
  OUTSIDE_STRUCTURE,
  LayoutError,
  validate,
  findDate,
  yearInName,
  withoutDate,
  titleFromName,
  orderFromName,
  isDocumentName,
  resolve,
  resolveStored,
  yearOf,
  merge,
  storedDocumentValues,
  dateOrdered,
  managedOrder,
  sameName,
  sermonInFolder,
  inInbox,
  inboxDocuments,
  walk,
  collect,
  scan,
  suggest,
};
