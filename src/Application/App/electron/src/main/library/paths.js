'use strict';

/**
 * Where a sermon goes in a managed library (library-layout.js managedPlace()):
 * [year]/[sermon] or [year]/Series/[name]/[sermon], in a folder of its own
 * when it has extra files. Pure: what is already in the library comes in as
 * `list`, and nothing here reads or changes a file.
 *
 * Names are made safe for Windows, macOS and OneDrive whichever this is: the
 * library is synced between them.
 */

const { YEAR_FOLDER, SERIES_FOLDER, sameName } = require('../library-layout');
const { documentExtension, documentStem } = require('../sermon-files');

/** The database's name, in the library folder */
const DATABASE_NAME = 'sermon_index.db';

// Longest file or folder name made from a title. In a series, a sermon with a
// folder of its own has its title in the path twice, and Word on Windows opens
// no path over 259 characters.
const MAX_NAME = 80;
const MIN_NAME = 20;
const MAX_PATH = 259;
// Longest name an extra file keeps (every system allows 255, some of them bytes)
const MAX_EXTRA = 120;

// Windows devices: no file can have one of these as its name before the first dot
const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

class PathError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PathError';
  }
}

/** The first `max` characters, not splitting one, ending at a word when there is one in the last third. */
function shorten(name, max) {
  if (name.length <= max) return name;
  let cut = '';
  for (const { segment } of new Intl.Segmenter().segment(name)) {
    if (cut.length + segment.length > max) break;
    cut += segment;
  }
  const space = cut.lastIndexOf(' ');
  return name[cut.length] !== ' ' && space > (max * 2) / 3 ? cut.slice(0, space) : cut;
}

/**
 * Text as a file or folder name (no extension): "Grace: Part 2" → "Grace -
 * Part 2", "Who Am I?" → "Who Am I". '' when nothing in it can be in a name.
 */
