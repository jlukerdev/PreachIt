'use strict';

/**
 * What putting a sermon somewhere in a managed library needs, whether it
 * comes from the inbox (inbox.js) or from another place in it (refile.js):
 * the series there are, the names that are taken, and the sermon's row.
 */

const fs = require('node:fs');
const path = require('node:path');
const { SERIES_FOLDER, YEAR_FOLDER, merge, resolveStored, sameName, storedDocumentValues } = require('../library-layout');
const { orderSeriesOf } = require('../db/series-order');
const { baseName, parentOf } = require('./folder-files');
const { likeness, md5, runs, storedHashes, SAME_TEXT } = require('./moved');
const { readDocumentText } = require('./document-text');
const { numberingOf, numberOf } = require('./suggestions');

/** The folders of these paths that aren't there yet, innermost first */
function foldersToMake(root, files) {
  const folders = new Set();
  for (const file of files) {
    for (let folder = parentOf(file); folder; folder = parentOf(folder)) {
      if (!fs.existsSync(path.join(root, folder))) folders.add(folder);
    }
  }
  return innermostFirst(folders);
}
const innermostFirst = (folders) => [...folders].sort((a, b) => b.split('/').length - a.split('/').length);

const PLACE = ['filepath', 'filename', 'series_id', 'series_order'];
const VALUES = ['title', 'preached_date', 'preached_location', 'preached_year', 'additional_metadata'];
const update = (svc, id, columns, values) => svc.run(
  `UPDATE sermons SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...columns.map((c) => values[c]), id]);
const setOverride = (svc, id, field, value, at) => svc.run(`
  INSERT INTO sermon_overrides (sermon_id, field, value, updated_at) VALUES (?, ?, ?, ?)
  ON CONFLICT(sermon_id, field) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, [id, field, value, at]);

/** A date a date field can show, or null: Claude may have written "March 2025" */
const fullDate = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value ?? '') && !Number.isNaN(Date.parse(value)) ? value : null);
/** A series as the forms have it (seriesList()) */
const seriesOption = ({ id, name, year, numbering, next }) => ({ id, name, year, numbered: !!numbering, nextPart: next ?? null });

