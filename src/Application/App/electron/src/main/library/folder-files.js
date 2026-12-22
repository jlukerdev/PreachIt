'use strict';

/** Reading the user's folders in a managed library: which files are theirs, and whether all of them have arrived. */

const fsp = require('node:fs/promises');
const path = require('node:path');
const { isDocumentName, withPlainExtension } = require('../sermon-files');
const { isOpenInOffice, SYSTEM_FILES } = require('./file-ops');

// A file this large with nothing on the disk is only in the cloud (a tiny one can be kept in the directory itself)
const PLACEHOLDER_SIZE = 4096;

const baseName = (relative) => relative.slice(relative.lastIndexOf('/') + 1);
const parentOf = (relative) => relative.slice(0, Math.max(0, relative.lastIndexOf('/')));

/** Files that aren't the user's: lock files, the system's, hidden ones */
const isIgnored = (name) => name.startsWith('.') || name.startsWith('~$') || SYSTEM_FILES.has(name.toLowerCase());
/** Stands for a file iCloud hasn't downloaded, or one a browser is still downloading (Safari's is a folder) */
const isArriving = (name) => /^\..+\.icloud$/i.test(name) || /\.(?:crdownload|part|partial|download)$/i.test(name);

/** A document's name as the library would have it. The extension counts in any case: filing writes it in lower case */
const documentName = (file) => withPlainExtension(baseName(file));
const isDocument = (file) => isDocumentName(documentName(file));

const inOrder = (names) => [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

/** Note about one file (as found lists it) whether it has arrived, and is on this computer */
async function note(found, file, name) {
  const stat = await fsp.lstat(file);
  found.sizes.set(name, stat.size);
  if (stat.size === 0 && isDocument(name)) found.arriving = true;
  if (stat.size >= PLACEHOLDER_SIZE && stat.blocks === 0) found.online.add(name);
}

const nothing = () => ({ files: [], folders: [], open: false, arriving: false, online: new Set(), sizes: new Map() });

/**
 * Everything in a folder (absolute): files and folders, relative to it with
 * "/"; whether a document is open or something is still on its way; the
 * files that are only in the cloud, and every file's size.
 */
async function readFolder(folder) {
  const found = nothing();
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

module.exports = { baseName, parentOf, isIgnored, isArriving, documentName, isDocument, inOrder, note, nothing, readFolder };
