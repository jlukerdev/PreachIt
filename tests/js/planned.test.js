'use strict';

// Planned sermons: one dated after today isn't counted as preached until the
// day itself. The clock is set, not the data: the query fixture
// (tests/fixtures/make_query_db.py) seen from early 2024, when sermons 1
// (2024-01-07), 9 (2025-06-01) and the archived 4 (2024-01-14) were still to
// come, with sermon 10 given only a year here (2025).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ROOT, buildDatabase } = require('./helpers/python_db');
const { checkCountsMatchClicks } = require('./helpers/invariants');

const APP = path.join(ROOT, 'src/Application/App/electron');

let DatabaseService = null;
let Q = null;
let T = null;
let common = null;
let Sqlite = null;
let loadError = null;
try {
  Sqlite = require(path.join(APP, 'node_modules/better-sqlite3'));
  Sqlite(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
  Q = require(path.join(APP, 'src/main/db/queries'));
  common = require(path.join(APP, 'src/main/db/queries/common.js'));
  T = require(path.join(APP, 'src/main/chat/tools.js'));
} catch (error) {
  loadError = `better-sqlite3 unavailable under this Node: ${error.message.split('\n')[0]}`;
}

const built = DatabaseService
  ? buildDatabase([path.join(ROOT, 'tests/fixtures/make_query_db.py')])
  : { dbPath: null, reason: loadError, cleanup: () => {} };
const skip = built.reason || false;
const ROMANS = 45;

let db = null;
test.before(async () => {
  if (skip) return;
  const raw = new Sqlite(built.dbPath);
  raw.prepare('UPDATE sermons SET preached_year = 2025 WHERE id = 10').run();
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

/** Set the computer's clock to this local date and time */
const on = (t, year, month, day, hour = 12, minute = 0) => {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ['Date'], now: new Date(year, month - 1, day, hour, minute) });
};
const ids = (rows) => rows.map((r) => r.id);
const list = (filters, sort) => ids(Q.listSermons(db, { filters, sort }));
const tool = async (name, input) => {
  const result = await T.runTool(T.BY_NAME.get(name), input, { database: () => db });
  assert.equal(result.isError, false, result.content);
  return result.data;
};

test('the day passing changes the badge and every count together', { skip }, (t) => {
  const seen = () => {
    const o = Q.overviewStats(db);
    return {
      badge: Q.getSermonDetail(db, 1).planned,
      row: Q.listSermons(db).find((s) => s.id === 1).planned,
      upcoming: ids(o.upcoming).includes(1),
      recent: ids(o.recent).includes(1),
      sermons: o.totals.sermons,
      planned: o.planned.sermons,
      year: o.perYear.find((y) => y.year === 2024)?.count ?? 0,
      romans: o.bookCoverage.find((b) => b.id === ROMANS).mainCount,
      romans8: Q.chapterStats(db, ROMANS, { filters: { planned: false } }).chapters[7].mainCount,
      verse: Q.verseStats(db, ROMANS, 8, { filters: { planned: false } }).verses[27].mainCount,
      lastAtOgbc: Q.listLocations(db).find((l) => l.name === 'OGBC').lastPreached,
      inSeries: Q.listSeries(db).find((s) => s.name === 'Romans Road').plannedCount,
    };
  };
  on(t, 2024, 1, 6, 23, 59);
  assert.deepEqual(seen(), {
    badge: true, row: true, upcoming: true, recent: false, sermons: 6, planned: 3, year: 0, romans: 0, romans8: 0, verse: 0,
    lastAtOgbc: '2023-05-01', inSeries: 2,
  });
  on(t, 2024, 1, 7, 0, 0);
  assert.deepEqual(seen(), {
    badge: false, row: false, upcoming: false, recent: true, sermons: 7, planned: 2, year: 1, romans: 1, romans8: 1, verse: 1,
    lastAtOgbc: '2024-01-07', inSeries: 1,
  });
});

test('every count still equals its click', { skip }, (t) => {
  on(t, 2024, 1, 6);
  for (const filters of [{}, { includeArchived: true }, { planned: false }, { planned: true }]) {
    const { mismatches } = checkCountsMatchClicks(Q, db, { filters, queries: ['faith', 'grace', 'Rom 8:30'] });
    assert.deepEqual(mismatches, [], JSON.stringify(filters));
  }
});

test('the filter, and what is planned next', { skip }, (t) => {
  on(t, 2024, 1, 6);
  assert.deepEqual(list({ planned: true }, 'oldest'), [1, 9, 10]); // only a year: after that year's dates
  assert.deepEqual(list({ planned: true, includeArchived: true }, 'oldest'), [1, 4, 9, 10]);
  assert.deepEqual(list({ planned: false }), [2, 3, 5, 6, 7, 8]);
  assert.equal(list({}).length, 9); // both by default
  assert.deepEqual(ids(Q.overviewStats(db).upcoming), [1, 9, 10]);
  assert.throws(() => list({ planned: 'yes' }), /Invalid filter: planned/);
  // Search has them too, marked
  const { passage } = Q.searchUnified(db, { q: 'Romans 8:28' });
  assert.equal(passage.hits.find((h) => h.id === 1).planned, true);
  assert.equal(Q.scripturePassage(db, { q: 'Romans 8:28', filters: { planned: false } }).hits.some((h) => h.id === 1), false);
});

test('a series and a place with only planned sermons are told apart from the totals', { skip }, (t) => {
  on(t, 2017, 12, 31);
  const o = Q.overviewStats(db);
  assert.deepEqual([o.totals.sermons, o.totals.series, o.totals.locations], [0, 0, 0]);
  assert.deepEqual(o.planned, { sermons: 9, series: 2, locations: 4 });
  assert.deepEqual([o.recent, o.perYear, o.undated], [[], [], 0]);
  assert.equal(o.upcoming.length, 8);
});

test('the rule in SQL and in JavaScript agree, whatever the date looks like', { skip }, () => {
  const today = '2026-12-22';
  const cases = [
    ['2026-12-21', 2026, false], ['2026-12-22', 2026, false], ['2026-12-23', 2026, true], ['2027-01-01', 2027, true],
    ['March 2025', 2025, false], ['March 2027', 2027, true], ['2026-12', 2026, false], ['2027-01', 2027, true],
    [null, 2026, false], [null, 2027, true], [null, null, false], ['someday', null, false], ['', null, false],
  ];
  const sql = db.db.prepare(`SELECT ${common.PLANNED_SQL} AS planned FROM (SELECT :date AS preached_date, :year AS preached_year) s`);
  for (const [date, year, expected] of cases) {
    assert.equal(common.isPlanned(date, year, today), expected, `${date} ${year}`);
    assert.equal(!!sql.get({ date, year, f_today: today }).planned, expected, `${date} ${year} in SQL`);
  }
});

test('the chat’s tools mark planned sermons and count what was preached', { skip }, async (t) => {
  on(t, 2024, 1, 6);
  const marked = (sermons) => sermons.filter((s) => s.planned).map((s) => s.id).sort((a, b) => a - b);
  const all = await tool('list_sermons', {});
  assert.deepEqual([all.total, all.planned, marked(all.sermons)], [9, 3, [1, 9, 10]]);
  const preached = await tool('list_sermons', { when: 'preached' });
  assert.deepEqual([preached.total, preached.planned, marked(preached.sermons)], [6, undefined, []]);
  assert.deepEqual((await tool('list_sermons', { when: 'planned' })).total, 3);
  const passage = await tool('sermons_on_passage', { reference: 'Romans 8:28' });
  assert.ok(passage.planned >= 1 && marked(passage.sermons).includes(1));
  assert.deepEqual(marked((await tool('search_sermons', { query: 'Romans 8:28' })).passage.sermons).includes(1), true);
  assert.equal((await tool('get_sermon', { id: 1 })).planned, true);
  assert.equal((await tool('get_sermon', { id: 2 })).planned, undefined);
  assert.equal((await tool('get_sermon_text', { id: 1 })).planned, true);
  // Every count says how many of it are planned
  const { groups, ungrouped } = await tool('list_topics', {});
  const topics = [...groups.flatMap((g) => g.topics), ...ungrouped];
  for (const t of topics) assert.equal(t.planned ?? 0, list({ topic: t.name, planned: true }).length, t.name);
  assert.ok(topics.some((t) => t.planned));
  assert.equal(passage.planned_by_role.main, 1);
  const grace = Q.searchUnified(db, { q: 'grace' });
  const words = await tool('search_sermons', { query: 'grace', limit: 1 });
  assert.ok(words.text.planned > 0);
  assert.equal(words.text.planned, grace.text.hits.filter((h) => h.planned).length);
  for (const t of words.matching_topics) assert.equal(t.planned ?? 0, list({ topic: t.name, planned: true }).length, t.name);
  const snippets = await tool('search_snippets', { query: 'grace', limit: 1 });
  assert.equal(snippets.planned, words.text.planned);
  const overview = await tool('library_overview', {});
  assert.deepEqual([overview.totals.sermons, overview.planned, marked(overview.upcoming)], [6, 3, [1, 9, 10]]);
  assert.equal((await tool('scripture_coverage', { book: 'Romans' })).preached_from, 0);
  assert.equal((await tool('list_series', {})).series.find((s) => s.name === 'Romans Road').planned, 2);
  assert.deepEqual((await tool('list_locations', {})).locations.find((l) => l.name === 'OGBC').last_preached, '2023-05-01');
});
