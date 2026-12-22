'use strict';

// src/main/library-scan.js: what changed in the sermon folder since the last
// index run, looked for the way the indexer looks.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { spawnSync } = require('node:child_process');
const { INDEXER_DIR, findPython } = require('./helpers/python_db');

const MAIN = path.resolve(__dirname, '../../src/Application/App/electron/src/main');
const { compareWithIndex, inspectSermonFolder, indexedDocuments, documentPaths, storedMicros } = require(path.join(MAIN, 'library-scan.js'));
const { getStoredLayout, saveLayout } = require(path.join(MAIN, 'db/layout-store.js'));
const { DEFAULT_LAYOUT, LayoutError } = require(path.join(MAIN, 'library-layout.js'));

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
    assert.deepEqual(info, { exists: true, documents: 4, indexable: 3, folders: 3, series: 1, seriesFolders: 1, databaseFile: null });
    lib.write('sermon_index.db', '');
    info = await inspectSermonFolder(lib.root);
    assert.equal(info.databaseFile, path.join(lib.root, 'sermon_index.db'));
    assert.equal((await inspectSermonFolder(path.join(lib.root, 'nope'))).exists, false);
  } finally {
    lib.cleanup();
  }
});

// ---------------------------------------------------------------- by layout

const LEVELS = {
  version: 1,
  mode: 'levels',
  levels: ['year', 'series'],
  notSeries: ['2019/Misc'],
  seriesName: 'folderWithYear',
  filename: { date: 'YMD', title: true },
};

// A library laid out Year > Series, with the things a scan must leave out as the indexer does
function yearLibrary() {
  const lib = library();
  const { write } = lib;
  write('2019/Advent/2019-12-01 Hope.docx');
  write('2019/Advent/2019-12-08 Peace.docx');
  write('2019/Misc/2019-06-02 Stray.docx');
  write('2020/Advent/2020-11-29 Waiting.docx');
  write('2020/Advent/Handouts/sheet.docx'); // below the series: still the series' document
  write('2020/.drafts/2020-01-01 Draft.docx'); // hidden folder: levels mode skips it
  write('.trash/old.docx');
  write('2020/._2020-11-29 Waiting.docx'); // a macOS resource fork
  return lib;
}

test('indexedDocuments: markers mode by default, the layout\'s documents in levels mode', async () => {
  const lib = yearLibrary();
  try {
    const markers = [...(await indexedDocuments(lib.root)).keys()];
    assert.deepEqual(markers, ['root.docx', 'Series/A/one.docx', 'Series/A/two.docx']);
    assert.deepEqual([...(await indexedDocuments(lib.root, DEFAULT_LAYOUT)).keys()], markers);
    const levels = await indexedDocuments(lib.root, LEVELS);
    for (const name of ['2019/Advent/2019-12-01 Hope.docx', '2019/Misc/2019-06-02 Stray.docx', '2020/Advent/Handouts/sheet.docx']) {
      assert.ok(levels.has(name), name);
    }
    for (const name of levels.keys()) assert.ok(!name.split('/').some((part) => part.startsWith('.')), name);
    assert.equal(levels.get('2019/Advent/2019-12-01 Hope.docx'), path.join(lib.root, '2019', 'Advent', '2019-12-01 Hope.docx'));
  } finally {
    lib.cleanup();
  }
});

test('compareWithIndex uses the layout it is given: a document only levels mode reads is new there', async () => {
  const lib = yearLibrary();
  try {
    const { root } = lib;
    const resolve = (stored) => path.join(root, ...stored.split('/'));
    const sermons = [sermon(root, 'root.docx'), sermon(root, 'Series/A/one.docx'), sermon(root, 'Series/A/two.docx')];
    let result = await compareWithIndex(root, sermons, resolve);
    assert.deepEqual([result.documents, result.newCount, result.missingCount], [3, 0, 0]);
    result = await compareWithIndex(root, sermons, resolve, { layout: LEVELS });
    assert.ok(result.newFiles.includes('2019/Advent/2019-12-01 Hope.docx'));
    assert.ok(!result.newFiles.some((f) => f.includes('.drafts') || f.includes('.trash')));
    // Sermons whose documents are still there aren't missing, though the layout doesn't read them
    assert.equal(result.missingCount, 0);
  } finally {
    lib.cleanup();
  }
});

