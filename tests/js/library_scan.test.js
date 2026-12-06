'use strict';

// src/main/library-scan.js: what changed in the sermon folder since the last
// index run, looked for the way the indexer looks.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const SCAN = path.resolve(__dirname, '../../src/Application/App/electron/src/main/library-scan.js');
const { compareWithIndex, inspectSermonFolder, storedMicros } = require(SCAN);

// Python's datetime.fromtimestamp(st_mtime).isoformat() (local time)
function pythonIso(file) {
  const ns = fs.statSync(file, { bigint: true }).mtimeNs;
  const micros = Number(ns / 1000n);
  const d = new Date(Math.floor(micros / 1000));
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const frac = micros % 1e6;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    + (frac ? `.${pad(frac, 6)}` : '');
}
const md5 = (file) => crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');

function library() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-scan-'));
  const write = (rel, text = rel) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  write('root.docx');
  write('Series/A/.library', '');
  write('Series/A/one.docx');
  write('Series/A/two.docx');
  write('Series/A/~$one.docx'); // Word's lock file
  write('Series/A/Notes.DOCX'); // the indexer's glob is case-sensitive (except on Windows)
  write('Loose/unmarked.docx'); // not a series folder: not indexed
  return { root, write, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const sermon = (root, rel, extra = {}) => {
  const file = path.join(root, rel);
  return { filepath: rel, file_hash: md5(file), last_modified: pythonIso(file), archived: 0, ...extra };
};

test('storedMicros reads the indexer\'s local isoformat, with or without microseconds', () => {
  const base = new Date(2024, 2, 1, 10, 22, 33).getTime() * 1000;
  assert.equal(storedMicros('2024-03-01T10:22:33'), base);
  assert.equal(storedMicros('2024-03-01T10:22:33.000120'), base + 120);
  assert.equal(storedMicros(null), null);
  assert.equal(storedMicros('yesterday'), null);
});

test('compareWithIndex: new, changed (time and contents), missing; archived and unchanged left out', async () => {
  const lib = library();
  try {
    const { root, write } = lib;
    const sermons = [sermon(root, 'root.docx'), sermon(root, 'Series/A/one.docx'), sermon(root, 'Series/A/two.docx')];
    sermons.push({ filepath: 'Gone/old.docx', file_hash: 'x', last_modified: null, archived: 0 });
    const resolve = (stored) => path.join(root, ...stored.split('/'));

    let result = await compareWithIndex(root, sermons, resolve);
    assert.equal(result.documents, 3);
    assert.deepEqual([result.newCount, result.changedCount, result.missingCount], [0, 0, 1]);
    assert.deepEqual(result.missingFiles, ['Gone/old.docx']);

    // Touched but the same contents: not changed. New contents: changed.
    const later = new Date(Date.now() + 60000);
    fs.utimesSync(path.join(root, 'root.docx'), later, later);
    write('Series/A/one.docx', 'edited');
    write('Series/A/three.docx');
    result = await compareWithIndex(root, sermons, resolve);
    assert.deepEqual(result.changedFiles, ['Series/A/one.docx']);
    assert.deepEqual(result.newFiles, ['Series/A/three.docx']);

    // An archived sermon's changes don't count (the indexer skips it)
    sermons[1].archived = 1;
    result = await compareWithIndex(root, sermons, resolve);
    assert.equal(result.changedCount, 0);
  } finally {
    lib.cleanup();
  }
});

test('compareWithIndex: any file ending in .library marks a series; with Claude on, documents indexed without it are pending', async () => {
  const lib = library();
  try {
    const { root, write } = lib;
    write('Series/B/series.library', '');
    write('Series/B/b.docx');
    const resolve = (stored) => path.join(root, ...stored.split('/'));
    const sermons = [
      sermon(root, 'root.docx', { file_hash: '' }), // recorded with Claude off
      sermon(root, 'Series/A/one.docx'),
      sermon(root, 'Series/A/two.docx'),
    ];
    let result = await compareWithIndex(root, sermons, resolve);
    assert.deepEqual(result.newFiles, ['Series/B/b.docx']);
    assert.equal(result.unanalyzedCount, 0); // Claude off: the next run skips it too
    result = await compareWithIndex(root, sermons, resolve, { claude: true });
    assert.deepEqual([result.unanalyzedCount, result.unanalyzedFiles, result.changedCount], [1, ['root.docx'], 0]);
  } finally {
    lib.cleanup();
  }
});

test('inspectSermonFolder: documents, the ones a run indexes, series folders, a database in it', async () => {
  const lib = library();
  try {
    let info = await inspectSermonFolder(lib.root);
    assert.deepEqual(info, { exists: true, documents: 4, indexable: 3, folders: 3, seriesFolders: 1, databaseFile: null });
    lib.write('sermon_index.db', '');
    info = await inspectSermonFolder(lib.root);
    assert.equal(info.databaseFile, path.join(lib.root, 'sermon_index.db'));
    assert.equal((await inspectSermonFolder(path.join(lib.root, 'nope'))).exists, false);
  } finally {
    lib.cleanup();
  }
});