/** @param {*} database DatabaseService */
function createPlacing(database) {
  // What sermonOf() found by reading: a form asks again at every change
  const matches = new Map();

  /**
   * The managed library's series whose folder is there, newest first, with
   * how each numbers its files and the next number. For a sermon that is in
   * one already (own, its row), that is worked out from the others, and next
   * is the number it has, or null when it has none.
   */
  function seriesList(root, own = null) {
    const members = new Map();
    for (const s of database.queryAll('SELECT id, series_id, filename, preached_date FROM v_sermons WHERE series_id IS NOT NULL')) {
      if (!members.has(s.series_id)) members.set(s.series_id, []);
      members.get(s.series_id).push(s);
    }
    return database.queryAll('SELECT id, name, folder_path FROM series').flatMap((series) => {
      const parts = series.folder_path.split('/');
      if (parts.length !== 3 || !YEAR_FOLDER.test(parts[0]) || sameName(parts[1]) !== sameName(SERIES_FOLDER)) return [];
      if (!fs.existsSync(path.join(root, ...parts))) return [];
      const sermons = members.get(series.id) ?? [];
      const last = sermons.map((s) => s.preached_date).filter(Boolean).sort().at(-1) ?? parts[0];
      const names = (list) => list.map((s) => s.filename);
      const numbering = numberingOf(names(sermons.filter((s) => s.id !== own?.id))) ?? numberingOf(names(sermons));
      const next = numbering && (own?.series_id === series.id ? numberOf(own.filename) : numbering.next);
      return [{ id: series.id, name: series.name, year: Number(parts[0]), folder: series.folder_path, last, numbering, next }];
    }).sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : a.name.localeCompare(b.name)));
  }

  const ROW = `SELECT s.*, v.title AS shown_title, v.preached_date AS shown_date, v.preached_location AS shown_location
    FROM sermons s JOIN v_sermons v ON v.id = s.id`;
  /** A sermon's row, with its details as shown (shown_title, shown_date, shown_location); undefined if it is gone */
  const rowOf = (id) => database.queryOne(`${ROW} WHERE s.id = ?`, [id]);

  /**
   * The sermon a document in the inbox already is, as {row, edited}; row is
   * null for a new one. It is one waiting there since before, or one whose
   * document is gone from its place while this has the same contents (it was
   * moved here by hand to be filed again), or most of the same text (edited:
   * and changed here). It has to be the only one that fits. unsure: row is
   * null, but it can be one all the same: 'several' fit, or its contents are
   * only in the 'cloud' while a sermon's document is gone.
   */
  async function sermonOf(root, stored, online) {
    const waiting = database.queryOne(`${ROW} WHERE s.filepath = ?`, [stored]);
    if (waiting) return { row: waiting, edited: false, unsure: null };
    const absolute = path.join(root, stored);
    const gone = database.queryAll('SELECT id, filepath, file_hash, additional_metadata FROM sermons')
      .filter((s) => !fs.existsSync(database.resolveDocumentPath(s.filepath) ?? ''));
    if (!gone.length || online) return { row: null, edited: false, unsure: gone.length ? 'cloud' : null };
    const { mtimeMs, size } = fs.statSync(absolute);
    const key = JSON.stringify([absolute, mtimeMs, size, gone.map((s) => [s.id, s.filepath, storedHashes(s)])]);
    let match = matches.get(key);
    if (!match) {
      match = await matchByReading(stored, absolute, gone);
      matches.set(key, match);
      if (matches.size > 20) matches.delete(matches.keys().next().value);
    }
    const { id, edited, several } = match;
    return { row: id === null ? null : rowOf(id) ?? null, edited, unsure: several ? 'several' : null };
  }

  /** sermonOf() for sermons whose document is gone: {id, edited, several} */
  async function matchByReading(stored, absolute, gone) {
    const onlyOne = (found) => {
      const named = found.length > 1 ? found.filter((s) => sameName(baseName(s.filepath)) === sameName(baseName(stored))) : found;
      return named.length === 1 ? named[0].id : null;
    };
    const contents = await md5(absolute);
    const same = gone.filter((s) => storedHashes(s).includes(contents));
    if (same.length) return { id: onlyOne(same), edited: false, several: onlyOne(same) === null };
    const text = runs((await readDocumentText(absolute))?.body.join('\n') ?? '');
    const alike = [];
    for (const [index, s] of gone.entries()) {
      // There can be hundreds (a library that is still syncing): let the window have its turn
      if (index % 10 === 9) await new Promise(setImmediate);
      const body = database.queryOne('SELECT body FROM sermon_text WHERE sermon_id = ?', [s.id])?.body ?? '';
      if (likeness(text, runs(body)) >= SAME_TEXT) alike.push(s.id);
    }
    return alike.length === 1 ? { id: alike[0], edited: true, several: false } : { id: null, edited: false, several: alike.length > 1 };
  }

  /** Names in a library folder, with those of sermons whose document isn't there: their paths are still taken */
  function namesIn(root, except) {
    const stored = database.queryAll('SELECT id, filepath FROM sermons').filter((s) => s.id !== except).map((s) => s.filepath);
    return (folder) => {
      let names = [];
      try {
        names = fs.readdirSync(path.join(root, folder));
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      }
      // (a series is there when its folder is)
      if (sameName(baseName(folder)) === sameName(SERIES_FOLDER)) return names;
      const inside = `${sameName(folder)}/`;
      const depth = folder.split('/').length;
      const known = stored.filter((s) => sameName(s).startsWith(inside)).map((s) => s.split('/')[depth]);
      return [...names, ...known];
    };
  }

  /** The id of the series a sermon goes in: the one given, or the one with this folder, made if there is none. made: its id then, else null */
  function seriesFor(svc, folder, id = null) {
    if (!folder || id !== null) return { id, made: null };
    const known = svc.queryOne('SELECT id FROM series WHERE folder_path = ?', [folder]);
    if (known) return { id: known.id, made: null };
    const made = Number(svc.run('INSERT INTO series (name, folder_path, created_at) VALUES (?, ?, ?)',
      [baseName(folder), folder, new Date().toISOString()]).lastInsertRowid);
    return { id: made, made };
  }

  /**
   * A sermon's PLACE and VALUES columns with its document at this path, as
   * the indexer writes a sermon it has read without Claude. row: null for a
   * new sermon; contents: its document's hash, when known.
   */
  function placedColumns(row, document, seriesId, layout, contents = null) {
    const resolution = resolveStored(document, layout);
    const [values, metadata] = row
      ? storedDocumentValues(row.title, row.preached_date, row.preached_location, row.additional_metadata)
      : [{ date: null, location: null, title: null }, {}];
    const { source, ...merged } = merge(resolution, values);
    return {
      ...merged,
      filepath: document,
      filename: baseName(document),
      series_id: seriesId,
      series_order: resolution.order,
      additional_metadata: JSON.stringify({
        ...metadata,
        ...(contents ? { document_hash: contents } : {}),
        preached_document: { date: values.date, location: values.location },
        preached_source: source,
      }),
    };
  }

  /** Put a series in date order. What was done stands if that fails: the next index run does it */
  function orderSeries(folder) {
    if (!folder) return;
    try {
      const member = database.queryOne('SELECT s.id FROM sermons s JOIN series ON series.id = s.series_id WHERE series.folder_path = ?', [folder]);
      if (member) orderSeriesOf(database, member.id);
    } catch (error) {
      console.error('[library] Could not put the series in order:', error);
    }
  }

  return { seriesList, rowOf, sermonOf, namesIn, seriesFor, placedColumns, orderSeries };
}

module.exports = { createPlacing, foldersToMake, fullDate, seriesOption, innermostFirst, setOverride, update, PLACE, VALUES };
