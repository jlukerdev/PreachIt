'use strict';

/**
 * What changed in the sermon folder since it was last indexed, found the way
 * the indexer looks (sermon_indexer.py _collect_documents / _sermon_exists):
 * the .docx files directly in the sermon folder and in every folder marked
 * with a file ending in .library (not "~$" lock files). A document is
 * - new: its path isn't a sermon's (a renamed or moved one counts here too;
 *   the next run adopts it),
 * - changed: not archived, and both its modification time and its contents
 *   (MD5, as the indexer hashes) differ from what was indexed; contents are
 *   only read when the time differs, so a scan reads almost nothing,
 * - not analysed yet (only with Claude on): indexed while Claude was off, so
 *   the next run analyses it (no hash stored). One indexed with Claude off
 *   after it changed keeps its old hash and can't be told apart without
 *   reading every document, so it isn't counted,
 * - missing: a sermon whose document is gone.
 * A document with no text is never indexed, so it stays "new".
 * Read-only: nothing here writes to the folder or the database.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const LIST_LIMIT = 50;
const DATABASE_NAME = 'sermon_index.db';

// As Python's glob("*.docx"): case-insensitive on Windows only
const DOCX = process.platform === 'win32' ? /\.docx$/i : /\.docx$/;
const isDocument = (name) => DOCX.test(name) && !name.startsWith('~$');
const toPosix = (relative) => relative.split(path.sep).join('/');

async function readDir(dir) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * Every folder under root (root included) with what the indexer needs to
 * know: whether it is marked as a series and its .docx files.
 * @returns {Promise<Array<{dir: string, marked: boolean, documents: string[]}>>}
 */
async function walk(root) {
  const out = [];
  const pending = [root];
  while (pending.length) {
    const dir = pending.shift();
    const entries = await readDir(dir);
    const names = entries.filter((e) => e.isFile()).map((e) => e.name);
    out.push({
      dir,
      marked: dir !== root && names.some((name) => name.endsWith('.library')),
      documents: names.filter(isDocument).sort((a, b) => a.localeCompare(b)),
    });
    for (const e of entries) {
      if (e.isDirectory()) pending.push(path.join(dir, e.name));
    }
  }
  return out;
}

/**
 * The documents an indexing run would read, as stored paths (relative to
 * root, forward slashes) → absolute paths.
 * @returns {Promise<Map<string, string>>}
 */
async function indexedDocuments(root) {
  const documents = new Map();
  for (const folder of await walk(root)) {
    if (folder.dir !== root && !folder.marked) continue;
    for (const name of folder.documents) {
      const absolute = path.join(folder.dir, name);
      documents.set(toPosix(path.relative(root, absolute)), absolute);
    }
  }
  return documents;
}

/** Microseconds since the epoch of the indexer's last_modified (local time, isoformat). */
function storedMicros(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/.exec(String(value ?? ''));
  if (!m) return null;
  const seconds = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() / 1000;
  return seconds * 1e6 + Number((m[7] || '').padEnd(6, '0'));
}

function md5(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Compare the folder with the sermons indexed from it.
 * @param {string} root the sermon folder
 * @param {Array<{filepath: string, file_hash: string|null, last_modified: string|null, archived: number|boolean}>} sermons
 * @param {(stored: string) => string|null} resolve stored path → absolute (DatabaseService.resolveDocumentPath)
 * @param {{claude?: boolean}} [options] claude: the next run analyses with Claude
 */
async function compareWithIndex(root, sermons, resolve, { claude = false } = {}) {
  const documents = await indexedDocuments(root);
  const byPath = new Map(sermons.map((s) => [s.filepath, s]));
  const newFiles = [];
  const changedFiles = [];
  const unanalyzedFiles = [];
  for (const [stored, absolute] of documents) {
    const sermon = byPath.get(stored);
    if (!sermon) {
      newFiles.push(stored);
      continue;
    }
    if (sermon.archived) continue;
    if (claude && !sermon.file_hash) {
      unanalyzedFiles.push(stored);
      continue;
    }
    let stat;
    try {
      stat = await fsp.stat(absolute, { bigint: true });
    } catch {
      continue;
    }
    const recorded = storedMicros(sermon.last_modified);
    const actual = Number(stat.mtimeNs / 1000n);
    if (recorded !== null && Math.abs(actual - recorded) <= 2) continue;
    try {
      if ((await md5(absolute)) !== sermon.file_hash) changedFiles.push(stored);
    } catch {
      // unreadable now (e.g. still syncing): the next scan sees it
    }
  }
  const missingFiles = [];
  for (const s of sermons) {
    if (documents.has(s.filepath)) continue;
    const absolute = resolve(s.filepath);
    if (!absolute || !fs.existsSync(absolute)) missingFiles.push(s.filepath);
  }
  const list = (files) => files.slice(0, LIST_LIMIT);
  return {
    documents: documents.size,
    newCount: newFiles.length,
    changedCount: changedFiles.length,
    missingCount: missingFiles.length,
    unanalyzedCount: unanalyzedFiles.length,
    newFiles: list(newFiles),
    changedFiles: list(changedFiles),
    missingFiles: list(missingFiles),
    unanalyzedFiles: list(unanalyzedFiles),
  };
}

/**
 * A folder someone is about to choose as the sermon folder: does it exist,
 * how many Word documents are in it (all, and those a run would index with
 * the current series markers), and is there a library database in it.
 */
async function inspectSermonFolder(folder) {
  let exists = false;
  try {
    exists = (await fsp.stat(folder)).isDirectory();
  } catch {
    exists = false;
  }
  if (!exists) return { exists, documents: 0, indexable: 0, folders: 0, seriesFolders: 0, databaseFile: null };
  const folders = await walk(folder);
  const databaseFile = path.join(folder, DATABASE_NAME);
  return {
    exists,
    documents: folders.reduce((n, f) => n + f.documents.length, 0),
    indexable: folders.filter((f) => f.dir === folder || f.marked).reduce((n, f) => n + f.documents.length, 0),
    folders: folders.length - 1,
    seriesFolders: folders.filter((f) => f.marked).length,
    databaseFile: fs.existsSync(databaseFile) ? databaseFile : null,
  };
}

module.exports = {
  DATABASE_NAME,
  indexedDocuments,
  compareWithIndex,
  inspectSermonFolder,
  storedMicros,
};
