'use strict';

// src/main/library-layout.js: the folder-layout rules. Shares
// tests/fixtures/layout_cases.json with tests/python/test_library_layout.py,
// so the app and the indexer agree.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const L = require(path.join(ROOT, 'src/Application/App/electron/src/main/library-layout.js'));
const F = require(path.join(ROOT, 'src/Application/App/electron/src/main/sermon-files.js'));
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/layout_cases.json'), 'utf8'));
const LAYOUTS = Object.fromEntries(Object.entries(DATA.layouts).map(([name, l]) => [name, L.validate(l)]));
const DEFAULTS = {
  indexed: true, series: null, location: null, year: null, seriesYear: false, date: null, title: null, order: null, warnings: [],
};

const expected = (c) => (c.expect.indexed === false ? { ...DEFAULTS, indexed: false } : { ...DEFAULTS, ...c.expect });

test('every shared case resolves as expected', () => {
  for (const c of DATA.cases) {
    assert.deepEqual(L.resolve(c.path, LAYOUTS[c.layout], { marked: c.marked ?? [] }), expected(c),
      `${c.layout}: ${c.path}`);
  }
});

test('invalid layouts are refused', () => {
  for (const c of DATA.invalid) {
    assert.throws(() => L.validate(c.layout), L.LayoutError, c.note);
  }
});

test('document types and names agree with the indexer', () => {
  assert.deepEqual(F.EXTENSIONS, DATA.documentTypes);
  for (const [name, stem] of DATA.documentNames) {
    assert.equal(F.isDocumentName(name), stem !== null, name);
    assert.equal(F.documentStem(name), stem ?? name);
  }
});

test('only Word documents are handed to the OS to open', () => {
  for (const file of ['/a/x.docx', '/a/X.DOCX', '/a/x.doc', '/a/x.docm']) assert.equal(F.isOpenableDocument(file), true, file);
  for (const file of ['/a/x.pdf', '/a/x.app', '/a/x.docx.sh', '/a/docx']) assert.equal(F.isOpenableDocument(file), false, file);
});

test('defaults are filled in', () => {
  assert.deepEqual(L.validate(DATA.defaults.input), DATA.defaults.expect);
  assert.deepEqual(L.validate(L.DEFAULT_LAYOUT), L.DEFAULT_LAYOUT);
  assert.deepEqual(L.validate({ version: 1, notSeries: ['\\A\\B\\'] }).notSeries, ['A/B']);
});

test('findDate takes the earliest match', () => {
  const m = L.findDate('2019-03-04 to 2019-03-11', 'YMD');
  assert.deepEqual([m.start, m.year, m.month, m.day], [0, 2019, 3, 4]);
  assert.equal(L.findDate('Romans 1', 'YMD'), null);
  assert.equal(L.findDate('2019-03-04', null), null);
});

test('resolveStored agrees with the indexer', () => {
  for (const c of DATA.resolveStored) {
    assert.deepEqual(L.resolveStored(c.path, LAYOUTS[c.layout]), c.expect, c.note);
  }
});

test('merge, storedDocumentValues and dateOrdered agree with the indexer', () => {
  for (const c of DATA.merge) {
    assert.deepEqual(L.merge({ ...DEFAULTS, ...c.resolution }, c.document), c.expect, c.note);
  }
  for (const c of DATA.storedValues) {
    assert.deepEqual(L.storedDocumentValues(...c.row), c.expect, c.note);
  }
  for (const c of DATA.dateOrdered) {
    assert.deepEqual(Object.fromEntries([...L.dateOrdered(c.members)].map(([id, n]) => [String(id), n])), c.expect, c.note);
  }
});

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-layout-'));
  for (const rel of files) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  }
  return root;
}

