'use strict';

/**
 * What is in a library that is to be copied into the managed structure: its
 * sermons, from the working database, and every file of the user's. Reads only.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { isArriving, isDocument, isIgnored } = require('../library/folder-files');
const { DATABASE_NAME } = require('../library/paths');
const { md5, storedHashes } = require('../library/moved');

// As folder-files.js: a file this large with nothing on the disk is only in the cloud
const PLACEHOLDER_SIZE = 4096;

/** A database, and files the app itself made beside it: "<name>.db-journal", "<name>.db.pre-v9.backup", "<name>.topic_proposal.json"… */
function isAppFile(relative, databases) {
  if (relative.endsWith('.library')) return true;
  const name = relative.toLowerCase();
  return databases.some((file) => {
    const database = file.toLowerCase();
    if (name === `${database.replace(/\.[^./]*$/, '')}.topic_proposal.json`) return true;
    return name.startsWith(database) && /^(-(journal|wal|shm)|\.(.*\.)?(backup|new|tmp))?$/.test(name.slice(database.length));
  });
}

/**
 * Every file in a folder, except hidden ones, the system's and the app's.
 * @param {string} root absolute
 * @param {string|null} database the library's database (absolute), when it has one
 * @returns {Promise<{files: Array<{path: string, size: number, online: boolean, document: boolean}>, unreadable: string[], arriving: string[]}>}
 *   paths relative to root, with "/", in order. unreadable: folders that
 *   couldn't be listed; arriving: files still being downloaded
 */
async function listFiles(root, database = null) {
  const databases = [DATABASE_NAME];
  if (database) {
    const relative = path.relative(root, database).split(path.sep).join('/');
    if (!relative.startsWith('../') && !path.isAbsolute(relative)) databases.push(relative);
  }
  const found = { files: [], unreadable: [], arriving: [] };
  const visit = async (folder) => {
    let entries;
    try {
      entries = await fsp.readdir(path.join(root, folder), { withFileTypes: true });
    } catch (error) {
      if (!folder) throw error;
      found.unreadable.push(folder);
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const relative = folder ? `${folder}/${entry.name}` : entry.name;
      if (isArriving(entry.name)) {
        found.arriving.push(relative);
        continue;
      }
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.')) await visit(relative);
        continue;
      }
      if (isIgnored(entry.name) || isAppFile(relative, databases)) continue;
      const stat = await fsp.stat(path.join(root, relative)).catch(() => null);
      if (!stat?.isFile()) continue; // a link to a folder, or to nothing
      found.files.push({
        path: relative, size: stat.size, online: stat.size >= PLACEHOLDER_SIZE && stat.blocks === 0, document: isDocument(relative),
      });
    }
  };
  await visit('');
  return found;
}

/** A library's sermons as the plan needs them, from its database */
function listSermons(svc) {
  return svc.queryAll(`
    SELECT v.id, v.filepath AS path, v.title, v.preached_date AS date, v.preached_year AS year, v.archived,
           v.file_hash, v.additional_metadata, series.folder_path AS series
    FROM v_sermons v LEFT JOIN series ON series.id = v.series_id ORDER BY v.filepath`)
    .map(({ file_hash: fileHash, additional_metadata: metadata, archived, ...s }) => ({
      ...s,
      title: s.title || null,
      date: s.date ? String(s.date) : null,
      archived: !!archived,
      // What the document last held comes after what was analysed
      hash: storedHashes({ file_hash: fileHash, additional_metadata: metadata }).at(-1) ?? null,
    }));
}

/** Note the contents of documents that were never indexed, to tell whether one is a sermon's twin. Not of those only in the cloud. */
async function hashUnindexed(root, files, sermons) {
  const known = new Set(sermons.map((s) => s.path.normalize('NFC')));
  for (const file of files) {
    if (!file.document || file.online || known.has(file.path.normalize('NFC'))) continue;
    file.hash = await md5(path.join(root, file.path)).catch(() => null);
  }
}

/** Whether a folder has any sermon document in it (hidden folders aside) */
async function hasDocuments(root) {
  return fs.existsSync(root) && (await listFiles(root)).files.some((f) => f.document);
}

module.exports = { listFiles, listSermons, hashUnindexed, hasDocuments };
