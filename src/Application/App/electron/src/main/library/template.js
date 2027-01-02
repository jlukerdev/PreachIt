'use strict';

/**
 * The Word file new sermons start from: a document (.docx) or a template
 * (.dotx). It is only ever read. Word won't open a template that is merely
 * called .docx: the type is also written inside the file, and is changed there.
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const { entriesOf, contentsOf, withContents } = require('./zip');

/** What can be chosen, without the dot */
const TEMPLATE_TYPES = ['docx', 'dotx'];
const CONTENT_TYPES = '[Content_Types].xml';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';

/**
 * A new document's contents, made from the template.
 * @param {string} file absolute
 * @returns {Promise<Buffer>}
 */
async function documentFrom(file) {
  const name = path.basename(file);
  const notWord = () => new Error(`“${name}” can’t be used as a template. Choose a Word document (.docx) or Word template (.dotx).`);
  if (!TEMPLATE_TYPES.includes(path.extname(file).slice(1).toLowerCase())) throw notWord();
  let contents;
  try {
    contents = await fsp.readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new Error(`The template “${name}” isn’t where it was. Choose it again, or another one.`);
    throw new Error(`The template “${name}” can’t be read (${error.code}). Check that you have permission to open it.`);
  }
  let types;
  try {
    types = contentsOf(entriesOf(contents).find((entry) => entry.name === CONTENT_TYPES)).toString('utf8');
  } catch {
    throw notWord();
  }
  if (types.includes(`${TYPE}document.main+xml`)) return contents;
  if (!types.includes(`${TYPE}template.main+xml`)) throw notWord();
  return withContents(contents, CONTENT_TYPES, Buffer.from(types.replaceAll(`${TYPE}template.main+xml`, `${TYPE}document.main+xml`)));
}

module.exports = { documentFrom, TEMPLATE_TYPES };