test('collect, markers mode: the sermon folder and the marked folders', async () => {
  const root = tree(['A.docx', 'Series/Romans/.library', 'Series/Romans/Part 1.docx', 'Series/Romans/~$Part 1.docx',
    'Series/Romans/Sub/x.docx', 'Other/y.docx', 'notes.txt']);
  const found = await L.collect(root, L.validate(L.DEFAULT_LAYOUT));
  assert.deepEqual(found.map((d) => d.relative), ['A.docx', 'Series/Romans/Part 1.docx']);
  assert.deepEqual(found[1].resolution.series, { folder: 'Series/Romans', name: 'Series: Romans' });
  assert.equal(found[1].path, path.join(root, 'Series', 'Romans', 'Part 1.docx'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('collect, levels mode: every folder but hidden ones', async () => {
  const root = tree(['Root.docx', 'Grace/2019/Romans/b.docx', 'Grace/2019/Romans/A.docx',
    'Grace/2019/Romans/Deep/c.docx', 'Grace/.trash/d.docx', 'Grace/2019/._e.docx']);
  const found = await L.collect(root, LAYOUTS.LYS);
  assert.deepEqual(found.map((d) => d.relative).sort(), [
    'Grace/2019/Romans/A.docx', 'Grace/2019/Romans/Deep/c.docx', 'Grace/2019/Romans/b.docx', 'Root.docx']);
  assert.deepEqual(new Set(found.slice(1).map((d) => d.resolution.series.folder)), new Set(['Grace/2019/Romans']));
  fs.rmSync(root, { recursive: true, force: true });
});

test('managed mode: order and scan agree with the indexer', async () => {
  for (const c of DATA.managedOrder) {
    assert.deepEqual(Object.fromEntries([...L.managedOrder(c.members)].map(([id, n]) => [String(id), n])), c.expect, c.note);
  }
  const byPath = (a, b) => (a.path < b.path ? -1 : 1);
  for (const c of DATA.managedScan) {
    const root = tree(c.files);
    const { documents, notIndexed } = await L.scan(root, LAYOUTS.managed);
    assert.deepEqual(documents.map((d) => d.relative).sort(), [...c.indexed].sort(), c.note);
    assert.deepEqual(notIndexed.sort(byPath), [...c.notIndexed].sort(byPath), c.note);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- suggest

test('suggest: Location > Year > Series with year-first dates', () => {
  const paths = [];
  for (const location of ['Grace Church', 'Hope Chapel']) {
    for (const year of ['2018', '2019']) {
      for (const series of ['Romans', 'Acts']) {
        for (const day of ['04', '11', '18']) paths.push(`${location}/${year}/${series}/${year}-03-${day} ${series}.docx`);
      }
    }
  }
  paths.push('Welcome.docx');
  const s = L.suggest(paths);
  assert.deepEqual(s.layout.levels, ['location', 'year', 'series']);
  assert.deepEqual(s.confidence.levels, ['high', 'high', 'high']);
  assert.equal(s.layout.mode, 'levels');
  assert.equal(s.layout.filename.date, 'YMD');
  assert.equal(s.layout.filename.title, true);
  assert.equal(s.confidence.date, 'high');
  assert.equal(s.dateAmbiguous, null);
  // Romans comes back under each year and location: its name says which
  assert.equal(s.layout.seriesName, 'folderWithYear');
  assert.equal(s.documents, 25);
});

test('suggest: Year > Location > Series, location names repeated under every year', () => {
  const paths = [];
  for (const year of ['2019', '2020', '2021']) {
    for (const location of ['Grace', 'Hope']) {
      paths.push(`${year}/${location}/Series ${year}${location}/Sermon 1.docx`);
      paths.push(`${year}/${location}/Series ${year}${location}/Sermon 2.docx`);
    }
  }
  const s = L.suggest(paths);
  assert.deepEqual(s.layout.levels, ['year', 'location', 'series']);
  assert.deepEqual(s.confidence.levels, ['high', 'high', 'high']);
  assert.equal(s.layout.filename.date, null);
  assert.equal(s.confidence.date, null);
  assert.equal(s.layout.seriesName, 'folder');
});

test('suggest: Year > Series with season folders, and series only', () => {
  const seasons = L.suggest(['2019-2020 season/Advent/a.docx', '2020-2021 season/Advent/b.docx',
    '2020-2021 season/Lent/c.docx']);
  assert.deepEqual(seasons.layout.levels, ['year', 'series']);
  assert.equal(seasons.confidence.levels[0], 'low'); // a year, but not only a year
  assert.equal(seasons.layout.seriesName, 'folderWithYear');

  const flat = L.suggest(['Romans/1.docx', 'Romans/2.docx', 'Acts/1.docx', 'Loose.docx']);
  assert.deepEqual(flat.layout.levels, ['series']);
  assert.equal(flat.confidence.levels[0], 'high');

  const none = L.suggest(['a.docx', 'b.docx']);
  assert.deepEqual(none.layout.levels, []);
  assert.equal(L.suggest([]).documents, 0);
});

test('suggest: documents directly in year folders have no series', () => {
  const s = L.suggest(['2019/a.docx', '2019/b.docx', '2020/c.docx']);
  assert.deepEqual(s.layout.levels, ['year']);
});

test('suggest: an ambiguous date order is flagged; one day above 12 settles it', () => {
  const ambiguous = L.suggest(['Romans/03-04-2019 A.docx', 'Romans/05-06-2019 B.docx', 'Romans/07-08-19 C.docx']);
  assert.deepEqual(ambiguous.dateAmbiguous, ['MDY', 'DMY']);
  assert.deepEqual(Object.keys(ambiguous.dateExample).sort(), ['DMY', 'MDY', 'name']);
  assert.notDeepEqual(ambiguous.dateExample.MDY, ambiguous.dateExample.DMY);
  assert.equal(ambiguous.confidence.date, 'low');

  const dayFirst = L.suggest(['Romans/03-04-2019 A.docx', 'Romans/25-06-2019 B.docx']);
  assert.equal(dayFirst.layout.filename.date, 'DMY');
  assert.equal(dayFirst.dateAmbiguous, null);

  const noYear = L.suggest(['2019/Romans/03-04 A.docx', '2019/Romans/05-06 B.docx']);
  assert.deepEqual(noYear.dateAmbiguous, ['MD', 'DM']);

  // The same month and day either way, or a month name: nothing to ask
  assert.equal(L.suggest(['Romans/03-03-2019 A.docx']).dateAmbiguous, null);
  const named = L.suggest(['Romans/March 4, 2019 A.docx', 'Romans/4 March 2019 B.docx']);
  assert.equal(named.dateAmbiguous, null);
  assert.equal(named.layout.filename.date, 'YMD');
});

test('suggest: a library with .library markers keeps markers mode and today\'s file-name rules', () => {
  const s = L.suggest(['2019/Romans/2019-03-04 A.docx'], { marked: 3 });
  assert.equal(s.layout.mode, 'markers');
  assert.deepEqual(s.layout.filename, { date: null, title: false });
  assert.equal(s.dateOrder, 'YMD');
  assert.deepEqual(s.layout.levels, ['year', 'series']);
});

test('suggest: chapter and verse names are no dates; month and day need a year folder', () => {
  const verses = L.suggest(['2019/Romans/Romans 1.11.docx', '2019/Romans/Romans 2.12.docx', '2019/Romans/Romans 3.10.docx']);
  assert.equal(verses.layout.filename.date, null);
  const noYearFolder = L.suggest(['Romans/03-04 A.docx', 'Romans/03-11 B.docx']);
  assert.equal(noYearFolder.layout.filename.date, null);
  const withYear = L.suggest(['2019/Romans/03-04 A.docx', '2019/Romans/03-18 B.docx']);
  assert.equal(withYear.layout.filename.date, 'MD');
  assert.equal(withYear.confidence.date, 'low');
});

test('suggest: Year > Month folders are not series', () => {
  const s = L.suggest(['2019/01 January/a.docx', '2019/02 February/b.docx', '2020/03 March/c.docx', '2020/04/d.docx']);
  assert.deepEqual(s.layout.levels, ['year', 'group']);
});

test('suggest: handouts folders under each series don\'t push the series down', () => {
  const paths = [];
  for (const year of ['2019', '2020']) {
    for (const series of ['Romans', 'Acts', 'Advent']) {
      paths.push(`${year}/${series}/Sermon.docx`);
      for (let i = 0; i < 4; i += 1) paths.push(`${year}/${series}/Handouts/h${i}.docx`);
    }
  }
  const s = L.suggest(paths);
  assert.deepEqual(s.layout.levels, ['year', 'series']);
  assert.equal(s.layout.seriesName, 'folderWithYear');
});

test('suggest: documents in the sermon folder itself don\'t hide the series folders', () => {
  const paths = Array.from({ length: 29 }, (_, i) => `Loose ${i}.docx`);
  paths.push(...['Romans/1.docx', 'Romans/2.docx', 'Acts/1.docx', 'Acts/2.docx']);
  assert.deepEqual(L.suggest(paths).layout.levels, ['series']);
});

test('collect: a backslash in a name on macOS and Linux, and symbolic links', { skip: process.platform === 'win32' }, async () => {
  const root = tree(['Root 8\\28.docx', 'Back\\slash/.library', 'Back\\slash/b.docx', 'Real/c.docx', 'target.docx']);
  fs.symlinkSync(path.join(root, 'target.docx'), path.join(root, 'link.docx'));
  fs.symlinkSync(path.join(root, 'Real'), path.join(root, 'Linked'));
  const markers = await L.collect(root, L.validate(L.DEFAULT_LAYOUT));
  assert.deepEqual(markers.map((d) => d.relative).sort(), ['Back\\slash/b.docx', 'Root 8\\28.docx', 'link.docx', 'target.docx']);
  const levels = await L.collect(root, LAYOUTS.S);
  // A linked folder is not gone into (as os.walk), a linked file is read
  assert.deepEqual(levels.map((d) => d.relative).sort(),
    ['Back\\slash/b.docx', 'Real/c.docx', 'Root 8\\28.docx', 'link.docx', 'target.docx']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('collect: a broken link and a pipe are not documents, as the indexer', { skip: process.platform === 'win32' }, async () => {
  const root = tree(['Real/c.docx', 'Broken/b.docx']);
  fs.symlinkSync(path.join(root, 'gone.docx'), path.join(root, 'Real', 'broken.docx'));
  fs.symlinkSync(path.join(root, 'gone.library'), path.join(root, 'Broken', '.library'));
  require('node:child_process').execFileSync('mkfifo', [path.join(root, 'Real', 'fifo.docx')]);
  const levels = await L.collect(root, LAYOUTS.S);
  assert.deepEqual(levels.map((d) => d.relative).sort(), ['Broken/b.docx', 'Real/c.docx']);
  const markers = await L.collect(root, L.validate(L.DEFAULT_LAYOUT));
  assert.deepEqual(markers.map((d) => d.relative), []);
  fs.rmSync(root, { recursive: true, force: true });
});
