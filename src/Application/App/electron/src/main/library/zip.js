'use strict';

/** Zip files (a Word document is one), as much as the app needs: finding the files in one, and replacing one of them. */

const zlib = require('node:zlib');

const MAX_PART = 20 * 1024 * 1024; // of one file, once unpacked
const LOCAL = 30; // bytes before the name, in the header beside a file
const CENTRAL = 46; // and in the one in the list at the end
const UTF8_NAME = 0x0800;

/** The files in a zip, in order: {name, rawName, header: its central one, method, data: as stored}. Throws on a damaged one. */
function entriesOf(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('Not a zip file');
  const entries = [];
  let at = buffer.readUInt32LE(end + 16);
  for (let left = buffer.readUInt16LE(end + 10); left > 0; left -= 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('Damaged zip file');
    const header = buffer.subarray(at, at + CENTRAL);
    const size = header.readUInt32LE(20);
    const [nameLength, extra, comment] = [28, 30, 32].map((offset) => header.readUInt16LE(offset));
    const rawName = buffer.subarray(at + CENTRAL, at + CENTRAL + nameLength);
    const local = header.readUInt32LE(42);
    const start = local + LOCAL + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    if (start + size > buffer.length) throw new Error('Damaged zip file');
    entries.push({ name: rawName.toString('utf8'), rawName, header, method: header.readUInt16LE(10), data: buffer.subarray(start, start + size) });
    at += CENTRAL + nameLength + extra + comment;
  }
  return entries;
}

/** What is in an entry */
function contentsOf({ name, method, data }) {
  if (method !== 0 && method !== 8) throw new Error(`Unknown compression in ${name}`);
  return method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: MAX_PART }) : data;
}

/** The same zip with other contents for one of its files; the rest stays as it is stored */
function withContents(buffer, name, contents) {
  const files = [];
  const list = [];
  let offset = 0;
  const entries = entriesOf(buffer);
  for (const entry of entries) {
    const central = Buffer.from(entry.header);
    let { data } = entry;
    if (entry.name === name) {
      data = zlib.deflateRawSync(contents);
      central.writeUInt16LE(8, 10);
      central.writeUInt32LE(zlib.crc32(contents), 16);
      central.writeUInt32LE(data.length, 20);
      central.writeUInt32LE(contents.length, 24);
    }
    // Sizes are given before the data, not after it, and there is nothing extra
    central.writeUInt16LE(central.readUInt16LE(8) & (UTF8_NAME | 0x0006), 8);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(offset, 42);
    const local = Buffer.alloc(LOCAL);
    local.writeUInt32LE(0x04034b50, 0);
    central.copy(local, 4, 6, 28); // version to sizes: the same in both
    local.writeUInt16LE(entry.rawName.length, 26);
    files.push(local, entry.rawName, data);
    list.push(central, entry.rawName);
    offset += LOCAL + entry.rawName.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(list.reduce((sum, part) => sum + part.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...list, end]);
}

module.exports = { entriesOf, contentsOf, withContents };
