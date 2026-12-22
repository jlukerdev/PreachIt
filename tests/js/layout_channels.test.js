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
  ['managed, once the documents are in its structure', { version: 1, mode: 'managed' }, toManaged],
];

/** The stored paths as if the documents had been put in the managed structure (one is left outside it, one in the inbox). */
function toManaged(svc) {
  const move = (from, to) => svc.run('UPDATE sermons SET filepath = ? WHERE filepath = ?', [to, from]);
  move('Welcome.docx', 'Inbox/Welcome.docx');
  move('Hope Chapel/2020/Advent/2020-12-06 Peace.docx', '2020/Series/Advent/2020-12-06 Peace/2020-12-06 Peace.docx');
  move('Hope Chapel/2020/Advent/2020-11-29 Hope.docx', '2020/Series/Advent/2020-11-29 Hope.docx');
  for (const name of ['Part 1 - Called', 'Part 2 - Justified']) {
    move(`Hope Chapel/2020/Romans/${name}.docx`, `2020/Series/Romans/${name}.docx`);
  }
  for (const name of ['2019-03-04 Romans 1', '2019-03-11 Romans 2', '2019-02-25 Romans Intro']) {
    move(`Grace Church/2019/Romans/${name}.docx`, `2019/Series/Romans/${name}.docx`);
  }
  // Series are ordered by the documents that are there: all of these but one
  for (const { filepath } of svc.queryAll("SELECT filepath FROM sermons WHERE filepath LIKE '20%' AND filepath NOT LIKE '%Romans 2.docx'")) {
    fs.mkdirSync(path.dirname(path.join(docs, filepath)), { recursive: true });
    fs.writeFileSync(path.join(docs, filepath), '');
  }
}

