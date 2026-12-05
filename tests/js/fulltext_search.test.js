'use strict';

// DatabaseService full-text search and its edit sync, against the synthetic
// database from tests/fixtures/make_search_db.py (built through the indexer's
// migrations). Skipped when Python or better-sqlite3 (built for this Node) is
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

test('legacy shape plus snippet, matched_in and score; archived excluded', { skip }, () => {
  const hits = db.fulltextSearch('prodigal');
  assert.deepEqual(ids(hits), [2]); // 4 is archived
  const [hit] = hits;
  for (const key of ['id', 'filename', 'title', 'summary', 'series', 'series_order', 'preached_date',
    'preached_location', 'themes', 'all_themes', 'categories', 'scriptures', 'snippet', 'matched_in', 'score']) {
    assert.ok(key in hit, key);
  }
  assert.equal(hit.title, 'Children of God');
  assert.equal(hit.snippet, 'The <mark>prodigal</mark> son came home and the father ran to meet him.');
  assert.deepEqual(hit.matched_in, ['body']);
  assert.deepEqual(hit.scriptures.map((s) => s.reference), ['1 John 3:1', 'Romans 8']);

  const withArchived = db.searchText('prodigal', { includeArchived: true });
  assert.deepEqual(new Set(ids(withArchived.hits)), new Set([2, 4]));
  assert.equal(withArchived.hits.find((h) => h.id === 4).archived, 1);
});

test('porter stemming finds a misspelling', { skip }, () => {
  const hits = db.fulltextSearch('forgivness');
  assert.deepEqual(ids(hits), [1]);
  assert.match(hits[0].snippet, /<mark>Forgiveness<\/mark>/);
});

test('ranking weights: a title hit beats body hits; snippet prefers the body', { skip }, () => {
  // 'grace': 7 has it in its category and twice in its body; 9 once in its body
  const hits = db.fulltextSearch('grace');
  assert.deepEqual(ids(hits), [7, 9]);
  assert.deepEqual(hits[0].matched_in, ['topics', 'body']);
  assert.match(hits[0].snippet, /<mark>Grace<\/mark> is not a licence; <mark>grace<\/mark>/);
  assert.ok(hits[0].score < hits[1].score);

  // 'born': 6's title ("Born Again") and body both have it
  const born = db.fulltextSearch('born');
  assert.deepEqual(ids(born), [6]);
  assert.deepEqual(born[0].matched_in, ['title', 'body']);
});

test('other columns: series, topics, scriptures, application points, edited title', { skip }, () => {
  const series = db.fulltextSearch('"romans road"');
  assert.deepEqual(new Set(ids(series)), new Set([1, 3, 9]));
  assert.ok(series.every((h) => h.matched_in.includes('series')));

  const point = db.fulltextSearch('golden chain');
  assert.deepEqual(ids(point), [1]);
  assert.deepEqual(point[0].matched_in, ['application_points']);
  assert.equal(point[0].snippet, 'Rest in His purpose Trust the <mark>golden</mark> <mark>chain</mark> Pray without ceasing');

  const ref = db.fulltextSearch('hezekiah'); // an unparsed citation, indexed as raw text
  assert.deepEqual(ids(ref), [6]);
  assert.deepEqual(ref[0].matched_in, ['scriptures']);

  assert.deepEqual(ids(db.fulltextSearch('silver gold')), [8]); // the user's title
  // The overridden indexed title (quoted: as a prefix, porter's "wit" would match "without")
  assert.deepEqual(ids(db.fulltextSearch('"witnesses"')), []);
});

test('snippets are escaped HTML', { skip }, () => {
  const [hit] = db.fulltextSearch('whiter');
  assert.equal(hit.id, 5);
  assert.equal(hit.snippet,
    'Wash me &amp; I shall be <mark>whiter</mark> than snow. &lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; David&#39;s prayer.');
});

