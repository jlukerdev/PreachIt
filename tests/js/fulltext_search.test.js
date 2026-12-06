'use strict';

// Full-text search (the query layer's text hits) and the index's sync on
// edits (DatabaseService), against the synthetic database from
// tests/fixtures/make_search_db.py (built through the indexer's migrations). Skipped when Python or better-sqlite3 (built for this Node) is
// unavailable. Run: node --test tests/js/*.test.js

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
  ? buildDatabase([path.join(ROOT, 'tests/fixtures/make_search_db.py')])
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

const ids = (hits) => hits.map((h) => h.id);
const integrityCheck = () =>
  db.db.prepare("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)").run();
// The text part of a search: {hits, total, mode, suggestion}
const search = (q, options = {}) => Q.searchUnified(db, { q, ...options }).text;
const found = (q, options) => ids(search(q, options).hits);

test('hits: row fields plus snippet, matchedIn and score; archived excluded', { skip }, () => {
  const { hits } = search('prodigal');
  assert.deepEqual(ids(hits), [2]); // 4 is archived
  const [hit] = hits;
  for (const key of ['id', 'filename', 'title', 'preachedDate', 'seriesName', 'mainTexts', 'topics',
    'snippet', 'matchedIn', 'score']) {
    assert.ok(key in hit, key);
  }
  assert.equal(hit.title, 'Children of God');
  assert.equal(hit.snippet, 'The <mark>prodigal</mark> son came home and the father ran to meet him.');
  assert.deepEqual(hit.matchedIn, ['body']);
  assert.deepEqual(hit.mainTexts, ['1 John 3:1']);

  const withArchived = search('prodigal', { filters: { includeArchived: true } }).hits;
  assert.deepEqual(new Set(ids(withArchived)), new Set([2, 4]));
  assert.equal(withArchived.find((h) => h.id === 4).archived, true);
});

test('porter stemming finds a misspelling', { skip }, () => {
  const { hits } = search('forgivness');
  assert.deepEqual(ids(hits), [1]);
  assert.match(hits[0].snippet, /<mark>Forgiveness<\/mark>/);
});

test('ranking weights: a title hit beats body hits; snippet prefers the body', { skip }, () => {
  // 'grace': 7 has it in its category and twice in its body; 9 once in its body
  const { hits } = search('grace');
  assert.deepEqual(ids(hits), [7, 9]);
  assert.deepEqual(hits[0].matchedIn, ['topics', 'body']);
  assert.match(hits[0].snippet, /<mark>Grace<\/mark> is not a licence; <mark>grace<\/mark>/);
  assert.ok(hits[0].score < hits[1].score);

  // 'born': 6's title ("Born Again") and body both have it
  const born = search('born').hits;
  assert.deepEqual(ids(born), [6]);
  assert.deepEqual(born[0].matchedIn, ['title', 'body']);
});

test('other columns: series, topics, scriptures, application points, edited title', { skip }, () => {
  const series = search('"romans road"').hits;
  assert.deepEqual(new Set(ids(series)), new Set([1, 3, 9]));
  assert.ok(series.every((h) => h.matchedIn.includes('series')));

  const [point] = search('golden chain').hits;
  assert.equal(point.id, 1);
  assert.deepEqual(point.matchedIn, ['application_points']);
  assert.equal(point.snippet, 'Rest in His purpose Trust the <mark>golden</mark> <mark>chain</mark> Pray without ceasing');

  const ref = search('hezekiah').hits; // an unparsed citation, indexed as raw text
  assert.deepEqual(ids(ref), [6]);
  assert.deepEqual(ref[0].matchedIn, ['scriptures']);

  assert.deepEqual(found('silver gold'), [8]); // the user's title
  // The overridden indexed title (quoted: as a prefix, porter's "wit" would match "without")
  assert.deepEqual(found('"witnesses"'), []);
});

test('snippets are escaped HTML', { skip }, () => {
  const [hit] = search('whiter').hits;
  assert.equal(hit.id, 5);
  assert.equal(hit.snippet,
    'Wash me &amp; I shall be <mark>whiter</mark> than snow. &lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; David&#39;s prayer.');
});