test('compareWithIndex in a managed library: the inbox, extras and what needs sorting out', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-scan-'));
  const write = (rel) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), rel);
  };
  try {
    ['2025/Hope.docx', '2025/Grace/Grace.docx', '2025/Grace/Handout.docx', '2025/Two/a.docx', '2025/Two/b.docx',
      'Loose.docx', 'Inbox/New.docx', 'Inbox/Waiting.docx'].forEach(write);
    const resolve = (stored) => path.join(root, ...stored.split('/'));
    const sermons = [sermon(root, '2025/Hope.docx'), sermon(root, 'Inbox/Waiting.docx', { file_hash: 'changed' }),
      sermon(root, '2025/Grace/Handout.docx'), sermon(root, '2025/Two/a.docx')];
    const result = await compareWithIndex(root, sermons, resolve, { layout: { version: 1, mode: 'managed' } });
    assert.deepEqual(result.newFiles, ['2025/Grace/Grace.docx']);
    assert.deepEqual([result.documents, result.changedCount, result.missingCount], [2, 0, 0]);
    assert.deepEqual([result.needsChoiceCount, result.needsChoiceFolders], [1, ['2025/Two']]);
    assert.deepEqual([result.outsideCount, result.outsideFiles], [1, ['Loose.docx']]);
    // Another document has the folder's name now; in 2025/Two it's the folder that is reported
    assert.deepEqual([result.replacedCount, result.replacedFiles], [1, ['2025/Grace/Handout.docx']]);

    // A filed sermon moved back to the inbox: the next run finds it there, so there is something to index
    fs.renameSync(path.join(root, '2025/Hope.docx'), path.join(root, 'Inbox/Hope.docx'));
    const moved = await compareWithIndex(root, sermons, resolve, { layout: { version: 1, mode: 'managed' } });
    assert.deepEqual(moved.newFiles, ['2025/Grace/Grace.docx', 'Inbox/Hope.docx']);
    assert.deepEqual(moved.missingFiles, ['2025/Hope.docx']);

    // Renamed only in letter case: new to the next run, not replaced
    fs.renameSync(path.join(root, 'Inbox/Hope.docx'), path.join(root, '2025/HOPE.docx'));
    const renamed = await compareWithIndex(root, sermons, resolve, { layout: { version: 1, mode: 'managed' } });
    assert.ok(renamed.newFiles.includes('2025/HOPE.docx'));
    assert.deepEqual(renamed.replacedFiles, ['2025/Grace/Handout.docx']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('inspectSermonFolder under a layout: what a run indexes and the series it makes', async () => {
  const lib = yearLibrary();
  try {
    const markers = await inspectSermonFolder(lib.root);
    assert.deepEqual([markers.indexable, markers.series, markers.seriesFolders], [3, 1, 1]);
    const levels = await inspectSermonFolder(lib.root, LEVELS);
    const collected = [...(await indexedDocuments(lib.root, LEVELS)).keys()];
    assert.equal(levels.indexable, collected.length);
    // 2019/Advent, 2020/Advent and Series/A at the series level; 2019/Misc isn't a series
    assert.equal(levels.series, 3);
    assert.equal(levels.documents, markers.documents);
    await assert.rejects(() => inspectSermonFolder(lib.root, { ...LEVELS, mode: 'tree' }), LayoutError);
  } finally {
    lib.cleanup();
  }
});

test('documentPaths: every Word document (hidden folders too) and the marked folders, for layout:suggest', async () => {
  const lib = yearLibrary();
  try {
    const { paths, marked } = await documentPaths(lib.root);
    assert.equal(marked, 1);
    assert.ok(paths.includes('2019/Advent/2019-12-01 Hope.docx'));
    assert.ok(paths.includes('root.docx'));
    assert.ok(!paths.some((p) => p.includes('~$') || p.endsWith('._2020-11-29 Waiting.docx')));
  } finally {
    lib.cleanup();
  }
});

// The indexer's own collect() over the same folder: the scan must read what it reads
const python = findPython();
const pythonCollect = (root, layout) => {
  const code = 'import json, sys\nimport library_layout as L\n'
    + 'layout = L.validate(json.loads(sys.argv[2]))\n'
    + 'print(json.dumps([[d.relative, (d.resolution["series"] or {}).get("folder")] for d in L.collect(sys.argv[1], layout)]))';
  const result = spawnSync(python, ['-c', code, root, JSON.stringify(layout)], {
    cwd: INDEXER_DIR, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout);
};

test('the scan reads the documents the indexer reads, in both modes', { skip: python ? false : 'no Python found' }, async () => {
  const lib = yearLibrary();
  try {
    for (const layout of [DEFAULT_LAYOUT, LEVELS, { ...LEVELS, levels: ['group', 'series'], notSeries: [] }]) {
      // Markers mode: os.walk goes into folders in the order the file system lists them
      const order = (list) => (layout.mode === 'markers' ? [...list].sort((a, b) => (a[0] < b[0] ? -1 : 1)) : list);
      const expected = order(pythonCollect(lib.root, layout));
      const tree = await require(path.join(MAIN, 'library-layout.js')).collect(lib.root, layout);
      assert.deepEqual(order(tree.map((d) => [d.relative, d.resolution.series?.folder ?? null])), expected, layout.mode);
      assert.deepEqual(order([...(await indexedDocuments(lib.root, layout)).keys()].map((r) => [r])), expected.map(([relative]) => [relative]));
      assert.equal((await inspectSermonFolder(lib.root, layout)).indexable, expected.length);
    }
  } finally {
    lib.cleanup();
  }
});

// ---------------------------------------------------------------- the stored layout

function metadataStore(value) {
  const rows = new Map(value === undefined ? [] : [['library_layout', value]]);
  return {
    rows,
    queryOne: (sql, [key]) => (rows.has(key) ? { value: rows.get(key) } : undefined),
    run: (sql, [key, json]) => rows.set(key, json),
  };
}

test('getStoredLayout: the default when none is saved, the saved one validated, an error for one that can\'t be used', () => {
  let store = metadataStore();
  assert.deepEqual(getStoredLayout(store), { layout: DEFAULT_LAYOUT, saved: false });
  const saved = saveLayout(store, { version: 1, mode: 'levels', levels: ['series'] });
  assert.equal(saved.seriesName, 'folder');
  assert.deepEqual(JSON.parse(store.rows.get('library_layout')), saved);
  assert.deepEqual(getStoredLayout(store), { layout: saved, saved: true });
  assert.throws(() => saveLayout(store, { version: 2 }), LayoutError);
  store = metadataStore('{nope');
  assert.throws(() => getStoredLayout(store), /not valid JSON/);
  store = metadataStore(JSON.stringify({ version: 1, mode: 'levels', levels: ['series', 'series'] }));
  assert.throws(() => getStoredLayout(store), LayoutError);
});
