'use strict';

/**
 * What the app proposes for a sermon being filed, worked out here without
 * Claude: a date and title from its file name and text, the series its name
 * says it belongs to, and the next number in a series that numbers its files.
 * Pure. The user sees and confirms all of it, so when in doubt: nothing.
 */

const { findDate, titleFromName, sameName } = require('../library-layout');
const { documentStem } = require('../sermon-files');

const FIRST_LINES = 8;
const HEADING = 120; // characters: a longer line is prose, which may mention any date

/**
 * The first date with a year in a text. order: 'MDY' or 'DMY', how this
 * computer writes dates, for one like 3/4/2025 that could be either.
 */
function dateIn(text, order) {
  const other = order === 'DMY' ? 'MDY' : 'DMY';
  const match = ['YMD', order, other].map((o) => findDate(text, o)).find((d) => d && d.year !== null);
  if (!match) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return { match, date: `${match.year}-${pad(match.month)}-${pad(match.day)}` };
}

/** Every date written with a four-digit year in some lines */
function datesIn(lines, order) {
  const dates = new Set();
  for (const line of lines) {
    let rest = line.replace(/\//g, '-'); // file names, which findDate reads, have no "/"
    for (let found = dateIn(rest, order); found; found = dateIn(rest, order)) {
      if (/\d{4}/.test(rest.slice(found.match.start, found.match.end))) dates.add(found.date);
      rest = rest.slice(found.match.end);
    }
  }
  return [...dates];
}

/**
 * The date a document says it is for: the only one in its footer, else the
 * only one among its first headings. Several could be any of them.
 * @param {{body: string[], footer: string[]}|null} text
 */
function dateFromText(text, order) {
  if (!text) return null;
  const inFooter = datesIn(text.footer, order);
  if (inFooter.length) return inFooter.length === 1 ? inFooter[0] : null;
  const inHeadings = datesIn(text.body.slice(0, FIRST_LINES).filter((line) => line.length <= HEADING), order);
  return inHeadings.length === 1 ? inHeadings[0] : null;
}

/** {title, date} from a document's file name ('' and null when it has none) */
function fromFileName(name, order) {
  const stem = documentStem(name);
  const found = dateIn(stem, order);
  return { title: titleFromName(stem, found?.match ?? null) ?? '', date: found?.date ?? null };
}

/**
 * The series a name says it is part of: the series' own name, alone or
 * followed by a separator or a number ("Ephesians - Armor", "Ephesians Part
 * 5"). The longest name wins, then the first in the list.
 * @param {string[]} names of the inbox folder and the document
 * @param {Array<{id: number, name: string}>} series newest first
 */
function matchSeries(names, series) {
  const belongs = (name, to) => {
    const [text, start] = [sameName(name.trim()), sameName(to.trim())];
    if (start.length < 3 || !text.startsWith(start)) return false;
    return /^$|^\s*[-\u2013\u2014_:,(#]|^\s+(?:part|week|session|message)?\s*\d/.test(text.slice(start.length));
  };
  let best = null;
  for (const one of series) {
    if (names.some((name) => belongs(name, one.name)) && (!best || one.name.length > best.name.length)) best = one;
  }
  return best;
}

// "Part 5 - ", "Week 3: ", "01_", "3. ". A bare number needs a separator or a
// leading zero, so "1 Corinthians" and "1-2 Kings" aren't numbered
const NUMBERED = /^(?:(part|week|session|message)(\s*))?(\d{1,3})(?!\d)(\s*[-\u2013\u2014_.:)]+(?!\d)\s*|\s+|$)/i;
function numberedName(stem) {
  const m = NUMBERED.exec(stem);
  if (!m) return null;
  const [, word = '', gap = '', digits, separator] = m;
  if (!word && !/[^\s]/.test(separator) && !digits.startsWith('0')) return null;
  return { word, gap, digits, separator, number: Number(digits) };
}

/** Whether a title starts with a number of its own */
const hasNumber = (title) => numberedName(title.trim()) !== null;

/**
 * How a series numbers its files, from most of their names, or null:
 * {next, name(number, title)}.
 * @param {string[]} filenames
 */
function numberingOf(filenames) {
  const numbered = filenames.map((name) => numberedName(documentStem(name))).filter(Boolean);
  if (!numbered.length || numbered.length * 2 <= filenames.length) return null;
  const last = numbered.reduce((a, b) => (b.number > a.number ? b : a));
  const separator = last.separator || numbered.find((n) => n.separator)?.separator || ' - ';
  const width = numbered.some((n) => n.digits.startsWith('0')) ? Math.max(...numbered.map((n) => n.digits.length)) : 0;
  return {
    next: Math.min(last.number + 1, 999),
    name: (number, title) => `${last.word}${last.gap}${String(number).padStart(width, '0')}${separator}${title}`,
  };
}

/** The number a file name starts with, or null */
const numberOf = (filename) => numberedName(documentStem(filename))?.number ?? null;

module.exports = { fromFileName, dateFromText, matchSeries, numberingOf, numberOf, hasNumber };