test('phrases, exclusions, prefix and OR fallback', { skip }, () => {
  assert.deepEqual(found('"prodigal son"'), [2]);
  assert.deepEqual(found('"son prodigal"'), []);
  assert.deepEqual(new Set(found('faith')), new Set([3, 7])); // 7: "Contend for the Faith"
  assert.deepEqual(found('faith -works'), [7]);
  assert.deepEqual(found('nicode'), [6]); // last word is a prefix

  // No sermon has both words: falls back to either
  const fallback = search('prodigal nicodemus');
  assert.equal(fallback.mode, 'any');
  assert.deepEqual(new Set(ids(fallback.hits)), new Set([2, 6]));
  assert.equal(fallback.total, 2);

  assert.equal(search('prodigal son').mode, 'all');
});

test('junk input returns nothing instead of failing', { skip }, () => {
  for (const q of ['"(*', '', '   ', '-grace', '***', 'NEAR(', '"', 'OR', 'a:b:c(']) {
    assert.doesNotThrow(() => search(q), q);
  }
  const junk = search('"(*');
  assert.deepEqual([junk.hits, junk.total, junk.mode], [[], 0, null]);
});

test('paging: total counts all hits, limit/offset page them in rank order', { skip }, () => {
  const everything = search('the');
  assert.ok(everything.total >= 3);
  const page = search('the', { limit: 2, offset: 1 });
  assert.equal(page.total, everything.total);
  assert.deepEqual(ids(page.hits), ids(everything.hits).slice(1, 3));
});

test('edits, reverts and archiving keep the index in step', { skip }, () => {
  db.updateSermon(2, { title: 'Quokka Homecoming', summary: 'Zebra stripes' });
  integrityCheck();
  const [hit] = search('quokka').hits;
  assert.equal(hit.id, 2);
  assert.deepEqual(hit.matchedIn, ['title']);
  assert.deepEqual(found('zebra'), [2]);
  assert.deepEqual(found('children'), []); // the replaced title

  assert.equal(db.revertSermonField(2, 'title'), true);
  integrityCheck();
  assert.deepEqual(found('quokka'), []);
  assert.deepEqual(found('children'), [2]);
  assert.deepEqual(found('zebra'), [2]);

  // Back to the indexed value: the override goes, and so does the indexed text
  db.updateSermon(2, { summary: 'Summary' });
  integrityCheck();
  assert.deepEqual(found('zebra'), []);

  // Reverting a field that wasn't edited, and archiving, leave it consistent
  assert.equal(db.revertSermonField(2, 'summary'), false);
  db.updateSermon(2, { archived: true });
  integrityCheck();
  assert.deepEqual(found('prodigal'), []);
  db.updateSermon(2, { archived: false });
  assert.deepEqual(found('prodigal'), [2]);
  integrityCheck();
});

test('a failed edit leaves the index untouched', { skip }, () => {
  assert.throws(() => db.updateSermon(2, { title: 'Quokka', preached_date: 'not a date' }), /YYYY-MM-DD/);
  assert.throws(() => db.updateSermon(999, { title: 'Nobody' }), /Sermon not found/);
  integrityCheck();
  assert.deepEqual(found('quokka'), []);
});

test('the index Python built matches the view as better-sqlite3 computes it', { skip }, () => {
  // integrity-check (rank 1) recomputes every v_search_docs row with this
  // SQLite build and compares it with what the indexer's build indexed
  integrityCheck();
});

test('a database without the v5 index searches as empty and edits still work', { skip }, () => {
  db.searchIndexPresent = false; // as hasSearchIndex() reports on a pre-v5 database
  try {
    const none = search('prodigal');
    assert.deepEqual([none.hits, none.total], [[], 0]);
    db.updateSermon(2, { title: 'Offline edit' });
    db.revertSermonField(2, 'title');
  } finally {
    db.searchIndexPresent = undefined;
  }
  integrityCheck();
  assert.deepEqual(found('prodigal'), [2]);
});
