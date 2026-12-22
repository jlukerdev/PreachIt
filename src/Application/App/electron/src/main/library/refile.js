'use strict';

/**
 * Sermons that are filed already, in a managed library: the extra files kept
 * with one (or with a series), adding one, moving a sermon (another title,
 * year or series) and renaming a series. A sermon keeps its row, so nothing
 * known about it changes but where it is; the files and the row change in one
 * operation (index.js runOperation).
 *
 * Extra files are read from the folder each time and never stored.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const {
  INBOX_FOLDER, IN_SERMON_FOLDER, SERIES_FOLDER, YEAR_FOLDER, inInbox, managedPlace, sameName, sermonInFolder,
} = require('../library-layout');
const { documentStem, isDocumentName } = require('../sermon-files');
const { getStoredLayout } = require('../db/layout-store');
const { baseName, inOrder, isIgnored, note, nothing, parentOf, readFolder } = require('./folder-files');
const { cleanName, placeExtras, planSermon, MAX_PATH } = require('./paths');
const { createPlacing, fullDate, innermostFirst, seriesOption, setOverride, update, PLACE, VALUES } = require('./placing');
const { hasNumber } = require('./suggestions');

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const sameText = (a, b) => (a ?? '') === (b ?? '');
/** The same path but for how its accents are stored */
const samePath = (a, b) => a.normalize('NFC') === b.normalize('NFC');

// Types that are looked at or played, not run (so not Office's that can hold macros, which its old .doc, .xls and .ppt can, or SVG, which can hold a script). Anything else is asked about before it is opened
const HARMLESS = new Set(('docx dotx rtf odt txt md pages pdf pptx ppsx odp key xlsx ods csv numbers '
  + 'png jpg jpeg gif bmp tif tiff webp heic mp3 m4a wav aac aif aiff flac ogg wma mp4 m4v mov avi mkv wmv webm '
  + 'srt vtt epub').split(' '));
const typeOf = (name) => (/[^.]\.([^.\s]+)$/.exec(baseName(name))?.[1] ?? '').toLowerCase();
/** Whether opening a file could run something */
const mayRun = (name) => !HARMLESS.has(typeOf(name));

/**
 * @param {object} deps
 * @param {*} deps.database DatabaseService
 * @param {ReturnType<import('./index').createLibrary>} deps.library
 */
