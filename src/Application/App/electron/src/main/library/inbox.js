'use strict';

/**
 * The inbox: starting a new document in it, what waits in it, what to suggest for each, and filing one into
 * the library, or setting it aside (or taking either back). An entry is a loose file or a folder
 * directly in the Inbox. A request names one by its path, which is always
 * looked up in the folder as it is now: nothing else can be filed.
 *
 * Filing moves the files and writes the sermon's row in one operation
 * (index.js runOperation). The row has no file hash, which is how the indexer
 * knows a sermon it still has to analyse. Setting aside moves the files as
 * they are to the library's Set Aside folder, which nothing reads: no sermon
 * is made.
 */

const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { ASIDE_FOLDER, INBOX_FOLDER, YEAR_FOLDER, sameName, sermonInFolder } = require('../library-layout');
const { getStoredLayout } = require('../db/layout-store');
const { documentStem, withPlainExtension } = require('../sermon-files');
const { isOpenInOffice } = require('./file-ops');
const { baseName, documentName, inOrder, isArriving, isDocument, isIgnored, note, nothing, parentOf, readFolder } = require('./folder-files');
const { clashes, cleanName, freeName, planSermon, MAX_NAME, MAX_PATH, MIN_NAME } = require('./paths');
const { createPlacing, foldersToMake, fullDate, innermostFirst, seriesOption, setOverride, update, PLACE, VALUES } = require('./placing');
const { md5 } = require('./moved');
const { documentFrom } = require('./template');
const { readDocumentText } = require('./document-text');
const { dateFromText, fromFileName, hasNumber, matchSeries } = require('./suggestions');

