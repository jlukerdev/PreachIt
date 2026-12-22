'use strict';

/**
 * Which files are sermon documents: the types the indexer can read, by file
 * name. The one place in the app that names a file type; everything else asks
 * isDocumentName() and documentStem().
 *
 * The same list as the indexer's sermon_files.py; "documentNames" in
 * tests/fixtures/layout_cases.json keeps the two in step.
 */

// In order of preference: when a sermon is there twice under one name, in two
// types, the earlier type is the sermon and the other an extra file.
const EXTENSIONS = Object.freeze(['.docx']);

// Older Word types a database may still point to: never indexed, but opened
const OPENABLE = [...EXTENSIONS, '.doc', '.docm'];

/**
 * The sermon type (an entry of EXTENSIONS) a file name has, or null for a
 * file that isn't a sermon document. The extension is matched in any case on
 * Windows only, as the indexer does. Not a "~$" lock file or a hidden file.
 * @param {string} name
 * @returns {string|null}
 */
function documentExtension(name) {
  if (name.startsWith('~$') || name.startsWith('.')) return null;
  const compared = process.platform === 'win32' ? name.toLowerCase() : name;
  return EXTENSIONS.find((extension) => compared.endsWith(extension)) ?? null;
}

/** Whether a file name is a sermon document's. */
const isDocumentName = (name) => documentExtension(name) !== null;

/**
 * The name with a sermon type's extension in lower case ("A.DOCX" -> "A.docx");
 * another name as it is. For files that get a new name anyway, so their type
 * can be told whatever case it was written in.
 */
function withPlainExtension(name) {
  const extension = EXTENSIONS.find((one) => name.toLowerCase().endsWith(one));
  return extension ? name.slice(0, -extension.length) + extension : name;
}

/** A sermon document's name without its extension (another name is returned as it is). */
function documentStem(name) {
  const extension = documentExtension(name);
  return extension ? name.slice(0, -extension.length) : name;
}

/** Whether a sermon's document may be handed to the OS to open, whatever the database says. */
function isOpenableDocument(file) {
  const lower = file.toLowerCase();
  return OPENABLE.some((extension) => lower.endsWith(extension));
}

module.exports = { EXTENSIONS, documentExtension, isDocumentName, withPlainExtension, documentStem, isOpenableDocument };
