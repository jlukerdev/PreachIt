#!/usr/bin/env node
'use strict';

// Library layout acceptance (docs/library-layout-plan.md 7.2).
//
//   node tests/acceptance/layout.js <copy of sermon_index.db at v9> <sermon folder>
//
// 1. The real library, in markers mode: applying the stored layout again
//    (layout:diff, then --reapply-layout on the COPY) changes no sermon's
//    series, order, date, location, year or title. Never point it at the
//    original database: --reapply-layout writes to it.
// 2. A synthetic library (tests/fixtures/make_layout_library.py, in a
//    temporary folder) in levels mode, Location › Year › Series: a fresh
//    run with Claude off, and --reapply-layout over a run with Claude's
//    values, give every expected value.
//
// The sermon folder is only read. Prints each item with PASS/FAIL (CHECK for
// what only you can judge); exits 1 if any item fails.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const APP = path.join(ROOT, 'src/Application/App/electron');
const INDEXER = path.join(ROOT, 'src/Application/Indexer/sermon_indexer.py');
const DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
const Q = require(path.join(APP, 'src/main/db/queries'));
const { findPython } = require(path.join(ROOT, 'tests/js/helpers/python_db.js'));

let failed = 0;
function item(name, ok, detail, check = false) {
  if (!ok && !check) failed += 1;
  console.log(`${ok ? 'PASS ' : check ? 'CHECK' : 'FAIL '} ${name}${detail ? `\n      ${detail}` : ''}`);
}

async function openQuietly(dbPath, root) {
  const svc = new DatabaseService(dbPath, root);
  const log = console.log;
  console.log = () => {};
  try {
    await svc.open();
  } finally {
    console.log = log;
  }
  return svc;
}

