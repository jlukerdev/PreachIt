'use strict';

/**
 * Where everything in an old library goes in the managed structure
 * (library/paths.js): each file has a source, a destination and a reason.
 * Pure: the library comes in as lists (scan.js), with what the user decided.
 * Whatever isn't decided has a safe answer: a sermon with no year goes to the
 * Inbox, both of two identical ones are kept, and a file that isn't clearly a
 * sermon's stays in the old library.
 *
 * Decisions, by path in the old library (what is absent isn't decided):
 * - sermons[path]: {year} for one with no date; {leave: true} for one of
 *   several identical ones,
 * - series[folder]: {year, name, standalone},
 * - files[path]: {to: 'sermon', sermon: path} | {to: 'series', series: folder}
 *   | {to: 'inbox'} | {to: 'none'}.
 */

const crypto = require('node:crypto');
const { findDate, sameName, withoutDate, yearInName, yearOf, INBOX_FOLDER, SERIES_FOLDER, YEAR_FOLDER } = require('../library-layout');
const { documentExtension, documentStem, withPlainExtension } = require('../sermon-files');
const { baseName, parentOf } = require('../library/folder-files');
const { clashes, cleanName, freeName, placeExtras, planSermon, MAX_NAME } = require('../library/paths');

const FULL_ORDERS = ['YMD', 'MDY', 'DMY'];
// Shorter names say too little to suggest a match by: the same name, or one that starts the other
const MIN_SAME = 3;
const MIN_START = 5;

const stemOf = (file) => {
  const name = baseName(file);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
};
const isYear = (year) => Number.isInteger(year) && YEAR_FOLDER.test(String(year));
const monthAndDay = (date) => (/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') ? date.slice(5).split('-').map(Number) : null);
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * A document's name without the date in it, when that is the sermon's date
 * (which the database keeps). Any other date is part of the name.
 * order: how the old layout reads dates in names, or null.
 */
function nameWithoutDate(sermon, order) {
  const stem = documentStem(withPlainExtension(baseName(sermon.path)));
  const day = monthAndDay(sermon.date);
  if (!day) return stem;
  for (const one of order ? [order, ...FULL_ORDERS] : FULL_ORDERS) {
    const match = findDate(stem, one);
    if (!match || match.month !== day[0] || match.day !== day[1]) continue;
    if (match.year === null ? one !== order : match.year !== yearOf(sermon.date)) continue;
    return withoutDate(stem, match, ' - ') || sermon.title || stem;
  }
  return stem;
}

/** A series' name from its folder: the last part, or the one above when that is only a year ("Easter/2022") */
function seriesNameOf(folder) {
  const parts = folder.split('/');
  while (parts.length > 1 && YEAR_FOLDER.test(parts.at(-1).trim())) parts.pop();
  return parts.at(-1).trim();
}

/** What is left of a name to recognise it by: no date, number, "Part 4 -", brackets, spaces or punctuation */
function looseKey(text) {
  let name = String(text ?? '').replace(/\([^)]*\)/g, ' ').replace(/\.(?:pdf|docx?|pptx?)$/i, '');
  const date = FULL_ORDERS.map((order) => findDate(name, order)).find((d) => d && d.year !== null);
  if (date) name = withoutDate(name, date, ' ');
  name = name.replace(/^\s*(?:(?:part|week|session|message)\s*)?\d{1,3}\s*(?:[-_.:)\u2013\u2014]+\s*|\s+(?=\D)|$)/i, '');
  return sameName(name).replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * The sermon or series a file seems to belong to, or null: by its name, the
 * date in it, or the folder it is in. The one answer that fits, or none.
 */
function suggestFor(file, { sermons, series }) {
  const only = (list) => (list.length === 1 ? { to: 'sermon', sermon: list[0].path } : null);
  const folder = parentOf(file.path);
  const here = sermons.filter((s) => parentOf(s.path) === folder);
  const key = looseKey(stemOf(file.path));
  if (key.length >= MIN_SAME) {
    const named = (list) => only(list.filter((s) => s.keys.includes(key)));
    const starts = () => only(here.filter((s) => s.keys.some((k) => Math.min(k.length, key.length) >= MIN_START && (k.startsWith(key) || key.startsWith(k)))));
    const match = named(here) ?? starts() ?? named(sermons);
    if (match) return match;
  }
  const date = findDate(stemOf(file.path), 'YMD') ?? findDate(stemOf(file.path), 'MDY');
  if (date && date.year !== null) {
    const pad = (n) => String(n).padStart(2, '0');
    const match = only(sermons.filter((s) => s.date === `${date.year}-${pad(date.month)}-${pad(date.day)}`));
    if (match) return match;
  }
  // The innermost series folder it is in; a series that is filed as standalone sermons has no folder to keep it in
  const around = series.filter((s) => folder === s.folder || folder.startsWith(`${s.folder}/`)).sort((a, b) => b.folder.length - a.folder.length)[0];
  if (around) {
    if (!around.standalone && around.year !== null) return { to: 'series', series: around.folder };
    return only(sermons.filter((s) => s.series === around.folder));
  }
  return folder ? only(here) : null;
}