for (const [name, layout, prepare] of CASES) {
  test(`layout:diff says what --reapply-layout does: ${name}`, { skip }, async (t) => {
    // Only the managed case writes these year folders
    t.after(() => ['2019', '2020'].forEach((year) => fs.rmSync(path.join(docs, year), { recursive: true, force: true })));
    const file = copy();
    let svc = await open(file);
    if (prepare) prepare(svc);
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

test('two series with one name in a managed library are told apart by year', { skip }, async () => {
  const file = copy();
  const svc = await open(file);
  try {
    svc.run("UPDATE series SET name = 'Journey', folder_path = '2019/Series/Romans' WHERE folder_path = 'Grace Church/2019/Romans'");
    svc.run("UPDATE series SET name = 'journey', folder_path = '2020/series/romans' WHERE folder_path = 'Hope Chapel/2020/Romans'");
    svc.run("UPDATE series SET name = 'Advent', folder_path = '2020/Series/Advent' WHERE folder_path = 'Hope Chapel/2020/Advent'");
    const series = Q.listSeries(svc);
    assert.deepEqual(series.map((s) => [s.name, s.year]), [['Advent', 2020], ['Journey (2019)', 2019], ['journey (2020)', 2020]]);
    // The same name wherever a series is named
    const rows = Q.listSermons(svc, { filters: { seriesId: series[1].id } });
    assert.ok(rows.length && rows.every((r) => r.seriesName === 'Journey (2019)'));
    assert.equal(Q.getSermonDetail(svc, rows[0].id).series.name, 'Journey (2019)');
    const found = Q.searchUnified(svc, { q: 'journey' });
    assert.deepEqual(found.entities.series.map((s) => s.name).sort(), ['Journey (2019)', 'journey (2020)']);
    // Its own name is still an exact match, ahead of bigger series that only contain it
    assert.deepEqual(Q.searchUnified(svc, { q: 'advent' }).entities.series.map((s) => s.name), ['Advent']);
    svc.run("UPDATE series SET name = 'Journey Home' WHERE name = 'Advent'");
    svc.run("UPDATE sermons SET series_id = (SELECT id FROM series WHERE name = 'Journey Home') WHERE series_id IS NULL");
    assert.equal(Q.searchUnified(svc, { q: 'journey' }).entities.series.at(-1).name, 'Journey Home');
    svc.run("UPDATE series SET name = 'Advent' WHERE name = 'Journey Home'");
    const { facets } = Q.searchUnified(svc, { q: 'text' });
    assert.deepEqual(facets.series.map((s) => s.name).sort(), ['Advent', 'Journey (2019)', 'journey (2020)']);
    // One left with no sermons (its documents moved) doesn't count
    const [empty] = svc.queryAll("SELECT id FROM series WHERE folder_path = '2020/series/romans'");
    const moved = svc.queryAll('SELECT id FROM sermons WHERE series_id = ?', [empty.id]);
    svc.run('UPDATE sermons SET series_id = NULL WHERE series_id = ?', [empty.id]);
    assert.deepEqual(Q.listSeries(svc).map((s) => s.name), ['Advent', 'Journey']);
    for (const { id } of moved) svc.run('UPDATE sermons SET series_id = ? WHERE id = ?', [empty.id, id]);
    // Outside the managed structure a repeated name is left as it is
    svc.run("UPDATE series SET folder_path = 'Grace/2019/Romans' WHERE folder_path = '2019/Series/Romans'");
    assert.deepEqual(Q.listSeries(svc).map((s) => [s.name, s.year]), [['Advent', 2020], ['Journey', null], ['journey (2020)', 2020]]);
  } finally {
    svc.close();
  }
});

test('an edited date puts a managed series back in order', { skip }, async () => {
  const file = copy();
  const svc = await open(file);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-order-'));
  try {
    toManaged(svc);
    svc.setRootFolder(root);
    const id = (name) => svc.queryOne('SELECT id FROM sermons WHERE filename = ?', [name]).id;
    const order = (name) => svc.queryOne('SELECT series_order FROM sermons WHERE id = ?', [id(name)]).series_order;
    const [hope, peace] = ['2020-11-29 Hope.docx', '2020-12-06 Peace.docx'];
    for (const row of svc.queryAll('SELECT filepath FROM sermons')) {
      fs.mkdirSync(path.dirname(path.join(root, row.filepath)), { recursive: true });
      fs.writeFileSync(path.join(root, row.filepath), '');
    }
    svc.run('UPDATE sermons SET series_order = 7 WHERE id IN (?, ?)', [id(hope), id(peace)]);
    const update = (name, preachedDate) => Q.WRITE_HANDLERS['sermons:update'](svc, id(name), { preachedDate });
    // Another layout: untouched
    update(hope, '2020-11-29');
    assert.deepEqual([order(hope), order(peace)], [7, 7]);
    svc.run("INSERT OR REPLACE INTO index_metadata (key, value) VALUES ('library_layout', ?)", [JSON.stringify({ version: 1, mode: 'managed' })]);
    const detail = update(hope, '2020-12-20');
    assert.deepEqual([order(hope), order(peace)], [2, 1]);
    assert.deepEqual([detail.series.position, detail.series.count], [2, 2]);
    update(hope, '2020-11-29');
    assert.deepEqual([order(hope), order(peace)], [1, 2]);
    update(peace, '2020-01-01');
    assert.deepEqual([order(hope), order(peace)], [2, 1]);
    Q.WRITE_HANDLERS['sermons:revert'](svc, id(peace), 'preachedDate');
    assert.deepEqual([order(hope), order(peace)], [1, 2]);
    // A document replaced as its folder's sermon doesn't count
    const own = path.join(root, '2020/Series/Advent/2020-12-06 Peace');
    fs.writeFileSync(path.join(own, 'Old.docx'), '');
    svc.run(`INSERT INTO sermons (filename, filepath, file_hash, series_id, series_order, preached_date)
      SELECT 'Old.docx', '2020/Series/Advent/2020-12-06 Peace/Old.docx', 'x', series_id, 9, '2019-01-01' FROM sermons WHERE id = ?`, [id(peace)]);
    update(peace, '2020-12-07');
    assert.deepEqual([order('Old.docx'), order(hope), order(peace)], [9, 1, 2]);
    // Nor does one too deep to be a sermon; and a folder that can't be read doesn't stop the edit
    svc.run("UPDATE sermons SET filename = 'Deep.docx', filepath = '2020/Series/Advent/X/Y/Deep.docx' WHERE filename = 'Old.docx'");
    fs.mkdirSync(path.join(root, '2020/Series/Advent/X/Y'), { recursive: true });
    fs.writeFileSync(path.join(root, '2020/Series/Advent/X/Y/Deep.docx'), '');
    update(peace, '2020-01-01');
    assert.deepEqual([order('Deep.docx'), order(hope), order(peace)], [9, 2, 1]);
    const { readdirSync } = fs;
    fs.readdirSync = () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
    try {
      assert.equal(update(hope, '2020-12-01').preachedDate, '2020-12-01');
    } finally {
      fs.readdirSync = readdirSync;
    }
    // A sermon whose document is gone keeps its place
    fs.rmSync(path.join(root, '2020/Series/Advent/2020-11-29 Hope.docx'));
    update(peace, '2020-12-07');
    assert.deepEqual([order(hope), order(peace)], [1, 1]);
  } finally {
    svc.close();
    fs.rmSync(root, { recursive: true, force: true });
    ['2019', '2020'].forEach((year) => fs.rmSync(path.join(docs, year), { recursive: true, force: true }));
  }
});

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
