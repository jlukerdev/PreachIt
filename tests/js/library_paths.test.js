'use strict';

// src/main/library/paths.js: where a sermon goes in a managed library, and
// names that work on Windows, macOS and OneDrive.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const MAIN = path.resolve(__dirname, '../../src/Application/App/electron/src/main');
const { planSermon, cleanName, MAX_NAME } = require(path.join(MAIN, 'library/paths.js'));
const { resolve } = require(path.join(MAIN, 'library-layout.js'));

/** list() over a set of paths */
const library = (...paths) => (folder) => {
  const names = new Set();
  for (const p of paths) {
    if (folder === '' || p.startsWith(`${folder}/`)) names.add(p.slice(folder ? folder.length + 1 : 0).split('/')[0]);
  }
  return [...names];
};
const EMPTY = library();
const plan = (sermon, list = EMPTY, options) => planSermon({ document: 'x.docx', year: 2025, ...sermon }, list, options);

test('cleanName: characters, ends and names that Windows or OneDrive refuse', () => {
  const cases = [
    ['Grace: Part 2', 'Grace - Part 2'],
    ['Genesis 1:1', 'Genesis 1-1'],
    ['Who Am I?', 'Who Am I'],
    ['Yes/No\\Maybe|So', 'Yes-No-Maybe-So'],
    ['"Go" <now>*', "'Go' now"],
    ['  Trailing dots... ', 'Trailing dots'],
    ['.hidden', 'hidden'],
    ['~$lock', 'lock'],
    ['Tab\tand\nline', 'Tab and line'],
    ['CON', '_CON'],
    ['nul.txt', '_nul.txt'],
    ['Com1', '_Com1'],
    ['Console', 'Console'],
    ['Cafe\u0301', 'Caf\u00e9'],
    ['???', ''],
    ['/', ''],
    ['', ''],
    [null, ''],
  ];
  for (const [text, expected] of cases) assert.equal(cleanName(text), expected, JSON.stringify(text));
});

test('cleanName: long names are cut at a word and never through a character', () => {
  const long = cleanName('Blessed are the poor in spirit '.repeat(6));
  assert.ok(long.length <= MAX_NAME && long.length > MAX_NAME * 0.6);
  assert.ok('Blessed are the poor in spirit '.repeat(6).startsWith(`${long} `));
  const emoji = cleanName('👨‍👩‍👧'.repeat(40));
  assert.ok(emoji.length <= MAX_NAME);
  assert.equal(emoji.replaceAll('👨‍👩‍👧', ''), '');
});

test('every position in the structure', () => {
  assert.equal(plan({ title: 'Grace' }).document, '2025/Grace.docx');
  assert.deepEqual(plan({ title: 'Grace', extras: ['Slides.pptx'] }), {
    folder: '2025/Grace', document: '2025/Grace/Grace.docx', extras: [{ source: 'Slides.pptx', path: '2025/Grace/Slides.pptx' }],
    seriesFolder: null, renamed: false,
  });
  const inNew = plan({ title: 'Part 1', series: { name: 'Easter: Hope' } });
  assert.equal(inNew.document, '2025/Series/Easter - Hope/Part 1.docx');
  assert.equal(inNew.seriesFolder, '2025/Series/Easter - Hope');
  // An existing series keeps its folder, whatever year the sermon is in
  assert.equal(plan({ title: 'Part 9', year: 2026, series: { folder: '2025/Series/Ephesians' } }).document, '2025/Series/Ephesians/Part 9.docx');
  // What is planned is what the layout reads
  for (const p of [plan({ title: 'Grace' }), inNew, plan({ title: 'A', extras: ['b.pdf'], series: { name: 'S' } })]) {
    assert.equal(resolve(p.document, { version: 1, mode: 'managed' }).indexed, true);
  }
});

test('never a path that is taken, in any case or accent form', () => {
  const list = library('2025/grace.docx', '2025/Grace (2)/Grace (2).docx', '2025/Cafe\u0301.docx', '2025/Hope.pdf');
  const second = plan({ title: 'Grace' }, list);
  assert.equal(second.document, '2025/Grace (3).docx');
  assert.equal(second.renamed, true);
  assert.equal(plan({ title: 'Café' }, list).document, '2025/Café (2).docx');
  assert.equal(plan({ title: 'Hope' }, list).document, '2025/Hope.docx');
  // A sermon can't get a folder called Series, now or when it has extras
  assert.equal(plan({ title: 'series' }).document, '2025/series (2).docx');
  assert.equal(plan({ title: 'Series', series: { name: 'Series' } }).document, '2025/Series/Series/Series.docx');
  // A cut name leaves room for the number
  const long = 'x'.repeat(200);
  const first = plan({ title: long }).document;
  assert.ok(plan({ title: long }, library(first)).document.length <= first.length);
});

test('a new series with a name the year has is refused; the Series folder is used as it is on disk', () => {
  const list = library('2025/series/Easter/a.docx');
  assert.throws(() => plan({ title: 'a', series: { name: 'EASTER' } }, list), /already has a series called Easter/);
  assert.equal(plan({ title: 'a', series: { name: 'Lent' } }, list).document, '2025/series/Lent/a.docx');
});

test('extras keep their names and folders, different from each other and from the sermon', () => {
  const { extras } = plan({
    title: 'Grace',
    extras: ['grace.docx', 'Notes?.pdf', 'Notes.pdf', 'Slides/one.png', 'Slides/ONE.png', 'Slides', 'a:/x', 'a-/x'],
  });
  const paths = extras.map((e) => e.path);
  assert.deepEqual(paths.slice(0, 5), ['2025/Grace/grace (2).docx', '2025/Grace/Notes.pdf', '2025/Grace/Notes (2).pdf',
    '2025/Grace/Slides/one.png', '2025/Grace/Slides/ONE (2).png']);
  assert.equal(new Set(paths.map((p) => p.toLowerCase())).size, paths.length);
  assert.ok(!paths.some((p) => paths.some((q) => q !== p && q.toLowerCase().startsWith(`${p.toLowerCase()}/`))));
});

test('the paths stay within what Word on Windows opens', () => {
  const rootLength = 90;
  const extra = `Slides/${'Small group questions '.repeat(5)}.pdf`;
  const { document, extras } = plan({ title: 'word '.repeat(60), extras: [extra], series: { name: 'series '.repeat(9) } }, EMPTY, { rootLength });
  assert.ok(rootLength + 1 + extras[0].path.length <= 259, String(extras[0].path.length));
  assert.ok(rootLength + 1 + document.length <= 259, String(document.length));
});

test('refused: no year, no usable title, not a sermon document, not a series folder', () => {
  assert.throws(() => plan({ title: 'Grace', year: undefined }), /needs a year/);
  assert.throws(() => plan({ title: 'Grace', year: 25 }), /needs a year/);
  assert.throws(() => plan({ title: '?' }), /title/);
  assert.throws(() => plan({ title: 'Grace', series: { name: '...' } }), /series name/);
  assert.throws(() => plan({ title: 'Grace', document: 'x.pdf' }), /Not a sermon document/);
  assert.throws(() => plan({ title: 'Grace', series: { folder: '2025/Ephesians' } }), /Not a series folder/);
});
