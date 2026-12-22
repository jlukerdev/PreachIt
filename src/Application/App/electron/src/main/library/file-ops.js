'use strict';

/**
 * Changing files in a managed library: make folders, move and copy, inside
 * the library folder only. Nothing here overwrites a file: a destination is
 * looked at right before each rename (which would replace what is there; a
 * hard link wouldn't, but a sync client takes one for a new file). Used through
 * journal.js, which records what is about to be done so it can be undone.
 *
 * Paths are relative to the library, with "/", as in the database.
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createReadStream } = require('node:fs');
const { sameName } = require('../library-layout');

/** The app's own folder in a library: the journal, backups, copies being made. */
const APP_FOLDER = '.preachit';
const DATABASE = /^sermon_index\.db/i;
// Left by the system in any folder it has shown: a folder with only these is empty
const SYSTEM_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
const BUSY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY']);
const RETRY_DELAYS = [100, 300, 600];

/** A refusal or failure with a message for the user. code: 'busy' | 'exists' | 'missing' | 'outside' | 'damaged' | 'conflict' */
class FileError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FileError';
    this.code = code;
  }
}

const baseName = (relative) => relative.slice(relative.lastIndexOf('/') + 1);
const parentOf = (relative) => relative.slice(0, Math.max(0, relative.lastIndexOf('/')));
const inParent = (parent, name) => (parent ? `${parent}/${name}` : name);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
  });
}

/** A modification time as the indexer has it: whole seconds and microseconds, rounded as Python does from a float */
function indexedTime(mtimeNs) {
  const time = Number(mtimeNs / 1000000000n) + 1e-9 * Number(mtimeNs % 1000000000n);
  const seconds = Math.floor(time);
  return { seconds, micros: Math.round((time - seconds) * 1e6) };
}

/**
 * Give an open copy the modification time of its original, so that the
 * indexer reads the same one and doesn't take it for changed. Windows has
 * kept it in copying, and must be left at that: times are set there in steps
 * of more than a microsecond. Elsewhere a time is set as a float, which the
 * quarter keeps from falling below its microsecond.
 */
async function copyTime(handle, source) {
  const { atime } = await fsp.stat(source);
  const wanted = indexedTime((await fsp.stat(source, { bigint: true })).mtimeNs);
  const now = indexedTime((await handle.stat({ bigint: true })).mtimeNs);
  if (now.seconds === wanted.seconds && now.micros === wanted.micros) return;
  await handle.utimes(atime, wanted.seconds + (wanted.micros + 0.25) / 1e6);
}

