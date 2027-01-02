'use strict';

/**
 * The text of a sermon document, enough of it to suggest a date for one that
 * is waiting in the inbox. What is stored and searched is the indexer's
 * reading (search_index.py), never this one.
 */

const fsp = require('node:fs/promises');
const { documentExtension, withPlainExtension } = require('../sermon-files');
const { entriesOf, contentsOf } = require('./zip');

const MAX_FILE = 100 * 1024 * 1024;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text) => text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (whole, hex, decimal, name) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = hex ? parseInt(hex, 16) : Number(decimal);
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});

// Fields Word fills in by itself: today's date, or when the file was saved or printed
const CLOCK_FIELD = /^\s*(?:DATE|TIME|SAVEDATE|CREATEDATE|PRINTDATE)\b/i;
const TOKEN = new RegExp([
  '<w:t(?:\\s[^>]*)?>([^<]*)</w:t>',
  '<w:instrText(?:\\s[^>]*)?>([^<]*)</w:instrText>',
  '<w:fldSimple\\s[^>]*?w:instr="([^"]*)"[^>]*>',
  '<w:fldChar\\s[^>]*?w:fldCharType="(begin|separate|end)"',
  '(</w:fldSimple>)', '(<w:(?:tab|br)(?:\\s[^>]*)?/>)', '(</w:p>)',
].join('|'), 'g');

/** The paragraphs of a Word XML part, without what a clock field shows */
function paragraphs(xml) {
  const lines = [];
  const fields = []; // the ones we are in: their instructions
  let line = '';
  for (const [, text, instruction, simple, mark, simpleEnd, space, end] of xml.matchAll(TOKEN)) {
    if (text !== undefined) {
      if (!fields.some((field) => CLOCK_FIELD.test(field))) line += decode(text);
    } else if (instruction !== undefined) {
      if (fields.length) fields[fields.length - 1] += decode(instruction);
    } else if (simple !== undefined) {
      fields.push(decode(simple));
    } else if (mark === 'begin') {
      fields.push('');
    } else if (mark === 'end' || simpleEnd) {
      fields.pop();
    } else if (space) {
      line += ' ';
    } else if (end) {
      if (line.trim()) lines.push(line.trim());
      line = '';
    }
  }
  return lines;
}

function readDocx(buffer) {
  const parts = new Map(entriesOf(buffer).filter(({ name }) => /^word\/(?:document|footer\d*)\.xml$/.test(name)).map((entry) => [entry.name, contentsOf(entry)]));
  const read = (name) => paragraphs(parts.get(name).toString('utf8'));
  return {
    body: parts.has('word/document.xml') ? read('word/document.xml') : [],
    footer: [...parts.keys()].filter((name) => name.startsWith('word/footer')).sort().flatMap(read),
  };
}

// A reader for each type in sermon-files.js; a type without one gives no text
const READERS = { '.docx': readDocx };

/**
 * A document's lines, or null if it can't be read.
 * @param {string} file absolute
 * @returns {Promise<{body: string[], footer: string[]}|null>}
 */
async function readDocumentText(file) {
  const reader = READERS[documentExtension(withPlainExtension(file.slice(Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1)))];
  if (!reader) return null;
  try {
    if ((await fsp.stat(file)).size > MAX_FILE) return null;
    return reader(await fsp.readFile(file));
  } catch {
    return null;
  }
}

module.exports = { readDocumentText, paragraphs };