function cleanName(text, max = MAX_NAME) {
  // Dots and spaces at the end are dropped by Windows; at the start a dot hides
  // the file, and "~$" is how Word names its lock files
  const trim = (name) => name.replace(/^(?:[\s.]|~\$)+/, '').replace(/[\s.]+$/, '');
  let name = String(text ?? '').normalize('NFC')
    // Characters with no shape of their own, but not those that join emoji and letters
    .replace(/[\p{Cc}\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu, ' ')
    .replace(/\p{Cs}/gu, '')
    .replace(/\s*:\s+/g, ' - ')
    .replace(/[:/\\|]/g, '-')
    .replace(/"/g, "'")
    .replace(/[<>?*]/g, '')
    .replace(/\s+/g, ' ');
  name = trim(shorten(trim(name), max));
  if (/^[-\s]*$/.test(name)) return '';
  if (DEVICE.test(name.split('.')[0].trim())) name = `_${name}`;
  return name;
}

/** `name` if it isn't in `taken`, else "name (2)", "name (3)"… taken(candidate) says whether it is. */
function freeName(name, taken, max = MAX_NAME) {
  if (!taken(name)) return name;
  for (let n = 2; ; n += 1) {
    const suffix = ` (${n})`;
    const candidate = `${shorten(name, max - suffix.length).trimEnd()}${suffix}`;
    if (!taken(candidate)) return candidate;
  }
}

/** A file's name and its extension (".pdf"; '' for none), cleaned. */
function cleanFileName(name) {
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? cleanName(name.slice(dot + 1), 20).replace(/ /g, '') : '';
  const stem = cleanName(extension ? name.slice(0, dot) : name, MAX_EXTRA) || 'File';
  return { stem, extension: extension ? `.${extension}` : '' };
}

/** The name a folder's entry has on disk when it is there in another case or accent form, else the name itself. */
const nameOnDisk = (names, name) => names.find((n) => n === name) ?? names.find((n) => sameName(n) === sameName(name)) ?? name;

/** Whether a sermon called `stem` would clash with an entry: its document or its folder, now or once it has extras. */
function clashes(entry, stem) {
  return sameName(entry) === sameName(stem) || sameName(documentStem(entry)) === sameName(stem);
}

/**
 * Destinations for extra files in a sermon's folder: their names kept,
 * cleaned, and different from each other and from what is there.
 * @param {string[]} extras relative to where they are now ("/")
 * @param {string} folder the sermon's
 * @param {string[]} taken the names in it
 * @param {number} rootLength
 * @returns {Array<{source: string, path: string}>}
 */
function placeExtras(extras, folder, taken, rootLength) {
  const used = new Map([['', [...taken]]]); // destination folder (in the sermon's) -> names used
  const folders = new Map([['', '']]); // folder in the source -> its destination
  const claim = (inFolder, stem, extension) => {
    const names = used.get(inFolder);
    const room = MAX_PATH - rootLength - folder.length - (inFolder ? inFolder.length + 1 : 0) - 2 - extension.length;
    const max = Math.max(MIN_NAME, Math.min(MAX_EXTRA, room));
    const free = freeName(cleanName(stem, max) || 'File', (s) => names.some((n) => sameName(n) === sameName(s + extension)), max);
    names.push(free + extension);
    return free + extension;
  };
  const join = (...parts) => parts.filter(Boolean).join('/');
  const placeFolder = (source) => {
    if (folders.has(source)) return folders.get(source);
    const slash = source.lastIndexOf('/');
    const parent = placeFolder(slash < 0 ? '' : source.slice(0, slash));
    const placed = join(parent, claim(parent, cleanName(source.slice(slash + 1), MAX_EXTRA) || 'Folder', ''));
    folders.set(source, placed);
    used.set(placed, []);
    return placed;
  };
  return extras.map((source) => {
    const slash = source.lastIndexOf('/');
    const inFolder = placeFolder(slash < 0 ? '' : source.slice(0, slash));
    const { stem, extension } = cleanFileName(source.slice(slash + 1));
    return { source, path: join(folder, inFolder, claim(inFolder, stem, extension)) };
  });
}

/**
 * Plan where a sermon goes. Never a path that is taken, in any case or accent
 * form: a second "Grace" becomes "Grace (2)".
 * @param {object} sermon
 * @param {string} sermon.title
 * @param {string} sermon.document its document's present name (for the type)
 * @param {number} [sermon.year] not needed for a series that is there already
 * @param {{folder: string}|{name: string}|null} [sermon.series] one that is
 *   there already (its folder's path in the library), or a new one, which
 *   goes in `year`
 * @param {string[]} [sermon.extras] extra files, relative to where they are now ("/")
 * @param {(folder: string) => string[]} list the names in a library folder; [] if there is none
 * @param {{rootLength?: number}} [options] the library folder's own length, to
 *   keep the document's full path short enough for Word on Windows
 * @returns {{folder: string, document: string, extras: Array<{source: string, path: string}>,
 *   seriesFolder: string|null, renamed: boolean}} paths relative to the
 *   library. folder: what the document is in; renamed: the title's own name was taken
 */
function planSermon({ title, document, year, series = null, extras = [] }, list, { rootLength = 0 } = {}) {
  const extension = documentExtension(document);
  if (!extension) throw new PathError(`Not a sermon document: ${document}`);

  let parent;
  let seriesFolder = null;
  if (series && series.folder) {
    const parts = series.folder.split('/');
    if (parts.length !== 3 || !YEAR_FOLDER.test(parts[0]) || sameName(parts[1]) !== sameName(SERIES_FOLDER) || !parts[2]) {
      throw new PathError(`Not a series folder: ${series.folder}`);
    }
    seriesFolder = series.folder;
    parent = seriesFolder;
  } else {
    if (!YEAR_FOLDER.test(String(year))) throw new PathError('A sermon needs a year to be filed under');
    parent = String(year);
    if (series) {
      const name = cleanName(series.name);
      if (!name) throw new PathError('The series name has nothing in it a folder can be called');
      const seriesParent = `${parent}/${nameOnDisk(list(parent), SERIES_FOLDER)}`;
      const existing = list(seriesParent).find((n) => sameName(n) === sameName(name));
      if (existing !== undefined) throw new PathError(`${year} already has a series called ${existing}`);
      seriesFolder = `${seriesParent}/${name}`;
      parent = seriesFolder;
    }
  }

  const own = extras.length > 0;
  // What is left for the title, which is in the path twice when the sermon has a folder
  const room = MAX_PATH - rootLength - parent.length - extension.length - 2 - (own ? 1 : 0);
  const max = Math.max(MIN_NAME, Math.min(MAX_NAME, Math.floor(room / (own ? 2 : 1))));
  const wanted = cleanName(title, max);
  if (!wanted) throw new PathError('The title has nothing in it a file can be called');
  const names = list(parent);
  // Series is the year folder's own, so no sermon may need a folder of that name
  const reserved = (stem) => !seriesFolder && sameName(stem) === sameName(SERIES_FOLDER);
  const stem = freeName(wanted, (s) => reserved(s) || names.some((n) => clashes(n, s)), max);

  const folder = own ? `${parent}/${stem}` : parent;
  return {
    folder,
    document: `${folder}/${stem}${extension}`,
    extras: placeExtras(extras, folder, [stem + extension], rootLength),
    seriesFolder,
    renamed: stem !== wanted,
  };
}

module.exports = { DATABASE_NAME, planSermon, placeExtras, cleanName, freeName, clashes, PathError, MAX_NAME, MIN_NAME, MAX_PATH };