/**
 * @param {object} library
 * @param {Array<{id: number, path: string, title: string|null, date: string|null, year: number|null, archived: boolean, hash: string|null, series: string|null}>} library.sermons
 * @param {Array<{path: string, size: number, online: boolean, document: boolean, hash?: string|null}>} library.files
 * @param {object} [decisions]
 * @param {{rootLength?: number, dateOrder?: string|null}} [options] rootLength:
 *   the new folder's own length; dateOrder: the old layout's
 */
function buildPlan({ sermons: rows, files }, decisions = {}, { rootLength = 0, dateOrder = null } = {}) {
  const decided = { sermons: {}, series: {}, files: {}, ...decisions };
  const said = (kind, key) => (Object.hasOwn(decided[kind], key) ? decided[kind][key] : {});

  // ----- each sermon's document
  const exact = new Map(files.map((f) => [f.path.normalize('NFC'), f]));
  const loose = new Map(files.map((f) => [sameName(f.path), f]));
  const used = new Set();
  const missing = [];
  const present = [];
  for (const row of rows) {
    const file = exact.get(row.path.normalize('NFC')) ?? loose.get(sameName(row.path));
    if (!file || used.has(file.path) || !documentExtension(withPlainExtension(baseName(file.path)))) {
      missing.push({ id: row.id, path: row.path, title: row.title, reason: file ? 'notSupported' : 'missing' });
      continue;
    }
    used.add(file.path);
    present.push({ ...row, file, year: yearOf(row.date) ?? row.year ?? null });
  }

  // ----- identical documents
  const twins = new Map();
  for (const s of present) if (s.hash) twins.set(s.hash, [...(twins.get(s.hash) ?? []), s]);
  const duplicates = [...twins.values()].filter((group) => group.length > 1);
  for (const group of duplicates) {
    for (const s of group) s.left = !!said('sermons', s.path).leave;
    if (group.every((s) => s.left)) group[0].left = false; // one of them always comes
  }
  const kept = present.filter((s) => !s.left);
  for (const s of kept) {
    const { year } = said('sermons', s.path);
    if (!yearOf(s.date) && isYear(year)) s.year = year;
    s.keys = [...new Set([looseKey(documentStem(baseName(s.path))), looseKey(s.title)])].filter(Boolean);
  }

  // ----- series
  const names = new Map(); // folder in the new library -> the names in it
  const list = (folder) => names.get(folder) ?? [];
  const add = (folder, name) => names.set(folder, [...list(folder), name]);
  const members = new Map();
  for (const s of kept) if (s.series) members.set(s.series, [...(members.get(s.series) ?? []), s]);
  const series = [...members].map(([folder, own]) => {
    const { name, year, standalone } = said('series', folder);
    const started = own.map((s) => yearOf(s.date) ?? s.year).filter(isYear).sort((a, b) => a - b)[0] ?? null;
    const single = own.length === 1;
    return {
      folder,
      name: cleanName(name) || cleanName(seriesNameOf(folder)) || 'Untitled series',
      year: isYear(year) ? year : started ?? yearInName(baseName(folder)),
      sermons: own.length,
      // One sermon isn't much of a series: often a folder for a topic
      single,
      standalone: standalone ?? single,
      to: null,
    };
  }).sort((a, b) => (a.folder < b.folder ? -1 : 1));
  for (const one of series) {
    if (one.standalone || one.year === null) continue;
    const parent = `${one.year}/${SERIES_FOLDER}`;
    const wanted = one.name;
    one.name = freeName(wanted, (n) => list(parent).some((taken) => sameName(taken) === sameName(n)));
    one.renamed = one.name !== wanted;
    one.to = `${parent}/${one.name}`;
    add(parent, one.name);
  }
  const seriesOf = new Map(series.map((s) => [s.folder, s]));

  // ----- the other files: whose they are
  const context = { sermons: kept, series };
  const sermonAt = new Map(kept.map((s) => [s.path, s]));
  const extras = new Map(); // sermon's path or series' folder -> files
  const attach = (key, file) => extras.set(key, [...(extras.get(key) ?? []), file]);
  const others = files.filter((f) => !used.has(f.path)).sort(byPath).map((file) => {
    const entry = { path: file.path, size: file.size, document: file.document, to: null, state: 'left', with: null, suggestion: null, sameAs: null };
    if (file.hash) entry.sameAs = kept.find((s) => s.hash === file.hash)?.path ?? null;
    const choice = said('files', file.path);
    const beside = kept.filter((s) => parentOf(s.path) === parentOf(file.path) && sameName(documentStem(baseName(s.path))) === sameName(stemOf(file.path)));
    if (choice.to === 'sermon' && sermonAt.has(choice.sermon)) {
      Object.assign(entry, { state: 'sermon', with: choice.sermon, reason: 'chosen' });
    } else if (choice.to === 'series' && !file.document && seriesOf.get(choice.series)?.to) {
      Object.assign(entry, { state: 'series', with: choice.series, reason: 'chosen' });
    } else if (choice.to === 'inbox') {
      Object.assign(entry, { state: 'inbox', reason: 'chosen' });
    } else if (choice.to === 'none') {
      entry.reason = 'chosen';
    } else if (!file.document && beside.length === 1) {
      Object.assign(entry, { state: 'sermon', with: beside[0].path, reason: 'sameName' });
    } else if (!file.document) {
      entry.suggestion = suggestFor(file, context);
    }
    if (entry.with) attach(entry.with, entry);
    return entry;
  });

  // ----- where each sermon goes
  // In order of path, so the same library always gives the same names
  const placed = [...kept].sort(byPath).map((s) => {
    const own = extras.get(s.path) ?? [];
    const inSeries = s.series ? seriesOf.get(s.series) : null;
    const folder = inSeries?.to ?? null;
    const reason = folder ? 'series' : isYear(s.year) ? 'year' : 'noYear';
    const document = withPlainExtension(baseName(s.path));
    let title = nameWithoutDate(s, dateOrder);
    if (!cleanName(title)) title = cleanName(s.title) || 'Sermon';
    // One with the document's name goes on having it
    const extraNames = own.map((e) => (e.reason === 'sameName' ? title + baseName(e.path).slice(stemOf(e.path).length) : baseName(e.path)));
    let planned;
    if (reason === 'noYear') {
      planned = planInbox(title, document, extraNames, list, rootLength);
    } else {
      planned = planSermon({ title, document, year: s.year, series: folder ? { folder } : null, extras: extraNames }, list, { rootLength });
    }
    const parent = own.length ? parentOf(planned.folder) : planned.folder;
    add(parent, own.length ? baseName(planned.folder) : baseName(planned.document));
    if (own.length) add(planned.folder, baseName(planned.document));
    planned.extras.forEach(({ path: to }, i) => {
      own[i].to = to;
      add(planned.folder, baseName(to));
    });
    return {
      id: s.id, path: s.path, file: s.file.path, size: s.file.size, to: planned.document, reason, title: s.title,
      date: s.date, year: s.year, archived: s.archived, series: folder ? s.series : null, renamed: planned.renamed,
    };
  });

  // A series' own files, and what goes to the Inbox, take what names are left
  for (const one of series) {
    const own = one.to ? extras.get(one.folder) ?? [] : [];
    placeExtras(own.map((e) => baseName(e.path)), one.to, list(one.to), rootLength).forEach(({ path: to }, i) => {
      own[i].to = to;
      add(one.to, baseName(to));
    });
  }
  for (const entry of others.filter((e) => e.state === 'inbox')) {
    if (entry.document) {
      const document = withPlainExtension(baseName(entry.path));
      entry.to = planInbox(cleanName(documentStem(document)) || 'Sermon', document, [], list, rootLength).document;
    } else {
      // Not a sermon's document: it keeps its name, loose in the Inbox
      entry.to = placeExtras([baseName(entry.path)], INBOX_FOLDER, list(INBOX_FOLDER), rootLength)[0].path;
    }
    add(INBOX_FOLDER, baseName(entry.to));
  }

  const copies = [
    ...placed.map((s) => ({ from: s.file, to: s.to, size: s.size })),
    ...others.filter((e) => e.to).map((e) => ({ from: e.path, to: e.to, size: e.size })),
  ];
  const onlineOf = new Map(files.map((f) => [f.path, f.online]));
  const plan = {
    sermons: placed,
    series: series.map((s) => ({ ...s, renamed: !!s.renamed })),
    files: others,
    duplicates: duplicates.map((group) => group.map((s) => ({ id: s.id, path: s.path, title: s.title, series: s.series, archived: s.archived, left: s.left }))),
    missing,
    leftSermons: [...present.filter((s) => s.left).map((s) => ({ id: s.id, path: s.path, title: s.title, reason: 'duplicate' })), ...missing],
    copies,
    totals: {
      sermons: placed.length,
      series: series.filter((s) => s.to).length,
      inbox: placed.filter((s) => s.reason === 'noYear').length + others.filter((e) => e.state === 'inbox').length,
      extras: others.filter((e) => e.with && e.to).length,
      left: others.filter((e) => !e.to).length,
      files: copies.length,
      bytes: copies.reduce((sum, c) => sum + c.size, 0),
      online: copies.filter((c) => onlineOf.get(c.from)).length,
    },
  };
  // What the user agreed to: another plan needs another look
  plan.signature = crypto.createHash('sha256')
    .update(JSON.stringify([copies.map((c) => [c.from, c.to, c.size]), plan.leftSermons.map((s) => s.path)])).digest('hex');
  return plan;
}

/** planSermon() for the Inbox: loose, or in a folder of its own when it has extra files */
function planInbox(title, document, extras, list, rootLength) {
  const wanted = cleanName(title);
  const stem = freeName(wanted, (s) => list(INBOX_FOLDER).some((n) => clashes(n, s)), MAX_NAME);
  const folder = extras.length ? `${INBOX_FOLDER}/${stem}` : INBOX_FOLDER;
  const name = stem + documentExtension(document);
  return { folder, document: `${folder}/${name}`, extras: placeExtras(extras, folder, [name], rootLength), renamed: stem !== wanted };
}

module.exports = { buildPlan, looseKey, seriesNameOf };