/** stat(), or null when there is nothing there */
async function statOrNull(file) {
  try {
    return await fsp.lstat(file, { bigint: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

/**
 * Do something Windows refuses while another program has the file: tried again
 * for a second (a virus scanner or OneDrive lets go soon), then a FileError.
 */
async function whenFree(name, action) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      if (!BUSY_CODES.has(error.code)) throw error;
      if (process.platform !== 'win32') {
        if (error.code === 'EBUSY') throw new FileError('busy', `“${name}” is in use by another program. Close it and try again.`);
        throw new FileError('busy', `Preach It isn’t allowed to change “${name}” (${error.code}). Check the folder’s permissions.`);
      }
      if (attempt >= RETRY_DELAYS.length) {
        throw new FileError('busy', `“${name}” is open in another program, or Preach It isn’t allowed to change it. Close it and try again.`);
      }
      await wait(RETRY_DELAYS[attempt]);
    }
  }
}

/**
 * Whether one of a folder's names is the lock file Office (or LibreOffice)
 * keeps beside a document it has open. Word replaces the first characters of
 * a longer name: "~$" + "Grace.docx", but "~$" + "Holy Temple.docx" for
 * "A Holy Temple.docx".
 */
function isOpenInOffice(name, names) {
  const locks = [`~$${name}`, `~$${name.slice(1)}`, `~$${name.slice(2)}`, `.~lock.${name}#`].map(sameName);
  return names.some((n) => locks.includes(sameName(n)));
}

/** @param {string} root the library folder (absolute) */
function createFileOps(root) {
  /** The absolute path of one in the library. Refuses one that leaves it, by its parts or through a link. */
  async function locate(relative) {
    const parts = typeof relative === 'string' ? relative.split('/') : [];
    const bad = (part) => !part || part === '.' || part === '..' || /[\\\0]/.test(part) || (process.platform === 'win32' && part.includes(':'));
    if (!parts.length || parts.some(bad)) throw new FileError('outside', `Not a path in the library: ${relative}`);
    let absolute = root;
    for (const part of parts) {
      absolute = path.join(absolute, part);
      const stat = await statOrNull(absolute);
      if (!stat) break;
      if (stat.isSymbolicLink()) {
        throw new FileError('outside', `“${part}” is a link to somewhere else, so Preach It won’t change files through it.`);
      }
    }
    return path.join(root, ...parts);
  }

  /** locate(), for a file the app may be asked to change: not its own ones */
  async function locateUserFile(relative) {
    const absolute = await locate(relative);
    const [first, ...rest] = relative.split('/');
    if (sameName(first) === APP_FOLDER || (!rest.length && DATABASE.test(first))) {
      throw new FileError('outside', `“${first}” belongs to Preach It and can’t be moved.`);
    }
    return absolute;
  }

  async function list(relative) {
    try {
      return await fsp.readdir(relative ? await locate(relative) : root);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
      throw error;
    }
  }

  /** Whether exactly this name is there: on macOS and Windows a stat also finds another case's. */
  async function isThere(relative) {
    const name = baseName(relative).normalize('NFC');
    return (await list(parentOf(relative))).some((n) => n.normalize('NFC') === name);
  }

  // Which file it is, kept by a rename. Not the device: its number can change with a restart
  const identity = (stat) => String(stat.ino);

  /** Refuse a destination that is taken, in any case or accent form. moving: the path being renamed, which doesn't count. */
  async function refuseTaken(relative, moving = null) {
    const parent = parentOf(relative);
    const name = sameName(baseName(relative));
    const own = moving !== null && sameName(parentOf(moving)) === sameName(parent) ? baseName(moving).normalize('NFC') : null;
    const taken = (await list(parent)).find((n) => sameName(n) === name && n.normalize('NFC') !== own);
    if (taken !== undefined) throw new FileError('exists', `“${inParent(parent, taken)}” already exists. Nothing is ever overwritten.`);
  }

  /** Refuse a document that is open in Word, or a folder with one in it. relative: null for a file outside the library */
  async function refuseOpen(relative, absolute, stat) {
    if (!stat.isDirectory()) {
      const name = path.basename(absolute);
      let names = [];
      try {
        names = await fsp.readdir(path.dirname(absolute));
      } catch (error) {
        // The user can give the app one file in a folder it may not list (macOS)
        if (relative !== null) throw error;
      }
      if (isOpenInOffice(name, names)) {
        throw new FileError('busy', `“${name}” is open in another program such as Word. Close it and try again.`);
      }
      return;
    }
    const names = await fsp.readdir(absolute, { withFileTypes: true });
    const open = names.find((e) => !e.isDirectory() && isOpenInOffice(e.name, names.map((n) => n.name)));
    if (open) throw new FileError('busy', `“${open.name}” is open in another program such as Word. Close it and try again.`);
    for (const entry of names) {
      if (!entry.isDirectory()) continue;
      const child = path.join(absolute, entry.name);
      await refuseOpen(inParent(relative, entry.name), child, await fsp.lstat(child));
    }
  }

  /** What is at a path that has to be there */
  async function required(relative) {
    const absolute = await locateUserFile(relative);
    const stat = await statOrNull(absolute);
    if (!stat) throw new FileError('missing', `“${relative}” isn’t there any more.`);
    return { absolute, stat };
  }

  /**
   * Check steps before any is done, and fill in what undoing them needs:
   * - {op: 'folder', path}: make it, and the folders above it,
   * - {op: 'move', from, to}: a file or a folder,
   * - {op: 'copy', from, to}: a file; or {source, to}, an absolute path
   *   anywhere, for a file the user chose,
   * - {op: 'removeFolder', path}: when empty; left there when it isn't.
   * Folders for the destinations are added. Each step is checked against the
   * library as it is now, so none may depend on another.
   */
  async function prepare(steps) {
    const folders = [];
    const addFolders = async (relative) => {
      const parts = relative ? relative.split('/') : [];
      for (let n = 1; n <= parts.length; n += 1) {
        const folder = parts.slice(0, n).join('/');
        if (folders.includes(folder)) continue;
        const stat = await statOrNull(await locateUserFile(folder));
        if (stat && !stat.isDirectory()) throw new FileError('exists', `“${folder}” is a file, not a folder.`);
        if (stat) continue;
        await refuseTaken(folder);
        folders.push(folder);
      }
    };
    const destinations = new Set();
    const prepared = [];
    for (const step of steps) {
      if (step.op === 'folder') {
        await addFolders(step.path);
      } else if (step.op === 'removeFolder') {
        const { stat } = await required(step.path);
        if (!stat.isDirectory()) throw new FileError('missing', `“${step.path}” isn’t a folder.`);
        prepared.push({ op: 'removeFolder', path: step.path });
      } else if (step.op === 'move' || step.op === 'copy') {
        await locateUserFile(step.to);
        if (destinations.has(sameName(step.to))) throw new FileError('exists', `Two files would both be “${step.to}”.`);
        destinations.add(sameName(step.to));
        if (step.op === 'move') {
          const { absolute, stat } = await required(step.from);
          if (step.to === step.from) throw new FileError('exists', `“${step.from}” is already there.`);
          if (`${step.to}/`.startsWith(`${step.from}/`)) throw new FileError('outside', 'A folder can’t be moved into itself.');
          await refuseTaken(step.to, step.from);
          await refuseOpen(step.from, absolute, stat);
          prepared.push({ op: 'move', from: step.from, to: step.to, id: identity(stat) });
        } else {
          const absolute = step.source ?? (await required(step.from)).absolute;
          if (!path.isAbsolute(absolute)) throw new FileError('outside', `Not a full path: ${absolute}`);
          let stat;
          try {
            stat = await fsp.stat(absolute);
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            throw new FileError('missing', `“${path.basename(absolute)}” isn’t there any more.`);
          }
          if (!stat.isFile()) throw new FileError('missing', `“${path.basename(absolute)}” isn’t a file.`);
          await refuseTaken(step.to);
          await refuseOpen(step.from ?? null, absolute, stat);
          const sha256 = await whenFree(path.basename(absolute), () => hashFile(absolute));
          prepared.push({ op: 'copy', source: absolute, to: step.to, size: stat.size, sha256 });
        }
        await addFolders(parentOf(step.to));
      } else {
        throw new Error(`Unknown file operation: ${step.op}`);
      }
    }
    return [...folders.map((folder) => ({ op: 'folder', path: folder })), ...prepared];
  }

  /** The app's own folder in the library, made if needed. Not the library's: a missing one may not have synced yet. */
  async function appFolder(name) {
    if (!(await statOrNull(root))) throw new FileError('missing', `The library folder isn’t there: ${root}`);
    const folder = await locate(`${APP_FOLDER}/${name}`);
    await fsp.mkdir(folder, { recursive: true });
    return folder;
  }

  /** The file is copied aside and checked, then put in place whole: a partial copy never has the file's name. */
  async function copy(step, temporaryName) {
    const temporary = path.join(await appFolder('tmp'), temporaryName);
    const name = baseName(step.to);
    try {
      await whenFree(path.basename(step.source), () => fsp.copyFile(step.source, temporary));
      const source = await fsp.stat(step.source);
      await fsp.chmod(temporary, source.mode | 0o600); // a read-only original is still the user's to edit here
      const handle = await fsp.open(temporary, 'r+');
      try {
        await copyTime(handle, step.source);
        await handle.sync();
      } finally {
        await handle.close();
      }
      if ((await fsp.stat(temporary)).size !== step.size || (await hashFile(temporary)) !== step.sha256) {
        throw new FileError('damaged', `The copy of “${name}” doesn’t match the original, so it wasn’t kept. Try again.`);
      }
      const target = await locateUserFile(step.to);
      await whenFree(name, async () => {
        await refuseTaken(step.to);
        await fsp.rename(temporary, target);
      });
    } finally {
      await fsp.rm(temporary, { force: true });
    }
  }

  /** Remove a folder with nothing of the user's in it. One that can't be removed is only an empty folder left behind. */
  async function removeEmptyFolder(relative) {
    const folder = await locateUserFile(relative);
    const names = await list(relative);
    if (names.some((n) => !SYSTEM_FILES.has(n.toLowerCase()))) return;
    try {
      for (const name of names) await fsp.rm(path.join(folder, name), { force: true });
      await whenFree(relative, () => fsp.rmdir(folder));
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(`[library] Left the folder ${relative}: ${error.message}`);
    }
  }

  /** Do one prepared step. temporaryName: for a copy being made (in the app's own folder). */
  async function apply(step, temporaryName) {
    if (step.op === 'folder') {
      await fsp.mkdir(await locateUserFile(step.path), { recursive: true });
    } else if (step.op === 'removeFolder') {
      await removeEmptyFolder(step.path);
    } else if (step.op === 'copy') {
      await copy(step, temporaryName);
    } else {
      const { absolute } = await required(step.from);
      const target = await locateUserFile(step.to);
      await whenFree(baseName(step.from), async () => {
        await refuseTaken(step.to, step.from);
        await fsp.rename(absolute, target);
      });
    }
  }

  /**
   * Undo one prepared step, whether or not it was done: what is on disk says.
   * Throws a FileError; code 'conflict' when trying again can't help.
   */
  async function reverse(step) {
    if (step.op === 'folder') {
      await removeEmptyFolder(step.path);
    } else if (step.op === 'removeFolder') {
      await fsp.mkdir(await locateUserFile(step.path), { recursive: true });
    } else if (step.op === 'copy') {
      if (!(await isThere(step.to))) return;
      const file = await locateUserFile(step.to);
      const stat = await fsp.stat(file);
      if (stat.size !== step.size || (await hashFile(file)) !== step.sha256) {
        throw new FileError('conflict', `“${step.to}” was changed after it was copied there, so it was left.`);
      }
      await whenFree(baseName(step.to), () => fsp.rm(file));
    } else {
      const [before, after] = [await isThere(step.from), await isThere(step.to)];
      if (!after) {
        if (before) return;
        throw new FileError('conflict', `“${step.from}” was being moved to “${step.to}” and is in neither place.`);
      }
      const moved = await locateUserFile(step.to);
      if (before) {
        // Not moved yet, and another file has come to the destination; or moved, and one has come to where it was
        const there = identity(await fsp.lstat(await locateUserFile(step.from), { bigint: true }));
        if (there === step.id && identity(await fsp.lstat(moved, { bigint: true })) !== step.id) return;
        throw new FileError('conflict', `“${step.to}” couldn’t be put back: there is another “${step.from}” now.`);
      }
      const original = await locateUserFile(step.from);
      await fsp.mkdir(path.dirname(original), { recursive: true });
      await whenFree(baseName(step.to), async () => {
        try {
          await refuseTaken(step.from, step.to);
        } catch (error) {
          if (error.code !== 'exists') throw error;
          throw new FileError('conflict', `“${step.to}” couldn’t be put back as “${step.from}”: ${error.message}`);
        }
        await fsp.rename(moved, original);
      });
    }
  }

  return { root, list, prepare, apply, reverse, appFolder };
}

module.exports = { createFileOps, FileError, APP_FOLDER, SYSTEM_FILES, isOpenInOffice, whenFree, hashFile };
