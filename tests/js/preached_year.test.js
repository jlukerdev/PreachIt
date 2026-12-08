'use strict';

// A sermon with a year but no date (schema v9 preached_year; from a year
// folder, docs/library-layout-plan.md): it counts in its year, sorts after
// that year's dated sermons, and is not "undated". Uses the query fixture
// (tests/fixtures/make_query_db.py) with two changes made here:
//   sermon 10: no date, year 2019 (in the Holidays: Easter series with 6 and 7)
//   sermon 5:  no date and no year (undated)

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ROOT, buildDatabase } = require('./helpers/python_db');
const { checkCountsMatchClicks } = require('./helpers/invariants');

const APP = path.join(ROOT, 'src/Application/App/electron');

let DatabaseService = null;
let Q = null;
let Sqlite = null;
let loadError = null;
try {
  Sqlite = require(path.join(APP, 'node_modules/better-sqlite3'));
  Sqlite(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
  Q = require(path.join(APP, 'src/main/db/queries'));
} catch (error) {
  loadError = `better-sqlite3 unavailable under this Node: ${error.message.split('\n')[0]}`;
}

const built = DatabaseService
  ? buildDatabase([path.join(ROOT, 'tests/fixtures/make_query_db.py')])
  : { dbPath: null, reason: loadError, cleanup: () => {} };
const skip = built.reason || false;

let db = null;
test.before(async () => {
  if (skip) return;
  const raw = new Sqlite(built.dbPath);
  const easter = raw.prepare("SELECT id FROM series WHERE name = 'Holidays: Easter'").get().id;
  raw.prepare('UPDATE sermons SET preached_date = NULL, preached_year = 2019, series_id = ? WHERE id = 10').run(easter);
  raw.prepare('UPDATE sermons SET preached_date = NULL, preached_year = NULL WHERE id = 5').run();
  raw.close();
  db = new DatabaseService(built.dbPath, '/library');
  const log = console.log;
  console.log = () => {};
  try {
    await db.open();
  } finally {
    console.log = log;
  }
});
test.after(() => {
  if (db) db.close();
  built.cleanup();
});

const ids = (rows) => rows.map((r) => r.id);
const list = (filters, sort) => ids(Q.listSermons(db, { filters, sort }));

test('a year-only sermon counts in its year and is not undated', { skip }, () => {
  assert.deepEqual(list({ year: 2019 }), [10, 7]);
  assert.deepEqual(list({ undated: true }), [5]);
  const row = Q.listSermons(db).find((r) => r.id === 10);
  assert.equal(row.preachedDate, null);
  assert.equal(row.year, 2019);
});

test('sorted by date, a year-only sermon comes after its year\'s dated sermons', { skip }, () => {
  assert.deepEqual(list({}, 'oldest'), [8, 7, 10, 6, 3, 2, 1, 9, 5]);
  assert.deepEqual(list({}, 'newest'), [9, 1, 2, 3, 6, 10, 7, 8, 5]);
  // In its series: by order (none), then by date
  const detail = Q.getSermonDetail(db, 6);
  assert.deepEqual(detail.series.sermons.map((m) => [m.id, m.year]), [[7, 2019], [10, 2019], [6, 2020]]);
});

test('a date range takes in a year-only sermon whose year it covers', { skip }, () => {
  assert.deepEqual(list({ dateFrom: '2019-10', dateTo: '2019-12' }), [10]);
  assert.deepEqual(list({ dateFrom: '2019-09-01', dateTo: '2019' }), [10, 7]);
  assert.deepEqual(list({ dateFrom: '2020' }).includes(10), false);
  assert.deepEqual(list({ dateTo: '2018' }), [8]);
});

test('facets, series, overview and detail count the year', { skip }, () => {
  const r = Q.searchUnified(db, { q: 'faith' });
  const years = new Map(r.facets.years.map((y) => [y.value, y.count]));
  for (const hit of r.text.hits) {
    if (hit.year !== null) assert.ok(years.has(hit.year), `year ${hit.year} in the facets`);
  }

  const easter = Q.listSeries(db).find((s) => s.name === 'Holidays: Easter');
  assert.deepEqual([easter.sermonCount, easter.firstDate, easter.lastDate, easter.firstYear, easter.lastYear],
    [3, '2019-09-15', '2020-02-02', 2019, 2020]);

  const o = Q.overviewStats(db, { today: '2026-01-05' });
  assert.equal(o.perYear.find((y) => y.year === 2019).count, 2);
  assert.equal(o.perYear.some((y) => y.year === 2021), false);
  assert.equal(o.undated, 1);
  assert.ok(o.recent.every((s) => s.preachedDate !== null));

  const d = Q.getSermonDetail(db, 10);
  assert.deepEqual([d.preachedDate, d.year, d.indexed.preachedDate, d.indexed.preachedYear], [null, 2019, null, 2019]);
});

test('every count still equals its click', { skip }, () => {
  for (const filters of [{}, { year: 2019 }, { undated: true }, { dateFrom: '2019-06', dateTo: '2019-12' }]) {
    const { mismatches } = checkCountsMatchClicks(Q, db, { filters, queries: ['faith', 'grace', 'Romans'] });
    assert.deepEqual(mismatches, [], JSON.stringify(filters));
  }
});
