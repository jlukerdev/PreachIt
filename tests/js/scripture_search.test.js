'use strict';

// DatabaseService scripture queries (scripture_refs) against the synthetic
// database from tests/fixtures/make_scripture_db.py, built by the indexer's
// migrations. Skipped when Python or better-sqlite3 (built for this Node) is
// unavailable. Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ROOT, buildDatabase } = require('./helpers/python_db');

const APP = path.join(ROOT, 'src/Application/App/electron');

let DatabaseService = null;
let loadError = null;
try {
  require(path.join(APP, 'node_modules/better-sqlite3'))(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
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

test('overlap search: one row per sermon, archived excluded, ranked role > relevance > width > date', { skip }, () => {
  // 1 cites Romans 8:28-30 (main); 2 Romans 8; 9 Romans 5-8 (newest); 3 Romans
  // 1-11; 8 the whole of Romans; 4 cites Romans 8:30 but is archived
  const rows = db.searchByScripture('Rom 8:30');
  assert.deepEqual(ids(rows), [1, 2, 9, 3, 8]);
  assert.equal(rows[0].role, 'main');
  assert.equal(rows[0].matched_scripture, 'Romans 8:28-30');
  assert.equal(rows[0].context, 'Main text on the golden chain');
  assert.equal(rows[1].role, 'supporting');
  assert.deepEqual(rows.map((r) => r.coverage), [1, 1, 1, 1, 1]);
  // Legacy card fields are still there
  for (const key of ['title', 'summary', 'series', 'preached_date', 'themes', 'categories', 'scriptures']) {
    assert.ok(key in rows[0], key);
  }
  assert.deepEqual(rows[0].scriptures.map((s) => [s.reference, s.primary_scripture]), [
    ['Romans 8:28-30', 1],
    ['John 3:16-18', 0],
  ]);
});

test('within a role, closer fits (overlap / union) rank first', { skip }, () => {
  // All four supporting citations contain Romans 8 (coverage 1); by date 9
  // (2025) would lead, but Romans 8 itself fits exactly and Romans 5-8, 1-11
  // and the whole letter progressively less. 10 only has an unparsed
  // citation containing the text: last
  const rows = db.searchByScripture('Romans 8');
  assert.deepEqual(ids(rows), [1, 2, 9, 3, 8, 10]);
  assert.deepEqual(rows.slice(1, 5).map((r) => r.coverage), [1, 1, 1, 1]);
  assert.equal(rows[1].relevance, 1);
  assert.ok(rows[2].relevance > rows[3].relevance && rows[3].relevance > rows[4].relevance);
});

test('coverage is measured in verses, also across chapters', { skip }, () => {
  // Romans 8:28-39: sermon 1's 8:28-30 covers 3 of 12 verses
  assert.equal(db.searchByScripture('Romans 8:28-39')[0].coverage, 0.25);
  // Romans 8:39-9:1 is two verses; Romans 8 and Romans 5-8 cover one of them.
  // Ranked by relevance (overlap / union): Romans 8 (1 of 40 verses) fits
  // closest, the whole of Romans (2 of 433) least
  const rows = db.searchByScripture('Romans 8:39-9:1');
  assert.deepEqual(ids(rows), [2, 9, 3, 8]);
  assert.deepEqual(rows.map((r) => r.coverage), [0.5, 0.5, 1, 1]);
  assert.equal(rows[0].relevance, 1 / 40);
});

test('book and chapter boundaries', { skip }, () => {
  assert.deepEqual(ids(db.searchByScripture('John 3:1')), [6]); // not 1 John 3:1
  assert.deepEqual(ids(db.searchByScripture('1 John 3:1')), [2]);
  assert.deepEqual(ids(db.searchByScripture('Jn 3:17')), [1]);
  assert.deepEqual(ids(db.searchByScripture('Acts 4:2')), [8]); // inside Acts 3:1-4:16
  assert.deepEqual(ids(db.searchByScripture('Acts 4:20')), []);
  assert.deepEqual(ids(db.searchByScripture('Jude 3')), [7]);
  assert.deepEqual(ids(db.searchByScripture('Ps 51:7')), [5]);
  assert.deepEqual(ids(db.searchByScripture('Ps 51:3')), []); // the list is 51:2 and 51:7
});

test('a list query matches any of its ranges', { skip }, () => {
  const rows = db.searchByScripture('Ps 23; Jn 3:5');
  assert.deepEqual(ids(rows).sort(), [5, 6, 9]);
});

test('unparsed citations: found by text after the parsed matches', { skip }, () => {
  const rows = db.searchByScripture('Romans 8:28');
  assert.deepEqual(ids(rows), [1, 9, 2, 3, 8, 10]); // 9's Romans 8:28 is the narrowest
  const last = rows[rows.length - 1];
  assert.equal(last.matched_scripture, 'Romans 8:28 KJV margin');
  assert.equal(last.coverage, null);
});

test('unparseable input falls back to text search on stored references', { skip }, () => {
  const rows = db.searchByScripture('Hezekiah');
  assert.deepEqual(ids(rows), [6]);
  assert.equal(rows[0].matched_scripture, 'Hezekiah 4:2');
  assert.equal(rows[0].coverage, null);
  assert.deepEqual(ids(db.searchByScripture('nothing like this')), []);
});

test('book search uses aliases, exact book, main texts first, unparsed last', { skip }, () => {
  assert.deepEqual(ids(db.searchByBook('Jude')), [7]);
  assert.deepEqual(ids(db.searchByBook('Judges')), [6]);
  assert.deepEqual(ids(db.searchByBook('Ju')).sort(), [6, 7]); // prefix fallback
  assert.deepEqual(ids(db.searchByBook('Ju%')), []); // % is literal
  assert.deepEqual(ids(db.searchByBook('_ude')), []);
  assert.deepEqual(ids(db.searchByBook('Rom')), [1, 9, 2, 3, 8, 10]);
  assert.deepEqual(ids(db.searchByBook('Hezekiah')), []);
  assert.deepEqual(db.searchByBook('Romans').at(-1).scriptures.map((s) => s.reference), ['Romans 8:28 KJV margin']);

  const [psalms] = db.searchByBook('Ps');
  assert.equal(psalms.id, 5);
  assert.deepEqual(psalms.scriptures.map((s) => [s.reference, s.primary_scripture, s.role]), [
    ['Psalm 51:2; Psalm 51:7', 1, 'main'],
    ['Psalm 23', 0, 'supporting'],
  ]);
  // Only citations from the searched book
  assert.deepEqual(db.searchByBook('Judges')[0].scriptures.map((s) => s.reference), ['Judges 6:12']);
});

test('scripture listing: canonical order, OT first', { skip }, () => {
  const listing = db.getAllScriptures();
  assert.deepEqual(Object.keys(listing), ['Old Testament', 'New Testament', 'Unknown Testament']);
  assert.deepEqual(Object.keys(listing['Old Testament']), ['Judges', 'Psalms']);
  assert.deepEqual(Object.keys(listing['New Testament']), ['John', 'Acts', 'Romans', '1 John', 'Jude']);
  assert.deepEqual(listing['Old Testament'].Psalms.map((r) => [r.reference, r.count]), [
    ['Psalm 23', 2], ['Psalm 51:2', 1], ['Psalm 51:7', 1],
  ]);
  // By start, then end; Romans 8:30 is cited only by the archived sermon: not listed
  assert.deepEqual(listing['New Testament'].Romans.map((r) => r.reference), [
    'Romans 1-11', 'Romans', 'Romans 5-8', 'Romans 8', 'Romans 8:28', 'Romans 8:28-30',
  ]);
  assert.deepEqual(listing['Unknown Testament']['Unknown Book'].map((r) => r.reference),
    ['Hezekiah 4:2', 'Romans 8:28 KJV margin']);
});

test('every listed count equals what clicking it returns', { skip }, () => {
  const listing = db.getAllScriptures();
  let entries = 0;
  for (const books of Object.values(listing)) {
    for (const refs of Object.values(books)) {
      for (const entry of refs) {
        entries += 1;
        assert.equal(entry.count, db.searchByScripture(entry.reference).length, entry.reference);
      }
    }
  }
  assert.equal(entries, 17);
  // Overlaps, plus the unparsed "Romans 8:28 KJV margin" containing the text
  assert.equal(listing['New Testament'].Romans.find((r) => r.reference === 'Romans 8:28').count, 6);
});

test('statistics come from scripture_refs, archived excluded', { skip }, () => {
  const stats = db.getStatistics();
  assert.equal(stats.total_scriptures, 17); // the listing's entries
  assert.deepEqual(stats.most_cited_scriptures[0], { scripture: 'Psalm 23', count: 2 });
  assert.deepEqual(stats.most_cited_scriptures[1], { scripture: 'Judges 6:12', count: 1 });
  assert.ok(!stats.most_cited_scriptures.some((s) => s.scripture === 'Romans 8:30'));
});

test('sermon details list citations with role and context, main first', { skip }, () => {
  const details = db.getSermonDetails(6);
  assert.deepEqual(details.scriptures.map((s) => [s.reference, s.role, s.primary_scripture, s.context]), [
    ['John 3:1-8', 'main', 1, 'Nicodemus'],
    ['Judges 6:12', 'supporting', 0, 'Mighty man of valour'],
    ['Hezekiah 4:2', 'supporting', 0, 'Not a real book'],
  ]);
  assert.equal(details.scriptures[0].book, 'John');
  assert.equal(details.scriptures[0].chapter, 3);
  assert.equal(details.scriptures[2].book, null);
  // A list citation's fields come from its first ref
  const psalm = db.getSermonDetails(5).scriptures[0];
  assert.deepEqual([psalm.reference, psalm.chapter, psalm.verse_start, psalm.verse_end],
    ['Psalm 51:2; Psalm 51:7', 51, 2, 2]);
});

test('parser is built from the database', { skip }, () => {
  const parser = db.getScriptureParser();
  assert.equal(parser.books.size, 66);
  assert.equal(parser.parse('Song of Songs 2:4').refs[0].book_id, 22);
});