const MAX_UNDO = 20;
const text = (value) => (typeof value === 'string' ? value.trim() : '');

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
  const { seriesList, sermonOf, namesIn, placedColumns, seriesFor, orderSeries } = createPlacing(database);

  function requireRoot() {
    const root = library.managedRoot();
    if (!root) throw new Error('The Inbox needs a library in the new structure');
    return root;
  }

  // ----- what is waiting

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
      found = await readFolder(absolute);
      if (!found.files.length && !found.arriving) return null;
    } else {
      found = { ...nothing(), files: [dirent.name], open: isOpenInOffice(dirent.name, siblings) };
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

  /** One of the root's own folders as it is called on disk; undefined when it isn't there */
  const nameInRoot = async (root, folder) => (await fsp.readdir(root)).find((name) => sameName(name) === sameName(folder));

  /** The inbox's name on disk and what is in it; null when there is no inbox */
  async function readInbox(root) {
    const inbox = await nameInRoot(root, INBOX_FOLDER);
    if (inbox === undefined) return null;
    const dirents = await fsp.readdir(path.join(root, inbox), { withFileTypes: true });
    return { inbox, dirents, names: dirents.map((d) => d.name) };
  }

  /** {available, entries, aside: there is a Set Aside folder}: available is false for a library with no inbox */
  async function list() {
    const root = library.managedRoot();
    const read = root ? await readInbox(root) : null;
    if (!read) return { available: false, entries: [], aside: false };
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
    return { available: true, entries, aside: (await nameInRoot(root, ASIDE_FOLDER)) !== undefined };
  }

  /** An entry as it is now (readEntry()), with all of it there */
  async function findEntry(root, id) {
    const read = await readInbox(root);
    const dirent = read?.dirents.find((d) => `${read.inbox}/${d.name}` === id && (!isIgnored(d.name) || isArriving(d.name)));
    const one = dirent ? await readEntry(root, read.inbox, dirent, read.names) : null;
    if (!one) throw new Error('That isn’t in the Inbox any more');
    if (one.entry.problem === 'syncing') throw new Error(`“${one.entry.name}” hasn’t finished syncing. Try again when it has.`);
    return one;
  }

  const storedIn = (entry) => (file) => (entry.folder ? `${entry.id}/${file}` : entry.id);
  /** The entry's own folders, as stored paths */
  const foldersOf = ({ entry, folders }) => (entry.folder ? [entry.id, ...folders.map((folder) => `${entry.id}/${folder}`)] : []);

  /** findEntry(), and the one of its documents that is the sermon */
  async function find(root, id, document) {
    const { entry, folders, online } = await findEntry(root, id);
    if (!entry.documents.length) throw new Error(`“${entry.name}” has no sermon document`);
    const sermon = document ?? entry.sermon;
    if (!sermon) throw new Error('Choose which document is the sermon');
    if (!entry.documents.includes(sermon)) throw new Error('That document isn’t in the Inbox any more');
    const stored = storedIn(entry);
    return { entry, folders, sermon, online: online.has(sermon), stored, documentPath: stored(sermon) };
  }

  // ----- a new document

  /**
   * Make a document in the inbox from the template, called what the user
   * named the sermon, as far as a file can be. Returns {name, file}: what it
   * is called, and where it is (absolute).
   * @param {string} title
   * @param {string} template absolute
   */
  async function start(title, template) {
    const root = requireRoot();
    if (!text(title)) throw new Error('Name the sermon');
    const inbox = (await nameInRoot(root, INBOX_FOLDER)) ?? INBOX_FOLDER;
    // Short enough for Word on Windows to open, as where it is filed is
    const max = Math.max(MIN_NAME, Math.min(MAX_NAME, MAX_PATH - root.length - inbox.length - '//.docx'.length));
    const wanted = cleanName(documentStem(withPlainExtension(text(title))), max);
    if (!wanted) throw new Error('A file can’t have that name. Use some letters or numbers');
    const contents = await documentFrom(template);
    const taken = namesIn(root)(inbox).map(withPlainExtension);
    const name = `${freeName(wanted, (stem) => taken.some((entry) => clashes(entry, stem)), max)}.docx`;
    // By way of a file of its own: the document is new, so it has today's date, not the template's
    const temporary = await fsp.mkdtemp(path.join(os.tmpdir(), 'preachit-new-'));
    try {
      const source = path.join(temporary, name);
      await fsp.writeFile(source, contents);
      await library.runOperation({ kind: 'start', steps: [{ op: 'copy', source, to: `${inbox}/${name}` }], write: () => null });
    } finally {
      // The document is made, or the reason it isn't is already thrown: a copy left behind is neither
      await fsp.rm(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        .catch((error) => console.error(`[inbox] Left ${temporary}: ${error.message}`));
    }
    return { name, file: path.join(root, inbox, name) };
  }

  // ----- what the library has

  const recentLocation = () => database.queryOne(`
    SELECT preached_location AS name FROM v_sermons
    WHERE trim(IFNULL(preached_location, '')) != '' AND IFNULL(archived, 0) = 0
    ORDER BY preached_date IS NULL, preached_date DESC, id DESC LIMIT 1`)?.name ?? null;

  /**
   * What to fill the form in with, for an entry and one of its documents.
   * known: it is a sermon already, and these are its own details; archived:
   * and it is hidden, which filing it ends;
   * editedFrom: it isn't quite the document that sermon had.
   */
  async function suggest(id, document) {
    const root = requireRoot();
    const { entry, sermon, online, documentPath } = await find(root, id, document);
    const order = dateOrder();
    const named = fromFileName(documentName(sermon), order);
    const { row, edited } = await sermonOf(root, documentPath, online);
    const series = seriesList(root, row);
    const date = fullDate(row?.shown_date) || named.date
      || (online ? null : dateFromText(await readDocumentText(path.join(root, documentPath)), order));
    const own = row ? series.find((s) => s.id === row.series_id) : null;
    return {
      document: sermon,
      known: !!row,
      archived: !!row?.archived,
      // Told by its text: the user should see which sermon it is taken for
      editedFrom: edited ? { title: row.shown_title, document: row.filepath } : null,
      title: row?.shown_title || named.title || (entry.folder ? entry.name : ''),
      date: date ?? null,
      location: row ? row.shown_location ?? null : recentLocation(),
      seriesId: (own ?? matchSeries([...(entry.folder ? [entry.name] : []), named.title], series))?.id ?? null,
      series: series.map(seriesOption),
    };
  }

  // ----- filing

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
    const { row } = await sermonOf(root, found.documentPath, found.online);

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

  // What filing and setting aside did, to be able to take it back while the app is open
  const undoable = new Map();
  function remember(done) {
    const undoId = crypto.randomUUID();
    undoable.set(undoId, done);
    if (undoable.size > MAX_UNDO) undoable.delete(undoable.keys().next().value);
    return undoId;
  }

  /** File an entry. Returns {undoId, sermonId, title, document} */
  async function file(request) {
    const { root, found, title, date, location, row, seriesId, planned } = await plan(request);
    const { stored, documentPath } = found;
    const moves = [
      { from: documentPath, to: planned.document },
      ...planned.extras.map(({ source, path: to }) => ({ from: stored(source), to })),
    ];
    const strayed = moves.slice(1).find((m) => database.queryOne('SELECT 1 AS present FROM sermons WHERE filepath = ?', [m.from]));
    if (strayed) {
      throw new Error(`“${baseName(strayed.from)}” is a sermon in your library too. Move it out of this folder in the Inbox, so each is filed by itself.`);
    }
    const entryFolders = foldersOf(found);
    const made = foldersToMake(root, moves.map((m) => m.to));
    const { layout } = getStoredLayout(database);
    // What a new sermon is found again by if it is moved before it is analysed
    const contents = row || found.online ? null : await md5(path.join(root, documentPath));

    const written = await library.runOperation({
      kind: 'file',
      steps: [
        ...moves.map((m) => ({ op: 'move', ...m })),
        ...innermostFirst(entryFolders).map((folder) => ({ op: 'removeFolder', path: folder })),
      ],
      write: (svc) => {
        const { id: inSeries, made: newSeries } = seriesFor(svc, planned.seriesFolder, seriesId);
        const columns = placedColumns(row, planned.document, inSeries, layout, contents);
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

    const undoId = remember({ root, moves, entryFolders, made, seriesFolder: planned.seriesFolder, ...written });
    return { undoId, sermonId: written.id, title, document: planned.document };
  }

  /**
   * Move an entry as it is to the Set Aside folder, made if there is none. For
   * anything that isn't to be a sermon, whatever its type. Returns {undoId,
   * name}, name being what it is called there. Not a sermon that is in the
   * library, or that can be one whose document is gone from its place: its
   * summary, topics and edits would be left with no document.
   */
  async function setAside(id) {
    const root = requireRoot();
    const found = await findEntry(root, id);
    const { entry, online } = found;
    const stored = storedIn(entry);
    for (const document of entry.documents) {
      const { row, edited, unsure } = await sermonOf(root, stored(document), online.has(document));
      const name = `“${baseName(document)}”`;
      const sermon = row && `“${row.shown_title || row.filepath}”`;
      if (row && edited) {
        throw new Error(`${name} has mostly the text of ${sermon}, whose document (${row.filepath}) is missing. If that is still syncing, wait for it. If this is that sermon, file it.`);
      }
      if (row) throw new Error(`${name} is the sermon ${sermon} in your library. To set it aside, delete that sermon from the library first: its document stays here.`);
      if (unsure === 'cloud') throw new Error(`${name} is only in the cloud, and a sermon’s document is missing, so Preach It can’t tell whether this is it. Open it once to download it, then try again.`);
      if (unsure) throw new Error(`${name} can be one of several sermons in your library whose documents are missing. If those are still syncing, wait for them. If this is one of them, file it.`);
    }
    const aside = (await nameInRoot(root, ASIDE_FOLDER)) ?? ASIDE_FOLDER;
    const taken = namesIn(root)(aside);
    const extension = entry.folder ? '' : path.extname(entry.name);
    const stem = entry.name.slice(0, entry.name.length - extension.length);
    const name = freeName(stem, (s) => taken.some((n) => sameName(n) === sameName(s + extension))) + extension;
    const to = `${aside}/${name}`;
    const moves = entry.files.map((file) => ({ from: stored(file), to: entry.folder ? `${to}/${file}` : to }));
    const made = foldersToMake(root, moves.map((m) => m.to));
    const entryFolders = foldersOf(found);
    await library.runOperation({
      kind: 'aside',
      steps: [
        ...moves.map((m) => ({ op: 'move', ...m })),
        ...innermostFirst(entryFolders).map((folder) => ({ op: 'removeFolder', path: folder })),
      ],
      write: () => null,
    });
    return { undoId: remember({ root, moves, entryFolders, made, aside: true }), name };
  }

  /** The files back to where they were in the inbox, and the folders made for them gone */
  const stepsBack = ({ entryFolders, moves, made }) => [
    ...entryFolders.map((folder) => ({ op: 'folder', path: folder })),
    ...moves.map((m) => ({ op: 'move', from: m.to, to: m.from })),
    ...made.map((folder) => ({ op: 'removeFolder', path: folder })),
  ];

  /** Take a filing back: the files to where they were in the inbox, and the sermon as it was (or gone, if it was new). Or what was set aside */
  async function undo(undoId) {
    const filed = undoable.get(undoId);
    if (!filed || filed.root !== requireRoot()) throw new Error('This can’t be undone any more');
    if (filed.aside) {
      await library.runOperation({ kind: 'unaside', steps: stepsBack(filed), write: () => null });
      undoable.delete(undoId);
      return null;
    }
    const { id, before, newSeries, moves, seriesFolder } = filed;
    const current = database.queryOne('SELECT filepath FROM sermons WHERE id = ?', [id]);
    if (current?.filepath !== moves[0].to) throw new Error('The sermon has been moved or deleted since, so this can’t be undone');
    if (moves.length > 1) {
      const put = new Set(moves.map((m) => m.to.normalize('NFC')));
      const folder = parentOf(moves[0].to);
      const added = (await readFolder(path.join(filed.root, folder))).files.find((name) => !put.has(`${folder}/${name}`.normalize('NFC')));
      if (added) throw new Error(`“${added}” was added to its folder since, so this can’t be undone`);
    }
    await library.runOperation({
      kind: 'unfile',
      steps: stepsBack(filed),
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

  /** The inbox folder (absolute), or the one for what was set aside, to show it */
  async function folder(which = 'inbox') {
    const root = requireRoot();
    if (which === 'aside') {
      const aside = await nameInRoot(root, ASIDE_FOLDER);
      if (aside === undefined) throw new Error(`The ${ASIDE_FOLDER} folder isn’t there`);
      return path.join(root, aside);
    }
    const read = await readInbox(root);
    if (!read) throw new Error('The Inbox folder isn’t there');
    return path.join(root, read.inbox);
  }

  return { list, start, suggest, destination, file, setAside, undo, folder };
}

module.exports = { createInbox };
