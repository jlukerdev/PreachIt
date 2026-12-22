'use strict';

/**
 * The library folder as a whole: what a folder someone chose is, making a new
 * library in an empty one, and its Inbox. A folder that only looks empty or
 * incomplete may still be syncing (OneDrive), so a library is only ever made
 * where there is no sign of one.
 */

const fsp = require('node:fs/promises');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const DatabaseService = require('../../utils/databaseService');
const { INBOX_FOLDER, MODES, sameName } = require('../library-layout');
const { APP_FOLDER, SYSTEM_FILES } = require('./file-ops');
const { DATABASE_NAME } = require('./paths');

const isInbox = (name) => sameName(name) === sameName(INBOX_FOLDER);

// What the system puts in a folder without being asked. Any other hidden
// name counts as something: it can be a file still being downloaded
const isSystemFile = (name) => SYSTEM_FILES.has(name.toLowerCase()) || name.startsWith('._')
  || ['Icon\r', '.localized', '.fseventsd', '.Spotlight-V100', '.Trashes', '.TemporaryItems'].includes(name);

/** The file a name stands for: iCloud lists one it hasn't downloaded as ".<name>.icloud" */
const standsFor = (name) => /^\.(.+)\.icloud$/i.exec(name)?.[1] ?? name;

/**
 * DatabaseService.inspect(), also for a database whose last write was cut
 * off: undoing that needs writing, so it is done on a copy.
 */
async function inspectDatabase(file) {
  const info = DatabaseService.inspect(file);
  if (info.valid || !fs.existsSync(`${file}-journal`)) return info;
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'preachit-inspect-'));
  try {
    const copy = path.join(work, DATABASE_NAME);
    await fsp.copyFile(file, copy);
    await fsp.copyFile(`${file}-journal`, `${copy}-journal`);
    const db = new Database(copy);
    try {
      db.prepare('SELECT COUNT(*) FROM sqlite_master').get();
    } finally {
      db.close();
    }
    return DatabaseService.inspect(copy);
  } catch {
    return info;
  } finally {
    await fsp.rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

async function realPath(folder) {
  try {
    return await fsp.realpath(folder);
  } catch {
    return path.resolve(folder);
  }
}

const isInside = (folder, parent) => {
  const relative = path.relative(parent, folder);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

/**
 * The library a folder is somewhere inside, or null. current: the open one's
 * folder. An old library's database says nothing about the folders around it:
 * it could be kept anywhere, such as Documents.
 */
async function libraryAround(folder, current) {
  const real = await realPath(folder);
  if (current) {
    const open = await realPath(current);
    if (isInside(real, open)) return open;
  }
  for (let parent = path.dirname(real); parent !== path.dirname(parent); parent = path.dirname(parent)) {
    if (fs.existsSync(path.join(parent, APP_FOLDER))) return parent;
    const database = path.join(parent, DATABASE_NAME);
    if (fs.existsSync(database) && (await inspectDatabase(database)).layoutMode === 'managed') return parent;
  }
  return null;
}

/**
 * What a folder is, to someone choosing it as their library. kind:
 * - 'library': a managed library (sermons: how many), which can be opened,
 * - 'empty': nothing in it, so a library can be made there,
 * - 'old-library': has a library database, but not in the managed structure,
 * - 'unusable': has a database this app can't open (error says why),
 * - 'incomplete': parts of a managed library, or the open library's own
 *   folder, but no database: it may be on its way,
 * - 'inside': in another library's folder (parent),
 * - 'other': has something else in it,
 * - 'missing': not there, or not a folder; 'unreadable' (error).
 * @param {string} folder absolute
 * @param {{current?: string|null}} [options] current: the open library's folder
 */
async function inspectLibraryFolder(folder, { current = null } = {}) {
  let entries;
  try {
    entries = await fsp.readdir(folder);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return { kind: 'missing', folder };
    return { kind: 'unreadable', folder, error: error.message };
  }

  if (entries.some((name) => sameName(name) === DATABASE_NAME)) {
    const info = await inspectDatabase(path.join(folder, DATABASE_NAME));
    if (!info.valid) return { kind: 'unusable', folder, error: info.error };
    if (info.newerThanApp || (info.layoutMode !== null && !MODES.includes(info.layoutMode))) {
      return { kind: 'unusable', folder, error: 'It was made by a newer version of Preach It. Update the app to open it.' };
    }
    return { kind: info.layoutMode === 'managed' ? 'library' : 'old-library', folder, sermons: info.sermons };
  }

  const parent = await libraryAround(folder, current);
  if (parent) return { kind: 'inside', folder, parent };
  const names = entries.map(standsFor);
  if (names.some((name) => name === APP_FOLDER || isInbox(name) || sameName(name) === DATABASE_NAME)) return { kind: 'incomplete', folder };
  if (!names.every(isSystemFile)) return { kind: 'other', folder };
  if (current && (await realPath(folder)) === (await realPath(current))) return { kind: 'incomplete', folder };
  return { kind: 'empty', folder };
}

/**
 * Make the library's Inbox if it has none. Whether it did. Throws when
 * something else has the name.
 */
async function ensureInbox(root) {
  const entries = await fsp.readdir(root);
  const existing = entries.find(isInbox);
  if (existing === undefined) {
    await fsp.mkdir(path.join(root, INBOX_FOLDER));
    return true;
  }
  if (!(await fsp.stat(path.join(root, existing))).isDirectory()) {
    throw new Error(`“${existing}” in your library is a file, so there is no Inbox folder. Rename or move the file, and Preach It makes the folder.`);
  }
  return false;
}

/**
 * Make a new managed library in an empty folder. The database is made
 * elsewhere and copied in whole, as the last thing that can fail: a folder
 * has a library or is still empty. Never replaces a database, even one that
 * syncs into the folder meanwhile.
 * @param {string} folder absolute
 * @param {object} options
 * @param {(file: string) => Promise<void>} options.makeDatabase makes an empty managed library's database at a path
 * @param {string|null} [options.current] as inspectLibraryFolder()
 */
async function createLibraryIn(folder, { makeDatabase, current = null }) {
  const refuseUnlessEmpty = async () => {
    const { kind } = await inspectLibraryFolder(folder, { current });
    if (kind !== 'empty') throw new Error('A new library needs an empty folder, and this one isn’t empty any more. Choose it again to see what is in it.');
  };
  await refuseUnlessEmpty();
  const work = await fsp.mkdtemp(path.join(os.tmpdir(), 'preachit-new-library-'));
  try {
    const made = path.join(work, DATABASE_NAME);
    await makeDatabase(made);
    const info = DatabaseService.inspect(made);
    if (!info.valid || info.layoutMode !== 'managed') throw new Error(`The library database couldn’t be made${info.error ? `: ${info.error}` : ''}`);
    await refuseUnlessEmpty();
    await fsp.copyFile(made, path.join(folder, DATABASE_NAME), fs.constants.COPYFILE_EXCL);
  } finally {
    await fsp.rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
  // Without it the library is still whole: opening it tries again
  await ensureInbox(folder).catch((error) => console.error('[library] Could not make the Inbox:', error.message));
}

module.exports = { inspectLibraryFolder, createLibraryIn, ensureInbox, isInside, realPath };
