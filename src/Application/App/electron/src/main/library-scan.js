'use strict';

/**
 * What changed in the sermon folder since it was last indexed, found the way
 * the indexer looks: the documents the library's layout reads
 * (library-layout.js collect(), which matches the indexer's
 * library_layout.collect): in markers mode the .docx files directly in the
 * sermon folder and in every folder marked with a file ending in .library;
 * in levels mode those in every folder (not hidden ones) the layout places;
 * never "~$" lock files or hidden files; in managed mode the sermons of the
 * app's own structure. A document is
 * - new: its path isn't a sermon's (a renamed or moved one counts here too;
 *   the next run adopts it; so does a filed one moved back to the inbox),
 * - changed: not archived, and both its modification time and its contents
 *   (MD5, as the indexer hashes) differ from what was indexed; contents are
 *   only read when the time differs, so a scan reads almost nothing,
 * - not analysed yet (only with Claude on): indexed while Claude was off, so
 *   the next run analyses it (no hash stored). One indexed with Claude off
 *   after it changed keeps its old hash and can't be told apart without
 *   reading every document, so it isn't counted,
 * - missing: a sermon whose document is gone.
 * A document with no text is never indexed, so it stays "new".
 * A managed library also has what a run leaves out until the user sorts it
 * out: folders where several documents could be the sermon ("needs a
 * choice"), documents outside the structure, and sermons whose document
 * another has replaced as its folder's sermon.
 * Read-only: nothing here writes to the folder or the database.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const layoutRules = require('./library-layout');

const LIST_LIMIT = 50;
const DATABASE_NAME = 'sermon_index.db';

const isHidden = (relative) => relative.split('/').some((part) => part.startsWith('.'));

/**
 * The documents an indexing run would read under this layout, from walk()'s
 * result (read with hidden folders, which levels mode leaves out).
 */
function documentsIn(root, tree, layout) {
  const folders = layout.mode === 'markers' ? tree : tree.filter((f) => !isHidden(f.relative));
  return layoutRules.collect(root, layout, folders);
}

/**
 * The documents an indexing run would read, as stored paths (relative to
 * root, forward slashes) → absolute paths.
 * @param {string} root
 * @param {object} [layout] the library's layout (default: markers)
 * @returns {Promise<Map<string, string>>}
 */
async function indexedDocuments(root, layout = layoutRules.DEFAULT_LAYOUT) {
  return byStoredPath(await layoutRules.collect(root, layoutRules.validate(layout)));
}

const byStoredPath = (documents) => new Map(documents.map((d) => [d.relative, d.path]));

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
 * @param {{claude?: boolean, layout?: object}} [options] claude: the next run
 *   analyses with Claude; layout: the library's stored layout (default: markers)
 */
async function compareWithIndex(root, sermons, resolve, { claude = false, layout = layoutRules.DEFAULT_LAYOUT } = {}) {
  const found = await layoutRules.scan(root, layoutRules.validate(layout));
  const documents = byStoredPath(found.documents);
  const leftOut = (reason) => found.notIndexed.filter((e) => e.reason === reason).map((e) => e.path);
  const needsChoice = leftOut(layoutRules.CHOOSE_SERMON);
  const outside = leftOut(layoutRules.OUTSIDE_STRUCTURE);
  // Indexed sermons whose document is there but no longer read as one (another
  // took the folder's name), as the indexer's _replaced_sermons
  const reported = new Set(found.notIndexed.map((e) => e.path));
  // (a document renamed only in letter case still opens under its old path)
  const readNames = new Set([...documents.keys()].map(layoutRules.sameName));
  const replaced = layout.mode !== 'managed' ? [] : sermons.map((s) => s.filepath).filter((stored) => {
    if (readNames.has(layoutRules.sameName(stored)) || reported.has(stored) || reported.has(stored.slice(0, stored.lastIndexOf('/')))) return false;
    const absolute = resolve(stored);
    return !layoutRules.inInbox(stored) && !!absolute && fs.existsSync(absolute);
  });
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
  if (layout.mode === 'managed' && missingFiles.length) {
    newFiles.push(...await movedToInbox(root, missingFiles.map((stored) => byPath.get(stored)), byPath));
  }
  const list = (files) => files.slice(0, LIST_LIMIT);
  return {
    documents: documents.size,
    newCount: newFiles.length,
    changedCount: changedFiles.length,
    missingCount: missingFiles.length,
    unanalyzedCount: unanalyzedFiles.length,
    needsChoiceCount: needsChoice.length,
    outsideCount: outside.length,
    replacedCount: replaced.length,
    newFiles: list(newFiles),
    changedFiles: list(changedFiles),
    missingFiles: list(missingFiles),
    unanalyzedFiles: list(unanalyzedFiles),
    needsChoiceFolders: list(needsChoice),
    outsideFiles: list(outside),
    replacedFiles: list(replaced),
  };
}

/**
 * The inbox documents the next run finds missing sermons again by, moved
 * back there to be filed again: as the indexer's _adopt_into_inbox, one
 * sermon and one document with the same contents.
 */
async function movedToInbox(root, missing, byPath) {
  const documents = new Map(); // hash -> stored paths
  for (const { path: file, relative } of await layoutRules.inboxDocuments(root)) {
    if (byPath.has(relative)) continue;
    try {
      const hash = await md5(file);
      documents.set(hash, [...(documents.get(hash) ?? []), relative]);
    } catch {
      // unreadable now: the next scan sees it
    }
  }
  return missing
    .filter((s) => s.file_hash && missing.filter((other) => other.file_hash === s.file_hash).length === 1)
    .map((s) => documents.get(s.file_hash) ?? [])
    .filter((paths) => paths.length === 1)
    .map(([relative]) => relative);
}

/**
 * A folder someone is about to choose as the sermon folder: does it exist,
 * how many Word documents are in it (all, and those a run would index under
 * the layout), the series a run would make, the folders marked with a
 * .library file, and is there a library database in it.
 * @param {string} folder
 * @param {object} [layout] default: markers, today's behaviour
 */
async function inspectSermonFolder(folder, layout = layoutRules.DEFAULT_LAYOUT) {
  layout = layoutRules.validate(layout);
  let exists = false;
  try {
    exists = (await fsp.stat(folder)).isDirectory();
  } catch {
    exists = false;
  }
  if (!exists) return { exists, documents: 0, indexable: 0, folders: 0, series: 0, seriesFolders: 0, databaseFile: null };
  const tree = await layoutRules.walk(folder);
  const indexable = await documentsIn(folder, tree, layout);
  const databaseFile = path.join(folder, DATABASE_NAME);
  return {
    exists,
    documents: tree.reduce((n, f) => n + f.documents.length, 0),
    indexable: indexable.length,
    folders: tree.length - 1,
    series: new Set(indexable.filter((d) => d.resolution.series).map((d) => d.resolution.series.folder)).size,
    seriesFolders: tree.filter((f) => f.marked).length,
    databaseFile: fs.existsSync(databaseFile) ? databaseFile : null,
  };
}

/**
 * Every Word document under the folder (relative, "/"), and how many folders
 * are marked with a .library file: what layout:suggest works from.
 */
async function documentPaths(folder) {
  const tree = await layoutRules.walk(folder);
  return {
    paths: tree.flatMap((f) => f.documents.map((name) => (f.relative ? `${f.relative}/${name}` : name))),
    marked: tree.filter((f) => f.marked).length,
  };
}

module.exports = {
  DATABASE_NAME,
  indexedDocuments,
  compareWithIndex,
  inspectSermonFolder,
  documentPaths,
  documentsIn,
  storedMicros,
};
