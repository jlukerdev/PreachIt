'use strict';

/**
 * The inbox: what waits in it, what to suggest for each, and filing one into
 * the library (or taking that back). An entry is a loose file or a folder
 * directly in the Inbox. A request names one by its path, which is always
 * looked up in the folder as it is now: nothing else can be filed.
 *
 * Filing moves the files and writes the sermon's row in one operation
 * (index.js runOperation). The row has no file hash, which is how the indexer
 * knows a sermon it still has to analyse.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  INBOX_FOLDER, SERIES_FOLDER, YEAR_FOLDER, merge, resolveStored, sameName, sermonInFolder, storedDocumentValues,
} = require('../library-layout');
const { isDocumentName, withPlainExtension } = require('../sermon-files');
const { getStoredLayout } = require('../db/layout-store');
const { orderSeriesOf } = require('../db/series-order');
const { isOpenInOffice, SYSTEM_FILES } = require('./file-ops');
const { planSermon } = require('./paths');
const { readDocumentText } = require('./document-text');
const { dateFromText, fromFileName, hasNumber, matchSeries, numberingOf, numberOf } = require('./suggestions');

const MAX_UNDO = 20;
// A file this large with nothing on the disk is only in the cloud (a tiny one can be kept in the directory itself)
const PLACEHOLDER_SIZE = 4096;

const parentOf = (relative) => relative.slice(0, Math.max(0, relative.lastIndexOf('/')));
const baseName = (relative) => relative.slice(relative.lastIndexOf('/') + 1);
const text = (value) => (typeof value === 'string' ? value.trim() : '');

/** Files that aren't the user's to file: lock files, the system's, hidden ones */
const isIgnored = (name) => name.startsWith('.') || name.startsWith('~$') || SYSTEM_FILES.has(name.toLowerCase());
/** Stands for a file iCloud hasn't downloaded, or one a browser is still downloading (Safari's is a folder) */
const isArriving = (name) => /^\..+\.icloud$/i.test(name) || /\.(?:crdownload|part|partial|download)$/i.test(name);

/** A document's name as the library would have it. The extension counts in any case: filing writes it in lower case */
const documentName = (file) => withPlainExtension(baseName(file));
const isDocument = (file) => isDocumentName(documentName(file));

function md5(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5'); // as the indexer's file_hash
    fs.createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
  });
}

/** 'YYYY-MM-DD' for a day there is, in a year the library can have; else throws */
function checkDate(value) {
  const date = text(value);
  if (!date) throw new Error('Enter the date: it gives the year the sermon is filed under');
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : new Date(NaN);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date || !YEAR_FOLDER.test(date.slice(0, 4))) {
    throw new Error('That isn’t a date a sermon can be filed under');
  }
  return date;
}

/**
 * @param {object} deps
 * @param {*} deps.database DatabaseService
 * @param {ReturnType<import('./index').createLibrary>} deps.library
 * @param {() => ('MDY'|'DMY')} [deps.dateOrder] how this computer writes dates
 */
