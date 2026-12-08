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
const DATA = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/layout_cases.json'), 'utf8'));
const LAYOUTS = Object.fromEntries(Object.entries(DATA.layouts).map(([name, l]) => [name, L.validate(l)]));
const DEFAULTS = {
  indexed: true, series: null, location: null, year: null, date: null, title: null, order: null, warnings: [],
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