const python = findPython();
function indexer(args) {
  const result = spawnSync(python, [INDEXER, ...args], {
    cwd: path.dirname(INDEXER), encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ANTHROPIC_API_KEY: '' },
  });
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}`.trim() };
}

const FIELDS = ['series', 'order', 'date', 'location', 'year', 'title'];
/** Each sermon's indexed values (not the user's edits), by stored path */
function snapshot(svc) {
  return new Map(svc.queryAll(`
    SELECT s.filepath, se.folder_path AS series, se.name AS seriesName, s.series_order AS "order",
           s.preached_date AS date, s.preached_location AS location, s.preached_year AS year, s.title
    FROM sermons s LEFT JOIN series se ON se.id = s.series_id`).map((r) => [r.filepath, r]));
}
const norm = (v) => (v === '' || v === undefined ? null : v);

// ---------------------------------------------------------------- 1. the real library, markers mode

async function realLibrary(dbPath, folder) {
  console.log(`\n== The real library (a copy): ${dbPath}\n`);
  let svc = await openQuietly(dbPath, folder);
  const version = svc.getSchemaStatus().version;
  const count = svc.queryOne('SELECT COUNT(*) AS n FROM sermons').n;
  console.log(`Schema v${version}, ${count} sermons, sermon folder ${folder}\n`);
  if (version < 9) {
    item('The copy is at schema v9', false, 'run sermon_indexer.py -d <copy> --migrate-only first');
    svc.close();
    return;
  }
  const stored = Q.IPC_HANDLERS['layout:get'](svc);
  item('No layout chosen yet: markers mode, as before', !stored.error && (stored.layout?.mode ?? 'markers') === 'markers',
    stored.error ?? `saved: ${stored.saved}, mode ${stored.layout?.mode}`);
  const years = svc.queryOne("SELECT COUNT(*) AS n FROM sermons WHERE preached_date <> '' AND preached_year IS NULL").n;
  item('Every dated sermon has its year (m0009 backfill)', years === 0, years ? `${years} dated sermons without a year` : '');

  const before = snapshot(svc);
  const diff = await Q.IPC_HANDLERS['layout:diff'](svc);
  item('layout:diff with the stored layout changes nothing', diff.changed === 0 && diff.seriesCreated + diff.seriesRenamed + diff.seriesRemoved === 0,
    `${diff.changed} of ${diff.sermons} change; series +${diff.seriesCreated} ~${diff.seriesRenamed} -${diff.seriesRemoved}; ${diff.notInLayout} not in the layout`
      + (diff.changes.length ? `; e.g. ${diff.changes.slice(0, 3).map((c) => `${c.filepath} ${JSON.stringify(c.fields)}`).join('; ')}` : ''));
  svc.close();

  const run = indexer([folder, '-d', dbPath, '--reapply-layout']);
  item('--reapply-layout runs on the copy', run.ok, run.ok ? '' : run.output.split('\n').slice(-5).join('\n      '));
  if (!run.ok) return;

  svc = await openQuietly(dbPath, folder);
  const after = snapshot(svc);
  const differ = [];
  for (const [file, row] of before) {
    const now = after.get(file);
    if (!now) {
      differ.push(`${file}: gone`);
      continue;
    }
    const fields = FIELDS.filter((f) => String(norm(row[f])) !== String(norm(now[f])));
    if (fields.length) differ.push(`${file}: ${fields.map((f) => `${f} ${row[f]} → ${now[f]}`).join(', ')}`);
  }
  item('Re-applying markers keeps every series, order, date, location, year and title', differ.length === 0 && after.size === before.size,
    differ.length ? `${differ.length} differ: ${differ.slice(0, 5).join('; ')}` : `${after.size} sermons compared`);
  svc.close();

  const suggestion = await Q.IPC_HANDLERS['layout:suggest'](null, folder);
  item('What setup would suggest for this folder', true,
    `${suggestion.layout.mode}${suggestion.layout.mode === 'levels' ? ` ${suggestion.layout.levels.join(' › ')}` : ''}, dates ${suggestion.dateOrder ?? 'none'} (${suggestion.dateMatched} of ${suggestion.documents} names)`, true);
}

// ---------------------------------------------------------------- 2. a synthetic library, levels mode

const LYS = {
  version: 1, mode: 'levels', levels: ['location', 'year', 'series'], notSeries: ['Grace Church/2019/Misc'],
  seriesName: 'folder', filename: { date: 'YMD', title: true },
};

// [file, series folder, order, date, location, year, title]: Claude off.
// "Romans 1" is no part number (only Part/Week/Session/Message N or a
// leading number are), so the Grace Church series is in date order too.
const FROM_PATH = [
  ['Welcome.docx', null, null, null, null, null, 'Welcome'],
  ['Grace Church/2019/Romans/2019-02-25 Romans Intro.docx', 'Grace Church/2019/Romans', 1, '2019-02-25', 'Grace Church', 2019, 'Romans Intro'],
  ['Grace Church/2019/Romans/2019-03-04 Romans 1.docx', 'Grace Church/2019/Romans', 2, '2019-03-04', 'Grace Church', 2019, 'Romans 1'],
  ['Grace Church/2019/Romans/2019-03-11 Romans 2.docx', 'Grace Church/2019/Romans', 3, '2019-03-11', 'Grace Church', 2019, 'Romans 2'],
  ['Grace Church/2019/Easter.docx', null, null, null, 'Grace Church', 2019, 'Easter'],
  ['Grace Church/2019/Misc/2019-06-02 Guest Sunday.docx', null, null, '2019-06-02', 'Grace Church', 2019, 'Guest Sunday'],
  ['Hope Chapel/2020/Romans/Part 1 - Called.docx', 'Hope Chapel/2020/Romans', 1, null, 'Hope Chapel', 2020, 'Part 1 - Called'],
  ['Hope Chapel/2020/Romans/Part 2 - Justified.docx', 'Hope Chapel/2020/Romans', 2, null, 'Hope Chapel', 2020, 'Part 2 - Justified'],
  ['Hope Chapel/2020/Advent/2020-11-29 Hope.docx', 'Hope Chapel/2020/Advent', 1, '2020-11-29', 'Hope Chapel', 2020, 'Hope'],
  ['Hope Chapel/2020/Advent/2020-12-06 Peace.docx', 'Hope Chapel/2020/Advent', 2, '2020-12-06', 'Hope Chapel', 2020, 'Peace'],
];
// What differs once Claude's values are there (make_layout_library.py): the
// file system still wins, Claude fills the gaps and gives the titles it read.
// The date order follows the dates shown: Hope's was edited to 2020-12-20.
const WITH_CLAUDE = {
  'Welcome.docx': { date: '2017-09-10', location: 'Hope Chapel', year: 2017, title: 'Welcome Home' },
  'Grace Church/2019/Romans/2019-03-04 Romans 1.docx': { title: 'Called to Belong' },
  'Hope Chapel/2020/Advent/2020-11-29 Hope.docx': { order: 2 },
  'Hope Chapel/2020/Advent/2020-12-06 Peace.docx': { order: 1 },
};
// Indexed in markers mode, so never read: re-applying a layout changes the
// sermons there are, it doesn't add documents (the next index run does)
const NOT_MARKED = ['Grace Church/2019/Easter.docx', 'Grace Church/2019/Misc/2019-06-02 Guest Sunday.docx'];

function check(label, rows, expected, absent = []) {
  const wrong = [];
  for (const [file, series, order, date, location, year, title] of FROM_PATH) {
    if (absent.includes(file)) {
      if (rows.has(file)) wrong.push(`${file}: indexed, expected not`);
      continue;
    }
    const want = { series, order, date, location, year, title, ...(expected[file] ?? {}) };
    const row = rows.get(file);
    if (!row) {
      wrong.push(`${file}: not indexed`);
      continue;
    }
    const fields = FIELDS.filter((f) => norm(row[f]) !== norm(want[f]));
    if (fields.length) wrong.push(`${file}: ${fields.map((f) => `${f} ${JSON.stringify(row[f])}, expected ${JSON.stringify(want[f])}`).join(', ')}`);
  }
  item(label, wrong.length === 0 && rows.size === FROM_PATH.length - absent.length,
    wrong.length ? wrong.join('\n      ') : `${rows.size} sermons, every value as expected`);
}

async function syntheticLibrary() {
  console.log('\n== A synthetic library, Location › Year › Series\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-layout-acceptance-'));
  try {
    const dbPath = path.join(dir, 'sermon_index.db');
    const docs = path.join(dir, 'docs');
    const made = spawnSync(python, [path.join(ROOT, 'tests/fixtures/make_layout_library.py'), dbPath], { encoding: 'utf8' });
    if (made.status !== 0) {
      item('The synthetic library is built', false, `${made.stdout}${made.stderr}`.trim().split('\n').slice(-3).join('\n      '));
      return;
    }
    const layoutFile = path.join(dir, 'layout.json');
    fs.writeFileSync(layoutFile, JSON.stringify(LYS));

    // A fresh run with Claude off
    const fresh = path.join(dir, 'fresh.db');
    const run = indexer([docs, '-d', fresh, '--layout', layoutFile]);
    item('A first run with the layout, Claude off', run.ok, run.ok ? '' : run.output.split('\n').slice(-5).join('\n      '));
    if (run.ok) {
      const svc = await openQuietly(fresh, docs);
      check('Claude off: series, order, date, location, year and title from the path', snapshot(svc), {});
      const stored = Q.IPC_HANDLERS['layout:get'](svc);
      item('The run stored the layout', stored.saved && JSON.stringify(stored.layout) === JSON.stringify(LYS));
      svc.close();
    }

    // Indexed in markers mode with Claude's values, then the layout applied
    let svc = await openQuietly(dbPath, docs);
    const diff = await Q.IPC_HANDLERS['layout:diff'](svc, LYS);
    svc.close();
    const reapply = indexer([docs, '-d', dbPath, '--reapply-layout', '--layout', layoutFile]);
    item('--reapply-layout with the layout', reapply.ok, reapply.ok ? '' : reapply.output.split('\n').slice(-5).join('\n      '));
    if (!reapply.ok) return;
    svc = await openQuietly(dbPath, docs);
    check('With Claude: the file system wins, Claude fills the gaps', snapshot(svc), WITH_CLAUDE, NOT_MARKED);
    const again = await Q.IPC_HANDLERS['layout:diff'](svc, LYS);
    item('layout:diff predicted it: nothing is left to change', again.changed === 0 && diff.changed > 0,
      `${diff.changed} changes predicted, ${again.changed} left`);
    // Edits still show on top
    const edited = svc.queryOne("SELECT title FROM v_sermons WHERE filename = '2019-03-11 Romans 2.docx'");
    item('A title the user edited still shows', edited?.title === 'Mine', `shows ${JSON.stringify(edited?.title)}`);
    svc.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const [dbPath, folder] = process.argv.slice(2);
  if (!python) {
    console.error('No Python found: set PREACHIT_PYTHON, or create the repo .venv');
    process.exit(2);
  }
  if (dbPath && folder) await realLibrary(path.resolve(dbPath), path.resolve(folder));
  else console.log('No database copy and sermon folder given: only the synthetic library is checked.\n'
    + 'usage: node tests/acceptance/layout.js <copy of sermon_index.db at v9> <sermon folder>');
  await syntheticLibrary();
  console.log(failed ? `\n${failed} item(s) failed` : '\nAll items passed');
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
