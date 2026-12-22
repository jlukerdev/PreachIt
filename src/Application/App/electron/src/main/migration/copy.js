'use strict';

/**
 * Copying an old library's files into the new folder. Each copy is checked
 * against its original and put in place whole (library/file-ops.js), so a
 * file that is there is finished: going on after a stop skips it. The old
 * library is only read.
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const { createFileOps, hashFile, whenFree, APP_FOLDER, FileError } = require('../library/file-ops');
const { INBOX_FOLDER } = require('../library-layout');

/** In the new folder while it is being filled: whose it is. Other computers see a library that hasn't arrived */
const MARK = 'migration.json';
const markOf = (target) => path.join(target, APP_FOLDER, MARK);

/** The id of the migration a folder is being filled by, or null when it isn't. Throws when that can't be read now */
async function startedBy(target) {
  try {
    return JSON.parse(await fsp.readFile(markOf(target), 'utf8')).id ?? null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`The new library’s folder can’t be read now: ${error.message}`);
  }
}

async function start(target, id) {
  await fsp.mkdir(path.join(target, APP_FOLDER), { recursive: true });
  await fsp.writeFile(markOf(target), JSON.stringify({ id }));
}

const stepFor = async (source, { from, to }) => {
  const file = path.join(source, from);
  const name = path.basename(file);
  try {
    const { size } = await fsp.stat(file);
    return { op: 'copy', source: file, to, size, sha256: await whenFree(name, () => hashFile(file)) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new FileError('missing', `“${from}” isn’t in the old library any more. Go back and look at the plan again.`);
  }
};

const parentOf = (relative) => relative.slice(0, Math.max(0, relative.lastIndexOf('/')));

/**
 * @param {object} job
 * @param {string} job.source the old library's folder
 * @param {string} job.target
 * @param {Array<{from: string, to: string, size: number}>} job.copies
 * @param {string} job.log a file outside target that notes each copy before it is made, for removeCopies()
 * @param {AbortSignal} job.signal
 * @param {(done: number, file: string|null) => void} job.progress
 */
async function copyFiles({ source, target, copies, log, signal, progress }) {
  const files = createFileOps(target);
  for (const [index, copy] of copies.entries()) {
    signal.throwIfAborted();
    progress(index, copy.from);
    const step = await stepFor(source, copy);
    if (step.size !== copy.size) throw new FileError('conflict', `“${copy.from}” changed since you looked at the plan. Go back and look at it again.`);
    const there = await fsp.stat(path.join(target, copy.to)).catch(() => null);
    if (there?.isFile() && there.size === step.size && (await hashFile(path.join(target, copy.to))) === step.sha256) continue;
    if (parentOf(copy.to)) await files.apply({ op: 'folder', path: parentOf(copy.to) });
    await fsp.appendFile(log, `${JSON.stringify({ to: step.to, size: step.size, sha256: step.sha256 })}\n`);
    await files.apply(step, `copy-${index}`);
  }
  signal.throwIfAborted();
  await fsp.mkdir(path.join(target, INBOX_FOLDER), { recursive: true });
  progress(copies.length, null);
}

/** What copyFiles() noted: new path → each {size, sha256} it was to have */
async function copiesNoted(log) {
  const noted = new Map();
  const text = await fsp.readFile(log, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  for (const line of text.split('\n')) {
    try {
      const { to, size, sha256 } = JSON.parse(line);
      noted.set(to, [...(noted.get(to) ?? []), { size, sha256 }]);
    } catch {
      // a line cut short: that copy was never made
    }
  }
  return noted;
}

/**
 * Take back what was copied: only files that are still as they were copied
 * (the originals aren't needed), and then folders with nothing in them. What
 * it had to leave, as messages.
 */
async function removeCopies({ target, copies, log }) {
  const noted = await copiesNoted(log);
  const files = createFileOps(target);
  const problems = [];
  const folders = new Set([INBOX_FOLDER]);
  for (const copy of copies) {
    for (let folder = parentOf(copy.to); folder; folder = parentOf(folder)) folders.add(folder);
    try {
      const file = path.join(target, copy.to);
      if (!noted.has(copy.to) || !(await fsp.stat(file).catch(() => null))) continue;
      const sha256 = await whenFree(path.basename(file), () => hashFile(file));
      const as = noted.get(copy.to);
      await files.reverse({ op: 'copy', to: copy.to, ...(as.find((c) => c.sha256 === sha256) ?? as[0]) });
    } catch (error) {
      problems.push(error.message);
    }
  }
  for (const folder of [...folders].sort((a, b) => b.split('/').length - a.split('/').length)) {
    await files.apply({ op: 'removeFolder', path: folder }).catch((error) => problems.push(error.message));
  }
  // Also with files left: nothing is being copied here any more
  await fsp.rm(markOf(target), { force: true });
  for (const folder of ['tmp', '']) await fsp.rmdir(path.join(target, APP_FOLDER, folder)).catch(() => {});
  return problems;
}

/** The new folder is a library from here on: nothing marks it as unfinished */
const finish = (target) => fsp.rm(markOf(target), { force: true });

module.exports = { startedBy, start, copyFiles, removeCopies, finish };