test('phrases, exclusions, prefix and OR fallback', { skip }, () => {
  assert.deepEqual(ids(db.fulltextSearch('"prodigal son"')), [2]);
  assert.deepEqual(ids(db.fulltextSearch('"son prodigal"')), []);
  assert.deepEqual(new Set(ids(db.fulltextSearch('faith'))), new Set([3, 7])); // 7: "Contend for the Faith"
  assert.deepEqual(ids(db.fulltextSearch('faith -works')), [7]);
  assert.deepEqual(ids(db.fulltextSearch('nicode')), [6]); // last word is a prefix

  // No sermon has both words: falls back to either
  const fallback = db.searchText('prodigal nicodemus');
  assert.equal(fallback.mode, 'any');
  assert.deepEqual(new Set(ids(fallback.hits)), new Set([2, 6]));
  assert.equal(fallback.total, 2);

  const strict = db.searchText('prodigal son');
  assert.equal(strict.mode, 'all');
});

test('junk input returns nothing instead of failing', { skip }, () => {
  for (const q of ['"(*', '', '   ', '-grace', '***', 'NEAR(', '"', 'OR', 'a:b:c(']) {
    assert.doesNotThrow(() => db.fulltextSearch(q), q);
  }
  assert.deepEqual(db.fulltextSearch('"(*'), []);
  assert.deepEqual(db.searchText('"(*'), { hits: [], total: 0, mode: null });
});

test('paging: total counts all hits, limit/offset page them in rank order', { skip }, () => {
  const everything = db.searchText('the');
  assert.ok(everything.total >= 3);
  const page = db.searchText('the', { limit: 2, offset: 1 });
  assert.equal(page.total, everything.total);
  assert.deepEqual(ids(page.hits), ids(everything.hits).slice(1, 3));
});

test('edits and reverts keep the index in step', { skip }, () => {
  db.updateSermon(2, { title: 'Quokka Homecoming', summary: 'Zebra stripes' });
  integrityCheck();
  const [hit] = db.fulltextSearch('quokka');
  assert.equal(hit.id, 2);
  assert.deepEqual(hit.matched_in, ['title']);
  assert.deepEqual(ids(db.fulltextSearch('zebra')), [2]);
  assert.deepEqual(ids(db.fulltextSearch('children')), []); // the replaced title

  assert.equal(db.revertSermonField(2, 'title'), true);
  integrityCheck();
  assert.deepEqual(ids(db.fulltextSearch('quokka')), []);
  assert.deepEqual(ids(db.fulltextSearch('children')), [2]);
  assert.deepEqual(ids(db.fulltextSearch('zebra')), [2]);

  // Back to the indexed value: the override goes, and so does the indexed text
  db.updateSermon(2, { summary: 'Summary' });
  integrityCheck();
  assert.deepEqual(ids(db.fulltextSearch('zebra')), []);

  // Reverting a field that wasn't edited, and archiving, leave it consistent
  assert.equal(db.revertSermonField(2, 'summary'), false);
  db.toggleArchive(2);
  integrityCheck();
  assert.deepEqual(ids(db.fulltextSearch('prodigal')), []);
  db.toggleArchive(2);
  assert.deepEqual(ids(db.fulltextSearch('prodigal')), [2]);
  integrityCheck();
});

test('a failed edit leaves the index untouched', { skip }, () => {
  assert.throws(() => db.updateSermon(2, { title: 'Quokka', preached_date: 'not a date' }), /YYYY-MM-DD/);
  assert.throws(() => db.updateSermon(999, { title: 'Nobody' }), /Sermon not found/);
  integrityCheck();
  assert.deepEqual(ids(db.fulltextSearch('quokka')), []);
});

test('the index Python built matches the view as better-sqlite3 computes it', { skip }, () => {
  // integrity-check (rank 1) recomputes every v_search_docs row with this
  // SQLite build and compares it with what the indexer's build indexed
  integrityCheck();
});

test('a database without the v5 index searches as empty and edits still work', { skip }, () => {
  db.searchIndexPresent = false; // as hasSearchIndex() reports on a pre-v5 database
  try {
    assert.deepEqual(db.searchText('prodigal'), { hits: [], total: 0, mode: null });
  } finally {
    db.searchIndexPresent = undefined;
  }
  assert.deepEqual(ids(db.fulltextSearch('prodigal')), [2]);
});