function createRefile({ database, library }) {
  const { seriesList, rowOf, namesIn, placedColumns, seriesFor, orderSeries } = createPlacing(database);

  function requireRoot() {
    const root = library.managedRoot();
    if (!root) throw new Error('This library isn’t one whose files Preach It manages');
    return root;
  }

  function sermonRow(id) {
    const row = Number.isInteger(id) ? rowOf(id) : null;
    if (!row) throw new Error('That sermon isn’t in the library any more');
    return row;
  }

  // ----- where a sermon is

  /**
   * A sermon's own folder and everything in it, or folder null for one that
   * has none: a loose document, or one in a folder whose sermon is another
   * document (or can't be told). Null when the document isn't there.
   */
  async function homeOf(root, row) {
    const absolute = path.join(root, row.filepath);
    if (path.isAbsolute(row.filepath) || !fs.existsSync(absolute)) return null;
    const folder = parentOf(row.filepath);
    const { place, series } = managedPlace(folder ? folder.split('/') : []);
    if (place === IN_SERMON_FOLDER) {
      const names = await fsp.readdir(path.dirname(absolute));
      const sermon = sermonInFolder(baseName(folder), names.filter(isDocumentName));
      if (sermon !== null && samePath(sermon, baseName(row.filepath))) {
        const found = await readFolder(path.dirname(absolute));
        const extras = found.files.filter((file) => !samePath(file, baseName(row.filepath)));
        return { ...found, folder, series, extras };
      }
    }
    return { ...nothing(), folder: null, series, extras: [] };
  }

  async function requireHome(root, row) {
    if (inInbox(row.filepath)) throw new Error(`This sermon is waiting in the ${INBOX_FOLDER}. File it from there.`);
    const home = await homeOf(root, row);
    if (!home) throw new Error(`Its document isn’t there: ${row.filepath}`);
    if (home.arriving) throw new Error('Its folder hasn’t finished syncing. Try again when it has.');
    return home;
  }

  // ----- extra files

  const listed = (found, names) => inOrder(names).map((name) => ({ name, type: typeOf(name), size: found.sizes.get(name) ?? null }));

  /** {root, folder, found, names}: the extra files of a sermon or series, and the folder their names are in; null when it has none to show */
  async function extrasOf(kind, id) {
    const root = library.managedRoot();
    if (!root) return null;
    if (kind === 'sermon') {
      const row = sermonRow(id);
      const home = await homeOf(root, row);
      if (!home) return null;
      return { root, folder: home.folder, found: home, names: home.extras, canAdd: !inInbox(row.filepath) };
    }
    if (kind !== 'series') throw new Error('Not a sermon or a series');
    const series = seriesRow(id);
    const folder = series.folder_path;
    let entries;
    try {
      entries = await fsp.readdir(path.join(root, folder), { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    const found = nothing();
    const names = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) continue;
        // A folder with a document is a sermon's; any other holds files of the series
        const inside = await readFolder(path.join(root, folder, entry.name));
        if (inside.files.some((file) => !file.includes('/') && isDocumentName(file))) continue;
        for (const file of inside.files) {
          names.push(`${entry.name}/${file}`);
          found.sizes.set(`${entry.name}/${file}`, inside.sizes.get(file));
        }
      } else if (!isIgnored(entry.name) && !isDocumentName(entry.name)) {
        names.push(entry.name);
        await note(found, path.join(root, folder, entry.name), entry.name);
      }
    }
    return { root, folder, found, names, canAdd: false };
  }

  /** {available, canAdd, files: [{name, type, size}]}; name is the path in the sermon's or series' folder */
  async function files(kind, id) {
    const extras = await extrasOf(kind, id);
    if (!extras) return { available: false, canAdd: false, files: [] };
    return { available: true, canAdd: extras.canAdd, files: listed(extras.found, extras.names) };
  }

  /** The absolute path of one of files(), looked up in the folder as it is now: nothing else can be opened */
  async function fileOf(kind, id, name) {
    const extras = await extrasOf(kind, id);
    if (!extras?.names.includes(name)) throw new Error('That file isn’t there any more');
    const file = path.join(extras.root, extras.folder, name);
    if (!(await fsp.lstat(file)).isFile()) throw new Error('That isn’t a file, but a link to somewhere else');
    return { file, mayRun: mayRun(name) };
  }

  // ----- changing where a sermon is

  /**
   * Move a sermon's files, and its row with them. moves: the document first.
   * What is shown as its title and date stays, unless shown says otherwise.
   * @param {object} change
   * @param {{title?: string, date?: string|null}} [change.shown] what the user entered
   * @param {object[]} [change.copies] more steps (files added)
   */
  async function relocate({ kind, row, document, moves, copies = [], removed = [], seriesFolder, seriesId, shown = {} }) {
    const { layout } = getStoredLayout(database);
    const oldSeries = row.series_id === null ? null : database.queryOne('SELECT id, folder_path FROM series WHERE id = ?', [row.series_id]);
    const title = shown.title ?? row.shown_title;
    const date = shown.date === undefined ? row.shown_date : shown.date;
    await library.runOperation({
      kind,
      steps: [
        ...moves.map((m) => ({ op: 'move', ...m })),
        ...copies,
        ...removed.map((folder) => ({ op: 'removeFolder', path: folder })),
      ],
      write: (svc) => {
        if (svc.queryOne('SELECT filepath FROM sermons WHERE id = ?', [row.id])?.filepath !== row.filepath) {
          throw new Error('The library changed meanwhile. Try again');
        }
        const { id: inSeries } = seriesFor(svc, seriesFolder, seriesId);
        svc.searchIndexRemove(row.id);
        if (document !== row.filepath) update(svc, row.id, [...PLACE, ...VALUES], placedColumns(row, document, inSeries, layout));
        // What the user entered is kept, even where the document says the same: a later analysis may not
        const after = svc.queryOne('SELECT title, preached_date FROM v_sermons WHERE id = ?', [row.id]);
        const at = new Date().toISOString();
        if (!sameText(title, row.shown_title) || !sameText(title, after.title)) setOverride(svc, row.id, 'title', title, at);
        if (!sameText(date, row.shown_date) || !sameText(date, after.preached_date)) {
          const indexed = svc.queryOne('SELECT preached_date FROM sermons WHERE id = ?', [row.id]).preached_date;
          // No date where none is known is no edit: as one, it would hide the folder's year too
          if (!date && !indexed) svc.run("DELETE FROM sermon_overrides WHERE sermon_id = ? AND field = 'preached_date'", [row.id]);
          else setOverride(svc, row.id, 'preached_date', date || null, at);
        }
        svc.searchIndexAdd(row.id);
        // Another sermon whose document was kept here as an extra goes along
        for (const { from, to } of moves) {
          const other = svc.queryOne('SELECT id, series_id, series_order FROM sermons WHERE filepath = ? AND id != ?', [from, row.id]);
          if (!other) continue;
          svc.searchIndexRemove(other.id);
          update(svc, other.id, PLACE, {
            filepath: to, filename: baseName(to), series_id: inSeries, series_order: other.series_id === inSeries ? other.series_order : null,
          });
          svc.searchIndexAdd(other.id);
        }
        // A series whose last sermon and folder are gone is gone
        if (oldSeries && oldSeries.id !== inSeries && !fs.existsSync(path.join(library.managedRoot(), oldSeries.folder_path))) {
          svc.run('DELETE FROM series WHERE id = ? AND id NOT IN (SELECT series_id FROM sermons WHERE series_id IS NOT NULL)', [oldSeries.id]);
        }
      },
    });
    orderSeries(seriesFolder);
    if (oldSeries && oldSeries.folder_path !== seriesFolder) orderSeries(oldSeries.folder_path);
  }

  /** namesIn(), without what is the sermon's own: its name isn't taken for itself */
  function otherNames(root, row, home) {
    const own = home.folder ?? row.filepath;
    const names = namesIn(root, row.id);
    return (folder) => (sameName(folder) === sameName(parentOf(own)) ? names(folder).filter((n) => !samePath(n, baseName(own))) : names(folder));
  }

  /**
   * Copy files (absolute paths, chosen by the user) to a sermon. A loose one
   * gets a folder of its own first. Returns {document, added}: where the
   * sermon's document is now and how many files were added.
   */
  async function add(id, sources) {
    const root = requireRoot();
    const row = sermonRow(id);
    const home = await requireHome(root, row);
    const wanted = sources.map((source) => path.basename(source));
    let document = row.filepath;
    let placed;
    if (home.folder) {
      const present = await fsp.readdir(path.join(root, home.folder));
      placed = wanted.reduce((done, name) => {
        const [one] = placeExtras([name], home.folder, [...present, ...done.map((d) => baseName(d.path))], root.length);
        return [...done, one];
      }, []);
      const documents = [...present, ...placed.map((p) => baseName(p.path))].filter(isDocumentName);
      const sermon = sermonInFolder(baseName(home.folder), documents);
      if (sermon === null || !samePath(sermon, baseName(document))) {
        throw new Error('With another document in this folder it wouldn’t be clear which one is the sermon. Use Move or rename first, so the sermon has its folder’s name.');
      }
    } else {
      const { place, year, series } = managedPlace(parentOf(document) ? parentOf(document).split('/') : []);
      if (place === IN_SERMON_FOLDER || !year) throw new Error('This sermon isn’t in a place of its own yet. Use Move or rename first.');
      const planned = planSermon(
        { title: documentStem(baseName(document)), document: baseName(document), year, series: series ? { folder: series } : null, extras: wanted },
        otherNames(root, row, home), { rootLength: root.length },
      );
      document = planned.document;
      placed = planned.extras;
    }
    await relocate({
      kind: 'add',
      row,
      document,
      moves: document === row.filepath ? [] : [{ from: row.filepath, to: document }],
      copies: placed.map((p, index) => ({ op: 'copy', source: sources[index], to: p.path })),
      seriesFolder: home.series,
      seriesId: row.series_id,
    });
    return { document, added: placed.length };
  }

  /** What to fill the move dialog in with */
  async function form(id) {
    const root = requireRoot();
    const row = sermonRow(id);
    const home = await requireHome(root, row);
    const series = seriesList(root, row);
    return {
      document: row.filepath,
      title: row.shown_title ?? '',
      date: fullDate(row.shown_date),
      seriesId: series.find((s) => s.id === row.series_id)?.id ?? null,
      extras: home.extras.length,
      series: series.map(seriesOption),
    };
  }

  /**
   * Check a move and work out where everything goes. Changes nothing.
   * @param {object} request {id, title, date: ''|null for none, series: null
   *   | {id} | {name}, part: number|null}
   */
  async function plan(request) {
    const root = requireRoot();
    const row = sermonRow(request?.id);
    const home = await requireHome(root, row);
    const title = text(request.title);
    if (!title) throw new Error('A sermon needs a title');
    const date = text(request.date);
    const day = new Date(`${date}T00:00:00Z`);
    if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date || !YEAR_FOLDER.test(date.slice(0, 4)))) {
      throw new Error('That isn’t a date a sermon can be filed under');
    }
    // With no date it stays in the year it is in
    const year = date ? Number(date.slice(0, 4)) : managedPlace(parentOf(row.filepath).split('/')).year ?? row.preached_year;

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
    if (!year && !series?.folder) throw new Error('Enter the date: its year is the folder the sermon goes in');

    const planned = planSermon(
      { title: name, document: baseName(row.filepath), year, series, extras: home.extras },
      otherNames(root, row, home), { rootLength: root.length },
    );
    let { document } = planned;
    let extras = planned.extras.map(({ source, path: to }) => ({ from: `${home.folder}/${source}`, to }));
    if (home.folder && sameName(planned.folder) === sameName(home.folder)) {
      // The folder stays, and with it the extras
      document = `${home.folder}/${baseName(document)}`;
      extras = [];
    }
    if (samePath(document, row.filepath)) document = row.filepath;
    return {
      row,
      home,
      title,
      // One the form couldn't show ("March 2025") isn't taken for cleared
      date: date || (row.shown_date && !fullDate(row.shown_date) ? row.shown_date : ''),
      numbered,
      document,
      extras,
      renamed: planned.renamed,
      seriesFolder: planned.seriesFolder,
      seriesId: wanted?.id ?? null,
    };
  }

  /** What a move would do, for the dialog */
  async function destination(request) {
    const { row, home, document, renamed, numbered } = await plan(request);
    return { from: row.filepath, document, moves: document !== row.filepath, extras: home.extras.length, renamed, numbered };
  }

  /** Move a sermon, and save its title and date. Returns {document} */
  async function move(request) {
    const { row, home, title, date, document, extras, seriesFolder, seriesId } = await plan(request);
    const moved = document !== row.filepath;
    const left = home.folder && parentOf(document) !== home.folder
      ? [home.folder, ...home.folders.map((folder) => `${home.folder}/${folder}`)] : [];
    // The folders above it too, when nothing is left in them
    const above = [];
    for (let folder = parentOf(home.folder ?? row.filepath); folder; folder = parentOf(folder)) {
      if (!`${document}/`.startsWith(`${folder}/`)) above.push(folder);
    }
    await relocate({
      kind: 'refile',
      row,
      document,
      moves: moved ? [{ from: row.filepath, to: document }, ...extras] : [],
      removed: moved ? innermostFirst([...left, ...above]) : [],
      seriesFolder,
      seriesId,
      shown: { title, date },
    });
    return { document };
  }

  // ----- renaming a series

  function seriesRow(id) {
    const row = Number.isInteger(id) ? database.queryOne('SELECT id, name, folder_path FROM series WHERE id = ?', [id]) : null;
    if (!row) throw new Error('That series isn’t in the library any more');
    return row;
  }

  /** Check a new name for a series. Changes nothing */
  function planRename(id, name) {
    const root = requireRoot();
    const series = seriesRow(id);
    const from = series.folder_path;
    const parts = from.split('/');
    if (parts.length !== 3 || !YEAR_FOLDER.test(parts[0]) || sameName(parts[1]) !== sameName(SERIES_FOLDER) || !fs.existsSync(path.join(root, from))) {
      throw new Error(`Its folder isn’t there: ${from}`);
    }
    if (!text(name)) throw new Error('A series needs a name');
    const cleaned = cleanName(name);
    if (!cleaned) throw new Error('The name has nothing in it a folder can be called');
    const parent = parentOf(from);
    const to = `${parent}/${cleaned}`;
    const taken = fs.readdirSync(path.join(root, parent)).find((n) => sameName(n) === sameName(cleaned) && !samePath(n, baseName(from)));
    if (taken !== undefined) throw new Error(`${parts[0]} already has a series called ${taken}`);

    const inFolder = (stored, folder) => sameName(stored.split('/').slice(0, 3).join('/')) === sameName(folder);
    const all = database.queryAll('SELECT id, filepath FROM sermons');
    const sermons = all.filter((s) => inFolder(s.filepath, from))
      .map((s) => ({ id: s.id, filepath: [to, ...s.filepath.split('/').slice(3)].join('/') }));
    // Entries whose folder is gone still have the name
    const old = database.queryAll('SELECT id, folder_path FROM series WHERE id != ?', [id]).filter((s) => sameName(s.folder_path) === sameName(to));
    if (sameName(to) !== sameName(from) && (all.some((s) => inFolder(s.filepath, to))
      || old.some((s) => database.queryOne('SELECT 1 AS present FROM sermons WHERE series_id = ?', [s.id])))) {
      throw new Error(`Sermons whose documents are missing are still listed under ${to}. Delete them first`);
    }
    const longest = Math.max(0, ...sermons.map((s) => s.filepath.length));
    if (root.length + 1 + longest > MAX_PATH && cleaned.length > baseName(from).length) {
      throw new Error('That name is too long: Word on Windows couldn’t open the sermons in it');
    }
    return { from, to, name: cleaned, sermons, old };
  }

  /** What renaming would do: {from, to, name, moves, sermons: how many} */
  function renameDestination(id, name) {
    const { from, to, name: cleaned, sermons } = planRename(id, name);
    return { from, to, name: cleaned, moves: !samePath(from, to), sermons: sermons.length };
  }

  /** Rename a series: its folder, and every path in it. Returns {name} */
  async function renameSeries(id, name) {
    const { from, to, name: cleaned, sermons, old } = planRename(id, name);
    if (samePath(from, to)) return { name: cleaned };
    await library.runOperation({
      kind: 'renameSeries',
      bulk: true,
      steps: [{ op: 'move', from, to }],
      write: (svc) => {
        if (svc.queryOne('SELECT folder_path FROM series WHERE id = ?', [id])?.folder_path !== from) {
          throw new Error('The library changed meanwhile. Try again');
        }
        for (const s of old) svc.run('DELETE FROM series WHERE id = ?', [s.id]);
        // The series' name is searched as part of each sermon
        const ids = new Set([...sermons.map((s) => s.id), ...svc.queryAll('SELECT id FROM sermons WHERE series_id = ?', [id]).map((s) => s.id)]);
        for (const sermon of ids) svc.searchIndexRemove(sermon);
        svc.run('UPDATE series SET name = ?, folder_path = ? WHERE id = ?', [cleaned, to, id]);
        for (const s of sermons) update(svc, s.id, ['filepath'], s);
        for (const sermon of ids) svc.searchIndexAdd(sermon);
      },
    });
    return { name: cleaned };
  }

  return { files, fileOf, add, form, destination, move, renameDestination, renameSeries };
}

module.exports = { createRefile, mayRun };
