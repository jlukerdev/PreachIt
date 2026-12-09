'use strict';

// The library layout channels (src/main/db/queries/layout.js). layout:diff
// must say exactly what the indexer's --reapply-layout then does: each case
// diffs a copy of a library the indexer built (tests/fixtures/
// make_layout_library.py), runs --reapply-layout on the copy, and compares.
// Skipped when Python (with python-docx) or better-sqlite3 is unavailable.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ROOT, INDEXER_DIR, buildDatabase, findPython } = require('./helpers/python_db');

const APP = path.join(ROOT, 'src/Application/App/electron');

let DatabaseService = null;
let Q = null;
let loadError = null;
try {
  require(path.join(APP, 'node_modules/better-sqlite3'))(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
  Q = require(path.join(APP, 'src/main/db/queries'));
} catch (error) {
  loadError = `better-sqlite3 unavailable under this Node: ${error.message.split('\n')[0]}`;
}

const built = DatabaseService
  ? buildDatabase([path.join(ROOT, 'tests/fixtures/make_layout_library.py')])
  : { dbPath: null, reason: loadError, cleanup: () => {} };
const skip = built.reason || false;
const docs = built.dbPath ? path.join(path.dirname(built.dbPath), 'docs') : null;
test.after(() => built.cleanup());

const LYS = {
  version: 1, mode: 'levels', levels: ['location', 'year', 'series'], notSeries: ['Grace Church/2019/Misc'],
  seriesName: 'folderWithYear', filename: { date: 'YMD', title: true },
};

async function open(file) {
  const svc = new DatabaseService(file, docs);
  const log = console.log;
  console.log = () => {};
  try {
    await svc.open();
  } finally {
    console.log = log;
  }
  return svc;
}

let copies = 0;
function copy() {
  copies += 1;
  const file = path.join(path.dirname(built.dbPath), `copy-${copies}.db`);
  fs.copyFileSync(built.dbPath, file);
  return file;
}

/** The indexer's --reapply-layout on a database: its summary event's data. */
function reapply(file, layout) {
  const options = { sermonFolder: docs, databaseLocation: file, reapplyLayout: true };
  if (layout) options.libraryLayout = layout;
  const result = spawnSync(findPython(), [path.join(INDEXER_DIR, 'sermon_indexer.py'), JSON.stringify(options)], {
    cwd: INDEXER_DIR, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ANTHROPIC_API_KEY: '' },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const events = result.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
  return events.find((e) => e.type === 'reapply-layout').data;
}

const SUMMARY = ['sermons', 'changed', 'fields', 'seriesCreated', 'seriesRenamed', 'seriesRemoved', 'notInLayout'];
const COLUMNS = { order: 'series_order', date: 'preached_date', location: 'preached_location', year: 'preached_year', title: 'title' };

const CASES = [
  ['levels: location > year > series, dates and titles from names', LYS],
  ['levels: series names without the year', { ...LYS, seriesName: 'folder' }],
  ['levels: no series level (every series removed)', { version: 1, mode: 'levels', levels: ['location', 'year'], filename: { date: 'YMD', title: true } }],
  ['levels: Misc is a series too, no dates', { version: 1, mode: 'levels', levels: ['group', 'group', 'series'] }],
  ['markers, the layout it was indexed under', null],
  ['markers with dates from names', { version: 1, mode: 'markers', filename: { date: 'YMD', title: false } }],
];

for (const [name, layout] of CASES) {
  test(`layout:diff says what --reapply-layout does: ${name}`, { skip }, async () => {
    const file = copy();
    let svc = await open(file);
    const diff = await Q.IPC_HANDLERS['layout:diff'](svc, layout ?? undefined);
    svc.close();

    const summary = reapply(file, layout);
    for (const key of SUMMARY) assert.deepEqual(diff[key], summary[key], key);

    svc = await open(file);
    try {
      const rows = new Map(svc.queryAll(`
        SELECT s.*, se.name AS series_name FROM sermons s LEFT JOIN series se ON se.id = s.series_id`).map((r) => [r.id, r]));
      assert.ok(diff.changes.length > 0 || summary.changed === 0);
      for (const change of diff.changes) {
        const row = rows.get(change.id);
        for (const [field, { to }] of Object.entries(change.fields)) {
          const actual = field === 'series' ? row.series_name : row[COLUMNS[field]];
          assert.deepEqual(actual === '' ? null : actual, to === '' ? null : to, `${change.filepath}: ${field}`);
        }
      }
      // Applied: nothing left to change
      const again = await Q.IPC_HANDLERS['layout:diff'](svc, layout ?? undefined);
      assert.equal(again.changed, 0);
      assert.equal(again.seriesRenamed + again.seriesCreated + again.seriesRemoved, 0);
    } finally {
      svc.close();
    }
  });
}

test('layout:diff agrees with --reapply-layout on a year-only date stored as a number, and absolute paths', { skip }, async () => {
  const file = copy();
  let svc = await open(file);
  const [first, second] = svc.queryAll('SELECT id FROM sermons ORDER BY id LIMIT 2');
  svc.run('UPDATE sermons SET preached_date = 2019, additional_metadata = NULL WHERE id = ?', [first.id]);
  svc.run("UPDATE sermons SET filepath = '/old/machine/' || ? || '/' || filepath WHERE id = ?", [path.basename(docs), second.id]);
  const diff = await Q.IPC_HANDLERS['layout:diff'](svc, LYS);
  svc.close();
  const summary = reapply(file, LYS);
  for (const key of SUMMARY) assert.deepEqual(diff[key], summary[key], key);
  svc = await open(file);
  try {
    const again = await Q.IPC_HANDLERS['layout:diff'](svc, LYS);
    assert.equal(again.changed, 0);
    assert.equal(again.notInLayout, diff.notInLayout);
  } finally {
    svc.close();
  }
});

test('sermons:detail says where the date, location and title came from (preachedSource)', { skip }, async () => {
  const file = copy();
  let svc = await open(file);
  const id = svc.queryOne("SELECT id FROM sermons WHERE filename = '2019-03-04 Romans 1.docx'").id;
  // Indexed in markers mode: everything from the document
  assert.deepEqual((await Q.IPC_HANDLERS['sermons:detail'](svc, id)).preachedSource,
    { date: 'document', location: 'document', year: 'document', title: 'document' });
  // Indexed before folder layouts: nothing to say
  svc.run("UPDATE sermons SET additional_metadata = json_remove(additional_metadata, '$.preached_source') WHERE id = ?", [id]);
  assert.equal((await Q.IPC_HANDLERS['sermons:detail'](svc, id)).preachedSource, null);
  svc.close();
  reapply(file, LYS);
  svc = await open(file);
  try {
    const detail = await Q.IPC_HANDLERS['sermons:detail'](svc, id);
    assert.deepEqual(detail.preachedSource, { date: 'filename', location: 'folder', year: 'filename', title: 'document' });
  } finally {
    svc.close();
  }
});

test('layout:diff marks a change the user\'s edit hides, and gives series names', { skip }, async () => {
  const svc = await open(built.dbPath);
  try {
    const diff = await Q.IPC_HANDLERS['layout:diff'](svc, LYS);
    const romans2 = diff.changes.find((c) => c.filepath.endsWith('2019-03-11 Romans 2.docx'));
    assert.deepEqual(romans2.fields.title, { from: '', to: 'Romans 2', edited: true });
    // Its series is kept (same folder) and renamed
    assert.equal(romans2.fields.series, undefined);
    assert.deepEqual(diff.series.renamed.map((s) => s.to).sort(), ['Advent (2020)', 'Romans (2019)', 'Romans (2020)']);
    // Advent has no part numbers: date order, by the dates shown (29 Nov is edited to 20 Dec)
    const hope = diff.changes.find((c) => c.filepath.endsWith('2020-11-29 Hope.docx'));
    assert.deepEqual(hope.fields.order, { from: 2020, to: 2, edited: false });
    assert.deepEqual(hope.fields.date, { from: null, to: '2020-11-29', edited: true });
    // The Misc folder isn't a series (notSeries), and Claude's date gives way to the name's
    const romans1 = diff.changes.find((c) => c.filepath.endsWith('2019-03-04 Romans 1.docx'));
    assert.deepEqual(romans1.fields.date, { from: '2018-01-01', to: '2019-03-04', edited: false });
    assert.equal(diff.seriesCreated, 0);
  } finally {
    svc.close();
  }
});

test('layout:get and layout:save: the default, then a saved layout; refused for sermons under another one', { skip }, async () => {
  const file = copy();
  const svc = await open(file);
  try {
    const W = Q.WRITE_HANDLERS;
    let info = Q.IPC_HANDLERS['layout:get'](svc);
    assert.deepEqual([info.saved, info.layout.mode, info.error], [false, 'markers', null]);
    // The same layout the sermons were indexed under is fine; another one isn't
    assert.equal(W['layout:save'](svc, info.layout).mode, 'markers');
    assert.throws(() => W['layout:save'](svc, LYS), /already has sermons/);
    assert.throws(() => W['layout:save'](svc, { version: 9 }), /Unsupported layout version/);
    svc.run('DELETE FROM sermons');
    const saved = W['layout:save'](svc, LYS);
    info = Q.IPC_HANDLERS['layout:get'](svc);
    assert.deepEqual(info, { layout: saved, saved: true, error: null });
    svc.run("UPDATE index_metadata SET value = '{nope' WHERE key = 'library_layout'");
    info = Q.IPC_HANDLERS['layout:get'](svc);
    assert.equal(info.layout, null);
    assert.match(info.error, /not valid JSON/);
  } finally {
    svc.close();
  }
});

test('layout:suggest and layout:preview read a folder, with no database', { skip }, async () => {
  const h = Q.IPC_HANDLERS;
  const suggestion = await h['layout:suggest'](null, docs);
  // Series markers are there: markers mode, with the levels worked out for a switch
  assert.equal(suggestion.layout.mode, 'markers');
  assert.deepEqual(suggestion.layout.levels, ['location', 'year', 'series']);
  assert.equal(suggestion.dateOrder, 'YMD');
  assert.equal(suggestion.documents, 10);
  // Examples: the series folders (depth 3) first, one each in turn, then the other depths
  assert.deepEqual(suggestion.examples.slice(0, 3).map((p) => p.split('/').length), [4, 4, 4]);
  assert.equal(new Set(suggestion.examples.slice(0, 3).map((p) => p.split('/').slice(0, 3).join('/'))).size, 3);
  assert.ok(suggestion.examples.includes('Welcome.docx'));
  assert.equal(new Set(suggestion.examples).size, suggestion.examples.length);

  const preview = await h['layout:preview'](null, docs, LYS, { sample: 3 });
  assert.deepEqual([preview.documents, preview.indexed, preview.notIndexed], [10, 10, 0]);
  assert.equal(preview.rows.length, 3);
  assert.deepEqual(preview.fields.date, {
    asked: true, matched: 6, unmatched: 4,
    unmatchedFiles: ['Welcome.docx', 'Grace Church/2019/Easter.docx', 'Hope Chapel/2020/Romans/Part 1 - Called.docx',
      'Hope Chapel/2020/Romans/Part 2 - Justified.docx'],
  });
  assert.equal(preview.fields.location.asked, true);
  assert.deepEqual(preview.series.map((s) => [s.folder, s.name, s.documents, s.excluded]), [
    ['Grace Church/2019/Misc', 'Misc (2019)', 1, true],
    ['Grace Church/2019/Romans', 'Romans (2019)', 3, false],
    ['Hope Chapel/2020/Advent', 'Advent (2020)', 2, false],
    ['Hope Chapel/2020/Romans', 'Romans (2020)', 2, false],
  ]);
  assert.equal(preview.seriesCount, 3);
  // Order is looked for in a series' documents only: the dated Advent and Romans ones have no number
  assert.equal(preview.fields.order.unmatched, 5);

  const markers = await h['layout:preview'](null, docs, { version: 1 });
  assert.deepEqual([markers.indexed, markers.notIndexed], [8, 2]);
  assert.deepEqual(markers.notIndexedFiles.sort(), ['Grace Church/2019/Easter.docx', 'Grace Church/2019/Misc/2019-06-02 Guest Sunday.docx']);
  assert.equal(markers.fields.date.asked, false);
  assert.deepEqual(markers.fields.date.unmatchedFiles, []);

  await assert.rejects(() => h['layout:preview'](null, 'relative/path', LYS), /Not a full path/);
  await assert.rejects(() => h['layout:suggest'](null, path.join(os.tmpdir(), 'preachit-no-such-folder')), /Folder not found/);
  await assert.rejects(() => h['layout:preview'](null, docs, { version: 1, mode: 'tree' }), /Unknown layout mode/);
  // Results cross IPC by structured clone: plain data only
  assert.deepEqual(structuredClone(preview), preview);
});

test('exampleDocuments: the main depth first, leaving room for the other depths', { skip }, () => {
  const { exampleDocuments } = require(path.join(APP, 'src/main/db/queries/layout.js'));
  const paths = [
    ...Array.from({ length: 40 }, (_, i) => `2019/Series ${i}/a.docx`),
    ...Array.from({ length: 5 }, (_, i) => `2019/loose ${i}.docx`),
    'root.docx',
  ];
  const examples = exampleDocuments(paths);
  assert.equal(examples.length, 18); // 16 series folders, one from each other depth
  assert.equal(examples.filter((p) => p.split('/').length === 3).length, 16);
  assert.ok(examples.includes('2019/loose 0.docx') && examples.includes('root.docx'));
});
