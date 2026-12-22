'use strict';

/**
 * The text of a sermon document, enough of it to suggest a date for one that
 * is waiting in the inbox. What is stored and searched is the indexer's
 * reading (search_index.py), never this one.
 */

const fsp = require('node:fs/promises');
const zlib = require('node:zlib');
const { documentExtension, withPlainExtension } = require('../sermon-files');

const MAX_FILE = 100 * 1024 * 1024;
const MAX_PART = 20 * 1024 * 1024; // of XML, once unpacked

/** The files in a zip whose name `wanted` accepts: name -> contents. Throws on a damaged one. */
function unzip(buffer, wanted) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('Not a zip file');
  const found = new Map();
  let at = buffer.readUInt32LE(end + 16);
  for (let left = buffer.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('Damaged zip file');
    const [method, size] = [buffer.readUInt16LE(at + 10), buffer.readUInt32LE(at + 20)];
    const [nameLength, extra, comment] = [28, 30, 32].map((offset) => buffer.readUInt16LE(at + offset));
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    if (wanted(name)) {
      const local = buffer.readUInt32LE(at + 42);
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + size);
      if (method !== 0 && method !== 8) throw new Error(`Unknown compression in ${name}`);
      found.set(name, method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: MAX_PART }) : data);
    }
    at += 46 + nameLength + extra + comment;
  }
  return found;
}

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
  const parts = unzip(buffer, (name) => /^word\/(?:document|footer\d*)\.xml$/.test(name));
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