function createInbox({ database, library, dateOrder = () => 'MDY' }) {
  function requireRoot() {
    const root = library.managedRoot();
    if (!root) throw new Error('The Inbox needs a library in the new structure');
    return root;
  }

  // ----- what is waiting

  /** Everything in one of the inbox's folders: files and folders, relative to it, and whether something is still on its way */
  async function walk(folder) {
    const found = { files: [], folders: [], open: false, arriving: false, online: new Set() };
    const visit = async (relative) => {
      const entries = await fsp.readdir(path.join(folder, relative), { withFileTypes: true });
      const names = entries.map((e) => e.name);
      for (const entry of entries) {
        const at = relative ? `${relative}/${entry.name}` : entry.name;
        if (isArriving(entry.name)) found.arriving = true;
        if (entry.isDirectory()) {
          if (entry.name.startsWith('.')) continue;
          found.folders.push(at);
          await visit(at);
          continue;
        }
        if (isIgnored(entry.name)) continue;
        found.files.push(at);
        if (isOpenInOffice(entry.name, names)) found.open = true;
        await note(found, path.join(folder, at), at);
      }
    };
    await visit('');
    return found;
  }

  /** name: the file as the entry lists it */
  async function note(found, file, name) {
    const stat = await fsp.lstat(file);
    if (stat.size === 0 && isDocument(name)) found.arriving = true;
    if (stat.size >= PLACEHOLDER_SIZE && stat.blocks === 0) found.online.add(name);
  }

  const inOrder = (names) => [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  /**
   * One entry, or null when there is nothing in it to file.
   * problem: 'not-a-sermon' (a loose file of another type), 'no-document' (a
   * folder without one), 'syncing' (part of it hasn't arrived), 'open' (in
   * Word), 'unreadable' (no permission, say), or null. sermon: which document
   * it is, null when the user has to say. Beside the entry: the folders in it,
   * and the files that are only in the cloud (online), which aren't read.
   */
  async function readEntry(root, inbox, dirent, siblings) {
    const id = `${inbox}/${dirent.name}`;
    const absolute = path.join(root, inbox, dirent.name);
    const folder = dirent.isDirectory();
    let found;
    if (folder) {
      found = await walk(absolute);
      if (!found.files.length && !found.arriving) return null;
    } else {
      found = { files: [dirent.name], folders: [], open: isOpenInOffice(dirent.name, siblings), arriving: false, online: new Set() };
      await note(found, absolute, dirent.name);
    }
    if (isArriving(dirent.name)) found.arriving = true;
    const documents = inOrder(found.files.filter((file) => isDocument(file)));
    const top = documents.filter((file) => !file.includes('/'));
    const main = folder && top.length ? sermonInFolder(dirent.name, top.map(documentName)) : null;
    const sermon = top.find((file) => file === main) ?? top.find((file) => documentName(file) === main) ?? (documents.length === 1 ? documents[0] : null);
    const problem = found.arriving ? 'syncing'
      : !documents.length ? (folder ? 'no-document' : 'not-a-sermon')
        : found.open ? 'open' : null;
    return {
      entry: { id, name: dirent.name, folder, documents, sermon, files: inOrder(found.files), problem },
      folders: found.folders,
      online: found.online,
    };
  }

  /** The inbox's name on disk and what is in it; null when there is no inbox */
  async function readInbox(root) {
    const inbox = (await fsp.readdir(root)).find((name) => sameName(name) === sameName(INBOX_FOLDER));
    if (inbox === undefined) return null;
    const dirents = await fsp.readdir(path.join(root, inbox), { withFileTypes: true });
    return { inbox, dirents, names: dirents.map((d) => d.name) };
  }

  /** {available, entries}: available is false for a library with no inbox */
  async function list() {
    const root = library.managedRoot();
    const read = root ? await readInbox(root) : null;
    if (!read) return { available: false, entries: [] };
    const entries = [];
    for (const dirent of read.dirents) {
      if (isIgnored(dirent.name) && !isArriving(dirent.name)) continue;
      try {
        const one = await readEntry(root, read.inbox, dirent, read.names);
        if (one) entries.push(one.entry);
      } catch (error) {
        if (error.code === 'ENOENT') continue; // moved away while we looked
        console.error(`[inbox] Could not read ${dirent.name}:`, error);
        entries.push({
          id: `${read.inbox}/${dirent.name}`, name: dirent.name, folder: dirent.isDirectory(), documents: [], sermon: null, files: [], problem: 'unreadable',
        });
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    return { available: true, entries };
  }

  /** An entry as it is now, and the one of its documents that is the sermon */
  async function find(root, id, document) {
    const read = await readInbox(root);
    const dirent = read?.dirents.find((d) => `${read.inbox}/${d.name}` === id);
    const one = dirent ? await readEntry(root, read.inbox, dirent, read.names) : null;
    if (!one) throw new Error('That isn’t in the Inbox any more');
    const { entry, folders, online } = one;
    if (entry.problem === 'syncing') throw new Error(`“${entry.name}” hasn’t finished syncing. Try again when it has.`);
    if (!entry.documents.length) throw new Error(`“${entry.name}” has no sermon document`);
    const sermon = document ?? entry.sermon;
    if (!sermon) throw new Error('Choose which document is the sermon');
    if (!entry.documents.includes(sermon)) throw new Error('That document isn’t in the Inbox any more');
    const stored = (file) => (entry.folder ? `${entry.id}/${file}` : entry.id);
    return { entry, folders, sermon, online: online.has(sermon), stored, documentPath: stored(sermon) };
  }

  // ----- what the library has

  /**
   * The managed library's series whose folder is there, newest first, with
   * how each numbers its files and the next number. For a sermon that is in
   * one already (own, its row), that is worked out from the others, and next
   * is the number it has.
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
      const next = numbering && ((own?.series_id === series.id ? numberOf(own.filename) : null) ?? numbering.next);
      return [{ id: series.id, name: series.name, year: Number(parts[0]), folder: series.folder_path, last, numbering, next }];
    }).sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : a.name.localeCompare(b.name)));
  }

  const ROW = `SELECT s.*, v.title AS shown_title, v.preached_date AS shown_date, v.preached_location AS shown_location
    FROM sermons s JOIN v_sermons v ON v.id = s.id`;

  /**
   * The sermon this document already is, or null: one waiting here since
   * before, or one whose document is gone from its place while this has the
   * same contents (it was moved here by hand to be filed again).
   */
  async function sermonOf(root, stored, online) {
    const row = database.queryOne(`${ROW} WHERE s.filepath = ?`, [stored]);
    if (row || online) return row;
    const same = database.queryAll(`${ROW} WHERE s.file_hash = ?`, [await md5(path.join(root, stored))])
      .filter((s) => !fs.existsSync(database.resolveDocumentPath(s.filepath) ?? ''));
    return same.length === 1 ? same[0] : null;
  }

  const recentLocation = () => database.queryOne(`
    SELECT preached_location AS name FROM v_sermons
    WHERE trim(IFNULL(preached_location, '')) != '' AND IFNULL(archived, 0) = 0
    ORDER BY preached_date IS NULL, preached_date DESC, id DESC LIMIT 1`)?.name ?? null;

  /**
   * What to fill the form in with, for an entry and one of its documents.
   * known: it is a sermon already, and these are its own details; archived:
   * and it is hidden, which filing it ends.
   */
  async function suggest(id, document) {
    const root = requireRoot();
    const { entry, sermon, online, documentPath } = await find(root, id, document);
    const order = dateOrder();
    const named = fromFileName(documentName(sermon), order);
    const row = await sermonOf(root, documentPath, online);
    const series = seriesList(root, row);
    const date = row?.shown_date || named.date
      || (online ? null : dateFromText(await readDocumentText(path.join(root, documentPath)), order));
    const own = row ? series.find((s) => s.id === row.series_id) : null;
    return {
      document: sermon,
      known: !!row,
      archived: !!row?.archived,
      title: row?.shown_title || named.title || (entry.folder ? entry.name : ''),
      date: date ?? null,
      location: row ? row.shown_location ?? null : recentLocation(),
      seriesId: (own ?? matchSeries([...(entry.folder ? [entry.name] : []), named.title], series))?.id ?? null,
      series: series.map(({ id: seriesId, name, year, next }) => ({ id: seriesId, name, year, nextPart: next ?? null })),
    };
  }

  // ----- filing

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

  /**
   * Check a request and work out where everything goes. Changes nothing.
   * @param {object} request {id, document, title, date, location,
   *   series: null | {id} | {name}, part: number|null}
   */
  async function plan(request) {
    const root = requireRoot();
    const found = await find(root, request?.id, request?.document);
    const title = text(request.title);
    if (!title) throw new Error('A sermon needs a title');
    const date = checkDate(request.date);
    const row = await sermonOf(root, found.documentPath, found.online);

    let series = null;
    let name = title;
    let numbered = false;
    const wanted = request.series ?? null;
    if (wanted && wanted.id !== undefined) {
      const existing = seriesList(root, row).find((s) => s.id === wanted.id);
      if (!existing) throw new Error('Choose a series. If its folder was renamed, run an index first');
      series = { folder: existing.folder };
      const part = request.part ?? null;
      if (part !== null && existing.numbering && !hasNumber(title)) {
        if (!Number.isInteger(part) || part < 1 || part > 999) throw new Error('The part number must be from 1 to 999');
        name = existing.numbering.name(part, title);
        numbered = true;
      }
    } else if (wanted) {
      if (!text(wanted.name)) throw new Error('Name the new series');
      series = { name: text(wanted.name) };
    }

    const extras = found.entry.folder ? found.entry.files.filter((file) => file !== found.sermon) : [];
    const planned = planSermon(
      { title: name, document: documentName(found.sermon), year: Number(date.slice(0, 4)), series, extras },
      namesIn(root, row?.id),
      { rootLength: root.length },
    );
    return { root, found, title, date, location: text(request.location), row, series, seriesId: wanted?.id ?? null, numbered, planned };
  }

  /** Where a request would put the sermon, for the form: {document, extras, renamed, numbered: the part number is in the name} */
  async function destination(request) {
    const { numbered, planned } = await plan(request);
    return { document: planned.document, extras: planned.extras.length, renamed: planned.renamed, numbered };
  }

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

  // What filing did, to be able to take it back while the app is open
  const undoable = new Map();

  /** File an entry. Returns {undoId, sermonId, title, document} */
  async function file(request) {
    const { root, found, title, date, location, row, seriesId, planned } = await plan(request);
    const { entry, folders, stored, documentPath } = found;
    const moves = [
      { from: documentPath, to: planned.document },
      ...planned.extras.map(({ source, path: to }) => ({ from: stored(source), to })),
    ];
    const strayed = moves.slice(1).find((m) => database.queryOne('SELECT 1 AS present FROM sermons WHERE filepath = ?', [m.from]));
    if (strayed) {
      throw new Error(`“${baseName(strayed.from)}” is a sermon in your library too. Move it out of this folder in the Inbox, so each is filed by itself.`);
    }
    const entryFolders = entry.folder ? [entry.id, ...folders.map((folder) => `${entry.id}/${folder}`)] : [];
    const made = foldersToMake(root, moves.map((m) => m.to));
    const { layout } = getStoredLayout(database);

    const written = await library.runOperation({
      kind: 'file',
      steps: [
        ...moves.map((m) => ({ op: 'move', ...m })),
        ...innermostFirst(entryFolders).map((folder) => ({ op: 'removeFolder', path: folder })),
      ],
      write: (svc) => {
        const resolution = resolveStored(planned.document, layout);
        let inSeries = seriesId;
        let newSeries = null;
        if (planned.seriesFolder && inSeries === null) {
          const known = svc.queryOne('SELECT id FROM series WHERE folder_path = ?', [planned.seriesFolder]);
          inSeries = known?.id ?? Number(svc.run('INSERT INTO series (name, folder_path, created_at) VALUES (?, ?, ?)',
            [resolution.series.name, planned.seriesFolder, new Date().toISOString()]).lastInsertRowid);
          if (!known) newSeries = inSeries;
        }
        // As the indexer writes a sermon it has read without Claude
        const [values, metadata] = row
          ? storedDocumentValues(row.title, row.preached_date, row.preached_location, row.additional_metadata)
          : [{ date: null, location: null, title: null }, {}];
        const { source, ...merged } = merge(resolution, values);
        const columns = {
          ...merged,
          filepath: planned.document,
          filename: baseName(planned.document),
          series_id: inSeries,
          series_order: resolution.order,
          additional_metadata: JSON.stringify({
            ...metadata, preached_document: { date: values.date, location: values.location }, preached_source: source,
          }),
        };
        let id;
        let before = null;
        if (row) {
          id = row.id;
          const now = svc.queryOne('SELECT * FROM sermons WHERE id = ?', [id]);
          if (now?.filepath !== row.filepath) throw new Error('The library changed meanwhile. Try again');
          before = { row: now, overrides: svc.queryAll('SELECT field, value, updated_at FROM sermon_overrides WHERE sermon_id = ?', [id]) };
          svc.searchIndexRemove(id);
          // (an archived sermon that is filed again is wanted again)
          update(svc, id, [...PLACE, ...VALUES, 'archived'], { ...columns, archived: 0 });
        } else {
          const names = [...PLACE, ...VALUES];
          id = Number(svc.run(`INSERT INTO sermons (${names.join(', ')}, file_hash, summary) VALUES (${names.map(() => '?').join(', ')}, '', '')`,
            names.map((c) => columns[c])).lastInsertRowid);
        }
        // What the user confirmed, kept even where it is what the file says now:
        // the analysis to come may say something else
        const at = new Date().toISOString();
        setOverride(svc, id, 'title', title, at);
        setOverride(svc, id, 'preached_date', date, at);
        if (location) setOverride(svc, id, 'preached_location', location, at);
        else if (row?.shown_location) setOverride(svc, id, 'preached_location', null, at);
        svc.searchIndexAdd(id);
        return { id, before, newSeries };
      },
    });
    orderSeries(planned.seriesFolder);

    const undoId = crypto.randomUUID();
    undoable.set(undoId, { root, moves, entryFolders, made, seriesFolder: planned.seriesFolder, ...written });
    if (undoable.size > MAX_UNDO) undoable.delete(undoable.keys().next().value);
    return { undoId, sermonId: written.id, title, document: planned.document };
  }

  /** Put a series in date order. The filing stands if that fails: the next index run does it */
  function orderSeries(folder) {
    if (!folder) return;
    try {
      const member = database.queryOne('SELECT s.id FROM sermons s JOIN series ON series.id = s.series_id WHERE series.folder_path = ?', [folder]);
      if (member) orderSeriesOf(database, member.id);
    } catch (error) {
      console.error('[inbox] Could not put the series in order:', error);
    }
  }

  /** Take a filing back: the files to where they were in the inbox, and the sermon as it was (or gone, if it was new) */
  async function undo(undoId) {
    const filed = undoable.get(undoId);
    if (!filed || filed.root !== requireRoot()) throw new Error('This can’t be undone any more');
    const { id, before, newSeries, moves, made, entryFolders, seriesFolder } = filed;
    const current = database.queryOne('SELECT filepath FROM sermons WHERE id = ?', [id]);
    if (current?.filepath !== moves[0].to) throw new Error('The sermon has been moved or deleted since, so this can’t be undone');
    await library.runOperation({
      kind: 'unfile',
      steps: [
        ...entryFolders.map((folder) => ({ op: 'folder', path: folder })),
        ...moves.map((m) => ({ op: 'move', from: m.to, to: m.from })),
        ...made.map((folder) => ({ op: 'removeFolder', path: folder })),
      ],
      write: (svc) => {
        if (before) {
          svc.searchIndexRemove(id);
          // Analysed since: that is about the document, not where it is
          const analysed = svc.queryOne('SELECT file_hash FROM sermons WHERE id = ?', [id]).file_hash !== before.row.file_hash;
          update(svc, id, [...PLACE, ...(analysed ? [] : VALUES), 'archived'], before.row);
          svc.run('DELETE FROM sermon_overrides WHERE sermon_id = ?', [id]);
          for (const o of before.overrides) setOverride(svc, id, o.field, o.value, o.updated_at);
          svc.searchIndexAdd(id);
        } else {
          svc.deleteSermon(id);
        }
        if (newSeries !== null) svc.run('DELETE FROM series WHERE id = ? AND id NOT IN (SELECT series_id FROM sermons WHERE series_id IS NOT NULL)', [newSeries]);
      },
    });
    undoable.delete(undoId);
    orderSeries(seriesFolder);
    return null;
  }

  /** The inbox folder (absolute), to show it */
  async function folder() {
    const root = requireRoot();
    const read = await readInbox(root);
    if (!read) throw new Error('The Inbox folder isn’t there');
    return path.join(root, read.inbox);
  }

  return { list, suggest, destination, file, undo, folder };
}

module.exports = { createInbox };
