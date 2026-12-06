'use strict';

// The passage (overlap) query and its ranking, book counts and citations,
// through the query layer, against the synthetic database from
// tests/fixtures/make_scripture_db.py (scripture_refs from the v4 backfill).
// Skipped when Python or better-sqlite3 (built for this Node) is unavailable.
// Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ROOT, buildDatabase } = require('./helpers/python_db');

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
  ? buildDatabase([path.join(ROOT, 'tests/fixtures/make_scripture_db.py')])
  : { dbPath: null, reason: loadError, cleanup: () => {} };
const skip = built.reason || false;

let db = null;
test.before(async () => {
  if (skip) return;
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
const passage = (q) => Q.scripturePassage(db, { q }).hits;

test('overlap search: one row per sermon, archived excluded, ranked role > relevance > width', { skip }, () => {
  // 1 cites Romans 8:28-30 (main); 2 Romans 8; 9 Romans 5-8 (newest); 3 Romans
  // 1-11; 8 the whole of Romans; 4 cites Romans 8:30 but is archived
  const rows = passage('Rom 8:30');
  assert.deepEqual(ids(rows), [1, 2, 9, 3, 8]);
  assert.equal(rows[0].role, 'main');
  assert.deepEqual(rows[0].matches.map((m) => [m.ref, m.context]), [
    ['Romans 8:28-30', 'Main text on the golden chain'],
  ]);
  assert.deepEqual(rows[0].mainTexts, ['Romans 8:28-30']);
  assert.equal(rows[1].role, 'supporting');
  assert.deepEqual(rows.map((r) => r.coverage), [1, 1, 1, 1, 1]);
});

test('within a role, closer fits (overlap / union) rank first', { skip }, () => {
  // All four supporting citations contain Romans 8 (coverage 1); by date 9
  // (2025) would lead, but Romans 8 itself fits exactly and Romans 5-8, 1-11
  // and the whole letter progressively less
  const rows = passage('Romans 8');
  assert.deepEqual(ids(rows), [1, 2, 9, 3, 8]);
  assert.deepEqual(rows.slice(1).map((r) => r.coverage), [1, 1, 1, 1]);
  assert.equal(rows[1].relevance, 1);
  assert.ok(rows[2].relevance > rows[3].relevance && rows[3].relevance > rows[4].relevance);
});

test('coverage is measured in verses, also across chapters', { skip }, () => {
  // Romans 8:28-39: sermon 1's 8:28-30 covers 3 of 12 verses
  assert.equal(passage('Romans 8:28-39')[0].coverage, 0.25);
  // Romans 8:39-9:1 is two verses; Romans 8 and Romans 5-8 cover one of them.
  // Ranked by relevance (overlap / union): Romans 8 (1 of 40 verses) fits
  // closest, the whole of Romans (2 of 433) least
  const rows = passage('Romans 8:39-9:1');
  assert.deepEqual(ids(rows), [2, 9, 3, 8]);
  assert.deepEqual(rows.map((r) => r.coverage), [0.5, 0.5, 1, 1]);
  assert.equal(rows[0].relevance, 1 / 40);
});

test('book and chapter boundaries', { skip }, () => {
  assert.deepEqual(ids(passage('John 3:1')), [6]); // not 1 John 3:1
  assert.deepEqual(ids(passage('1 John 3:1')), [2]);
  assert.deepEqual(ids(passage('Jn 3:17')), [1]);
  assert.deepEqual(ids(passage('Acts 4:2')), [8]); // inside Acts 3:1-4:16
  assert.deepEqual(ids(passage('Acts 4:20')), []);
  assert.deepEqual(ids(passage('Jude 3')), [7]);
  assert.deepEqual(ids(passage('Ps 51:7')), [5]);
  assert.deepEqual(ids(passage('Ps 51:3')), []); // the list is 51:2 and 51:7
});

test('a list query matches any of its ranges', { skip }, () => {
  assert.deepEqual(ids(passage('Ps 23; Jn 3:5')).sort(), [5, 6, 9]);
});

test('only parsed references take part; unreadable input is an error, not a text search', { skip }, () => {
  // 10's only citation, "Romans 8:28 KJV margin", couldn't be parsed
  assert.deepEqual(ids(passage('Romans 8:28')), [1, 9, 2, 3, 8]); // 9's Romans 8:28 is the narrowest
  const none = Q.scripturePassage(db, { q: 'Hezekiah' });
  assert.deepEqual([none.hits, none.total], [[], 0]);
  assert.match(none.error, /No book name/);
});

test('book counts: sermons citing each book and those preaching from it, archived excluded', { skip }, () => {
  const cited = Q.bookStats(db).filter((b) => b.sermonCount > 0).map((b) => [b.name, b.sermonCount, b.mainCount]);
  assert.deepEqual(cited, [
    ['Judges', 1, 0], ['Psalms', 2, 1], ['John', 2, 1], ['Acts', 1, 1],
    ['Romans', 5, 1], ['1 John', 1, 1], ['Jude', 1, 1],
  ]);
  // A book's count is what its passage page lists
  const romans = Q.bookStats(db).find((b) => b.name === 'Romans');
  assert.equal(Q.scripturePassage(db, { bookId: romans.id }).total, romans.sermonCount);
});

test('sermon detail lists citations with role and context, unparsed ones kept', { skip }, () => {
  const { citations } = Q.getSermonDetail(db, 6);
  assert.deepEqual(citations.map((c) => [c.reference, c.role, c.context, c.parsed]), [
    ['John 3:1-8', 'main', 'Nicodemus', true],
    ['Judges 6:12', 'supporting', 'Mighty man of valour', true],
    ['Hezekiah 4:2', 'supporting', 'Not a real book', false],
  ]);
  // A list citation is one citation of several refs
  const [psalm] = Q.getSermonDetail(db, 5).citations;
  assert.deepEqual([psalm.reference, psalm.raw, psalm.refs.length], ['Psalm 51:2; Psalm 51:7', 'Psalm 51:2,7', 2]);
});

test('parser is built from the database', { skip }, () => {
  const parser = db.getScriptureParser();
  assert.equal(parser.books.size, 66);
  assert.equal(parser.parse('Song of Songs 2:4').refs[0].book_id, 22);
});

test('the old scripture tables are gone (schema v8)', { skip }, () => {
  const tables = db.queryAll("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
  assert.ok(tables.includes('scripture_refs'));
  for (const old of ['scriptures', 'sermon_scriptures', 'themes', 'categories', 'sermon_themes', 'sermon_categories']) {
    assert.ok(!tables.includes(old), old);
  }
  assert.equal(db.getSchemaStatus().needsUpgrade, false);
});
