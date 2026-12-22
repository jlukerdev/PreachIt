'use strict';

// Query layer (src/main/db/queries) and its IPC wiring, against the synthetic
// database from tests/fixtures/make_query_db.py (built through the indexer's
// migrations; its docstring tabulates the sermons). Skipped when Python or
// better-sqlite3 (built for this Node) is unavailable.
// Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, buildDatabase } = require('./helpers/python_db');
const { checkCountsMatchClicks } = require('./helpers/invariants');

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
  ? buildDatabase([path.join(ROOT, 'tests/fixtures/make_query_db.py')])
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
const list = (filters, sort) => ids(Q.listSermons(db, { filters, sort }));
const ROMANS = 45;
const PSALMS = 19;

/**
 * Count statement executions while fn runs (every query goes through
 * svc.statement): a grouped design runs a fixed number however many rows.
 */
function countExecutions(fn) {
  const original = db.statement;
  let executions = 0;
  db.statement = function statement(sql) {
    const stmt = original.call(this, sql);
    const wrap = (method) => (...args) => {
      executions += 1;
      return stmt[method](...args);
    };
    return { all: wrap('all'), get: wrap('get'), run: wrap('run'), iterate: wrap('iterate') };
  };
  try {
    fn();
  } finally {
    db.statement = original;
  }
  return executions;
}

// ------------------------------------------------------------ sermons:list

test('listSermons: all non-archived rows, newest first, undated last', { skip }, () => {
  assert.deepEqual(list(), [9, 1, 2, 3, 5, 6, 7, 8, 10]);
  assert.deepEqual(list({ includeArchived: true }), [9, 4, 1, 2, 3, 5, 6, 7, 8, 10]);
  assert.deepEqual(list({}, 'oldest'), [8, 7, 6, 5, 3, 2, 1, 9, 10]);
  assert.deepEqual(list({}, 'title'), [5, 6, 1, 2, 7, 8, 3, 9, 10]);
  // Series name, then part (none: by date), then sermons in no series
  assert.deepEqual(list({}, 'series'), [7, 6, 1, 3, 9, 8, 5, 2, 10]);
  assert.throws(() => Q.listSermons(db, { sort: 'random' }), /Invalid sort/);
});

test('listSermons rows: effective values, grouped tags, edited flag', { skip }, () => {
  const rows = new Map(Q.listSermons(db, { filters: { includeArchived: true } }).map((r) => [r.id, r]));
  assert.deepEqual(rows.get(1), {
    id: 1,
    title: 'Called and Justified',
    filename: '1.docx',
    preachedDate: '2024-01-07',
    year: 2024,
    preachedLocation: 'OGBC',
    seriesId: rows.get(1).seriesId,
    seriesName: 'Romans Road',
    seriesOrder: 1,
    archived: false, planned: false,
    edited: false,
    editedFields: [],
    mainTexts: ['Romans 8:28-30'],
    topics: ['Assurance', 'Predestination', 'Salvation'],
    bookIds: [43, ROMANS],
  });
  assert.deepEqual(rows.get(5).mainTexts, ['Psalm 51:2; Psalm 51:7']); // one list citation
  assert.equal(rows.get(8).title, 'Silver and Gold Have I None');
  assert.deepEqual([rows.get(8).edited, rows.get(8).editedFields], [true, ['title']]);
  assert.equal(rows.get(3).preachedLocation, 'OGBC (online)');
  assert.deepEqual([rows.get(7).preachedDate, rows.get(7).editedFields], ['2019-09-15', ['preached_date']]);
  assert.equal(rows.get(4).archived, true);
  assert.deepEqual([rows.get(10).year, rows.get(10).mainTexts, rows.get(10).bookIds], [null, [], []]);
  // Theme "Grace" (9) and category "Grace" (7): one topic each
  assert.deepEqual(rows.get(9).topics, ['Grace']);
  assert.deepEqual(rows.get(7).topics, ['Grace']);
  assert.deepEqual(rows.get(2).topics, ['Hope']);
});

test('filters: date, location, series, book, testament, topic; combined with AND', { skip }, () => {
  assert.deepEqual(list({ year: 2024 }), [1]);
  assert.deepEqual(list({ year: 2024, includeArchived: true }), [4, 1]);
  assert.deepEqual(list({ year: [2023, '2024'] }), [1, 2]);
  assert.deepEqual(list({ undated: true }), [10]);
  assert.deepEqual(list({ dateFrom: '2021', dateTo: '2023' }), [2, 3, 5]);
  assert.deepEqual(list({ dateFrom: '2023-05-01', dateTo: '2024-01' }), [1, 2]);
  assert.deepEqual(list({ dateTo: '2019-09-10' }), [8]); // 7's edited date is the 15th
  assert.deepEqual(list({ location: 'OGBC' }), [9, 1, 2, 6]);
  assert.deepEqual(list({ location: 'WBC' }), [5]); // 3's location was edited
  assert.deepEqual(list({ location: ['WBC', 'Rising Star'] }), [5, 8]);
  const romansRoad = Q.listSeries(db).find((s) => s.name === 'Romans Road').id;
  assert.deepEqual(list({ seriesId: romansRoad }), [9, 1, 3]);
  assert.deepEqual(list({ bookId: ROMANS }), [9, 1, 2, 3, 8]); // 10's reference is unparsed
  assert.deepEqual(list({ testament: 'OT' }), [9, 5, 6]);
  assert.deepEqual(list({ topic: 'hope' }), [2, 3]);
  assert.deepEqual(list({ topic: 'Hope', includeArchived: true }), [4, 2, 3]);
  assert.deepEqual(list({ topic: 'grace' }), [9, 7]); // theme or category
  assert.deepEqual(list({ topic: ['Assurance', 'Salvation'] }), [1]); // all of them
  assert.deepEqual(list({ topic: ['Hope', 'Assurance'] }), []);
  assert.deepEqual(list({ bookId: ROMANS, location: 'OGBC' }), [9, 1, 2]);
  for (const bad of [{ year: 'abc' }, { testament: 'XX' }, { dateFrom: '5/1/2023' }, { bookId: 67 }, { seriesId: [1, 'x'] }]) {
    assert.throws(() => Q.listSermons(db, { filters: bad }), /Invalid filter/, JSON.stringify(bad));
  }
});

// ------------------------------------------------------------ scripture

test('scripturePassage: overlap query with ranking, filters and sorts', { skip }, () => {
  const rom830 = Q.scripturePassage(db, { q: 'Rom 8:30' });
  assert.equal(rom830.display, 'Romans 8:30');
  assert.deepEqual(ids(rom830.hits), [1, 2, 9, 3, 8]);
  assert.equal(rom830.total, 5);
  assert.deepEqual(rom830.byRole, { main: 1, reading: 0, supporting: 4, mention: 0 });
  const [first] = rom830.hits;
  assert.equal(first.title, 'Called and Justified');
  assert.deepEqual(first.mainTexts, ['Romans 8:28-30']);
  assert.equal(first.role, 'main');
  assert.equal(first.matches[0].context, 'Main text on the golden chain');
  // Archived 4 cites exactly Romans 8:30 as its main text: first when included
  assert.deepEqual(ids(Q.scripturePassage(db, { q: 'Rom 8:30', filters: { includeArchived: true } }).hits),
    [4, 1, 2, 9, 3, 8]);
  assert.deepEqual(ids(Q.scripturePassage(db, { q: 'Rom 8:30', sort: 'newest' }).hits), [9, 1, 2, 3, 8]);
  assert.deepEqual(ids(Q.scripturePassage(db, { q: 'Rom 8:30', filters: { location: 'OGBC' } }).hits), [1, 2, 9]);
  // Same passage, other inputs
  const byChapter = Q.scripturePassage(db, { bookId: ROMANS, chapter: 8 });
  assert.equal(byChapter.display, 'Romans 8');
  assert.deepEqual(ids(byChapter.hits), [1, 2, 9, 3, 8]);
  const byPositions = Q.scripturePassage(db, { qs: 45008028, qe: 45008030 });
  assert.equal(byPositions.display, 'Romans 8:28-30');
  assert.deepEqual(byPositions.refs[0].startOrd, Q.parseScripture(db, 'Romans 8:28').refs[0].startOrd);
  const parsed = Q.parseScripture(db, 'Ps 23; Jn 3:5');
  assert.deepEqual(ids(Q.scripturePassage(db, { refs: parsed.refs }).hits).sort(), [5, 6, 9]);
  assert.equal(Q.scripturePassage(db, { bookId: ROMANS }).display, 'Romans');
  // Boundaries
  assert.deepEqual(ids(Q.scripturePassage(db, { q: 'John 3:1' }).hits), [6]);
  assert.deepEqual(ids(Q.scripturePassage(db, { q: 'Jude 3' }).hits), [7]);
});

test('scripturePassage: unreadable input and bad positions', { skip }, () => {
  const none = Q.scripturePassage(db, { q: 'Hezekiah 4:2' });
  assert.deepEqual([none.refs, none.hits, none.total, none.display], [[], [], 0, null]);
  assert.match(none.error, /No book name/);
  assert.match(Q.scripturePassage(db, { q: 'Rom 99' }).error, /16 chapters/);
  assert.throws(() => Q.scripturePassage(db, {}), /No passage/);
  assert.throws(() => Q.scripturePassage(db, { qs: 45008001, qe: 46001001 }), /same book/);
  assert.throws(() => Q.scripturePassage(db, { bookId: 99 }), /Unknown book/);
  assert.throws(() => Q.scripturePassage(db, { bookId: ROMANS, chapter: 17 }), /no chapter 17/);
});

test('parseScripture: whole input or a search prefix', { skip }, () => {
  const prefix = Q.parseScripture(db, 'rom 8 hope', { prefix: true });
  assert.deepEqual([prefix.display, prefix.rest, prefix.error], ['Romans 8', 'hope', null]);
  assert.deepEqual(prefix.refs[0], {
    bookId: ROMANS, book: 'Romans', chapterStart: 8, verseStart: 1, chapterEnd: 8, verseEnd: 39,
    startIdx: 45008001, endIdx: 45008039, startOrd: prefix.refs[0].startOrd,
    endOrd: prefix.refs[0].startOrd + 38, display: 'Romans 8',
  });
  const full = Q.parseScripture(db, 'Jn 3:16-18; 4');
  assert.deepEqual([full.display, full.rest], ['John 3:16-18; John 4', null]);
  assert.deepEqual(Q.parseScripture(db, 'job loss', { prefix: true }).refs, []);
  assert.match(Q.parseScripture(db, 'nothing here').error, /No book name/);
});

test('bookStats: 66 books in canonical order with sermon and main-text counts', { skip }, () => {
  const books = Q.bookStats(db);
  assert.equal(books.length, 66);
  assert.deepEqual(books.map((b) => b.id), Array.from({ length: 66 }, (_, i) => i + 1));
  const byId = new Map(books.map((b) => [b.id, b]));
  assert.deepEqual(byId.get(ROMANS), {
    id: ROMANS, name: 'Romans', testament: 'NT', chapterCount: 16, sermonCount: 5, mainCount: 1,
  });
  assert.deepEqual([byId.get(PSALMS).name, byId.get(PSALMS).sermonCount, byId.get(PSALMS).mainCount], ['Psalms', 2, 1]);
  assert.deepEqual([byId.get(7).sermonCount, byId.get(7).mainCount], [1, 0]); // Judges
  assert.equal(books.filter((b) => b.sermonCount > 0).length, 7);
  const archived = new Map(Q.bookStats(db, { filters: { includeArchived: true } }).map((b) => [b.id, b]));
  assert.deepEqual([archived.get(ROMANS).sermonCount, archived.get(ROMANS).mainCount], [6, 2]);
  assert.equal(Q.bookStats(db, { filters: { location: 'OGBC' } }).find((b) => b.id === ROMANS).sermonCount, 3);
});

test('chapterStats: every chapter, zeros included; a range counts in each chapter', { skip }, () => {
  const { book, chapters } = Q.chapterStats(db, ROMANS);
  assert.equal(book.name, 'Romans');
  assert.equal(chapters.length, 16);
  const count = (n) => [chapters[n - 1].sermonCount, chapters[n - 1].mainCount];
  assert.deepEqual(count(8), [5, 1]);
  assert.deepEqual(count(1), [2, 0]); // Romans 1-11 and the whole letter
  assert.deepEqual(count(5), [3, 0]);
  assert.deepEqual(count(12), [1, 0]);
  assert.equal(Q.chapterStats(db, 65).chapters.length, 1); // Jude
  assert.deepEqual(Q.chapterStats(db, 1).chapters.filter((c) => c.sermonCount > 0), []);
  assert.throws(() => Q.chapterStats(db, 0), /Unknown book/);
});

test('verseStats: per-verse counts; whole-chapter references count but are not specific', { skip }, () => {
  const v = Q.verseStats(db, ROMANS, 8);
  assert.deepEqual([v.book, v.chapter, v.verseCount, v.verses.length], [{ id: ROMANS, name: 'Romans' }, 8, 39, 39]);
  // Romans 1-11, the whole letter, Romans 5-8 and Romans 8 cover the chapter
  assert.equal(v.wholeChapter, 4);
  assert.deepEqual(v.verses[0], { verse: 1, sermonCount: 4, mainCount: 0, specificCount: 0 });
  // 8:28 adds sermon 1 (main, 8:28-30) and sermon 9 (8:28, also in its Romans 5-8)
  assert.deepEqual(v.verses[27], { verse: 28, sermonCount: 5, mainCount: 1, specificCount: 2 });
  assert.deepEqual(v.verses[29], { verse: 30, sermonCount: 5, mainCount: 1, specificCount: 1 });
  // The archived sermon 4 (main text 8:30) only with includeArchived
  assert.deepEqual(Q.verseStats(db, ROMANS, 8, { filters: { includeArchived: true } }).verses[29],
    { verse: 30, sermonCount: 6, mainCount: 2, specificCount: 2 });
  // A verse count is what its click (the passage page for that verse) returns
  for (const verse of v.verses) {
    const click = Q.scripturePassage(db, { q: `Romans 8:${verse.verse}` });
    assert.deepEqual([verse.sermonCount, verse.mainCount], [click.total, click.byRole.main]);
  }
  assert.equal(Q.verseStats(db, 65, 1).verseCount, 25); // Jude
  assert.ok(Q.verseStats(db, 1, 1).verses.every((x) => x.sermonCount === 0));
  assert.throws(() => Q.verseStats(db, ROMANS, 17), /no chapter 17/);
  assert.throws(() => Q.verseStats(db, 67, 1), /Unknown book/);
});

// ------------------------------------------------------------ search:query

test('searchUnified: passage at the start, narrowed by the rest of the query', { skip }, () => {
  const r = Q.searchUnified(db, { q: 'rom 8 grace' });
  assert.deepEqual(r.query, { q: 'rom 8 grace', passage: 'Romans 8', text: 'grace' });
  assert.deepEqual(ids(r.passage.hits), [9]); // only 9 of Romans 8's sermons mentions grace
  assert.deepEqual([r.passage.total, r.passage.passageTotal, r.passage.textFilter], [1, 5, 'grace']);
  assert.deepEqual(ids(r.text.hits).sort(), [7, 9]);
  assert.deepEqual([r.text.total, r.text.mode], [2, 'all']);
  assert.deepEqual(r.entities.topics, [{ name: 'Grace', count: 2, plannedCount: 0 }]);
  assert.equal(r.facets.source, 'text');
  assert.deepEqual(r.facets.years, [{ value: 2025, count: 1 }, { value: 2019, count: 1 }]);
  assert.deepEqual(r.facets.locations, [{ value: 'OGBC', count: 1 }]);
  assert.deepEqual(r.facets.books.map((b) => [b.name, b.count]), [['Psalms', 1], ['Romans', 1], ['Jude', 1]]);
  assert.deepEqual(r.facets.series.map((s) => [s.name, s.count]).sort(), [['Holidays: Easter', 1], ['Romans Road', 1]]);
});

test('searchUnified: bare passage, plain text, empty and no-match queries', { skip }, () => {
  const passage = Q.searchUnified(db, { q: 'Rom 8:30' });
  assert.deepEqual(ids(passage.passage.hits), [1, 2, 9, 3, 8]);
  assert.equal(passage.passage.textFilter, null);
  assert.deepEqual([passage.text.total, passage.text.mode], [0, null]);
  assert.equal(passage.facets.source, 'passage');
  // Chips for a bare passage come from its book names
  assert.deepEqual(passage.entities.series.map((s) => [s.name, s.count]), [['Romans Road', 3]]);

  const text = Q.searchUnified(db, { q: 'prodigal' });
  assert.equal(text.passage, null);
  assert.deepEqual(ids(text.text.hits), [2]);
  assert.deepEqual(ids(Q.searchUnified(db, { q: 'prodigal', filters: { includeArchived: true } }).text.hits).sort(), [2, 4]);
  // Chips use the search terms only, not exclusions
  assert.deepEqual(Q.searchUnified(db, { q: 'hope -grace' }).entities.topics, [{ name: 'Hope', count: 2, plannedCount: 0 }]);
  // "job loss" is not the book of Job
  assert.equal(Q.searchUnified(db, { q: 'job loss' }).passage, null);

  const empty = Q.searchUnified(db, { q: '   ' });
  assert.deepEqual(empty, {
    query: { q: '   ', passage: null, text: '' },
    passage: null,
    text: { hits: [], total: 0, plannedCount: 0, mode: null, suggestion: null },
    entities: { topics: [], series: [] },
    facets: null,
  });
  const nothing = Q.searchUnified(db, { q: 'xyzzy plugh' });
  assert.deepEqual([nothing.text.total, nothing.text.mode, nothing.text.suggestion], [0, 'any', null]);
});

test('searchUnified: "did you mean" corrects words found nowhere in the library', { skip }, () => {
  const suggest = (q, filters) => Q.searchUnified(db, { q, filters }).text.suggestion;
  assert.equal(suggest('salvaton'), 'salvation'); // a topic name
  assert.equal(suggest('prodigl'), 'prodigal');
  assert.equal(suggest('graec'), 'grace'); // a transposition
  // Offered when no sermon has every word (the any-word fallback), keeping the good words
  const partial = Q.searchUnified(db, { q: 'faith wroks' }).text;
  assert.deepEqual([partial.mode, partial.suggestion], ['any', 'faith works']);
  // The passage part of the query is kept as typed
  assert.equal(suggest('rom 8 grase'), 'rom 8 grace');
  // Not when every word matched, nor when nothing is close, nor when the
  // corrected query would still find nothing under the filters
  assert.equal(suggest('grace'), null);
  assert.equal(suggest('xyzzy'), null);
  assert.equal(suggest('wroks', { location: 'WBC' }), null);
  assert.equal(suggest('wroks', { location: 'OGBC (online)' }), 'works');
  // Phrases and exclusions stay as typed; only the searched word is corrected, in its case
  assert.equal(suggest('"amazing grase" Grase'), '"amazing grase" Grace');
  assert.equal(suggest('-grase prodigl'), '-grase prodigal');
  assert.equal(suggest('NOT grase prodigl'), 'NOT grase prodigal');
  assert.equal(suggest('SALVATON'), 'SALVATION');
  // After an any-word fallback the correction must find a sermon with every word
  assert.equal(suggest('faith xyzzq'), null);
});

test('suggest vocabulary keeps contractions whole', { skip }, () => {
  const { vocabulary } = require(path.join(APP, 'src/main/db/queries/suggest.js'));
  const words = new Set([...vocabulary(db).values()].flat().map(([w]) => w));
  assert.ok(words.has("david's"));
  assert.ok(!words.has('david'));
});

test('searchUnified text hits: row fields, snippet, sort, paging, filters', { skip }, () => {
  const [hit] = Q.searchUnified(db, { q: 'whiter' }).text.hits;
  assert.equal(hit.id, 5);
  assert.deepEqual(hit.mainTexts, ['Psalm 51:2; Psalm 51:7']);
  assert.ok(hit.snippet.includes('<mark>whiter</mark>'));
  assert.ok(hit.snippet.includes('&lt;script&gt;') && !hit.snippet.includes('<script>'));
  assert.deepEqual(hit.matchedIn, ['body']);
  assert.equal(typeof hit.score, 'number');

  const relevance = Q.searchUnified(db, { q: 'grace' }).text.hits;
  assert.ok(relevance[0].score <= relevance[1].score);
  assert.deepEqual(ids(Q.searchUnified(db, { q: 'grace', sort: 'newest' }).text.hits), [9, 7]);
  assert.deepEqual(ids(Q.searchUnified(db, { q: 'grace', sort: 'oldest' }).text.hits), [7, 9]);
  const page = Q.searchUnified(db, { q: 'grace', sort: 'newest', limit: 1, offset: 1 }).text;
  assert.deepEqual([ids(page.hits), page.total], [[7], 2]);
  assert.deepEqual(ids(Q.searchUnified(db, { q: 'grace', filters: { location: 'OGBC' } }).text.hits), [9]);
  assert.deepEqual(ids(Q.searchUnified(db, { q: 'grace', filters: { testament: 'OT' } }).text.hits), [9]);
  // Edited title is what's searched
  assert.deepEqual(ids(Q.searchUnified(db, { q: 'silver' }).text.hits), [8]);
  assert.throws(() => Q.searchUnified(db, { q: 'grace', sort: 'title' }), /Invalid sort/);
});

// ------------------------------------------------------------ detail, series, locations, overview

test('getSermonDetail: effective and indexed values, citations, points, series neighbours', { skip }, () => {
  const one = Q.getSermonDetail(db, 1);
  assert.equal(one.absolutePath, path.join('/library', '1.docx'));
  assert.deepEqual(one.citations.map((c) => [c.reference, c.role, c.context, c.parsed]), [
    ['Romans 8:28-30', 'main', 'Main text on the golden chain', true],
    ['John 3:16-18', 'supporting', 'God so loved the world', true],
  ]);
  assert.deepEqual(one.mainTexts.map((c) => c.reference), ['Romans 8:28-30']);
  assert.equal(one.citations[0].refs[0].startIdx, 45008028);
  assert.deepEqual(one.applicationPoints, [
    { point: 'Rest in His purpose', description: 'Trust the golden chain' },
    { point: 'Pray without ceasing', description: null },
  ]);
  assert.deepEqual(one.tone, ['Encouraging']);
  assert.deepEqual([one.topics, one.rawTopics, one.topicsEdited],
    [['Assurance', 'Predestination', 'Salvation'], ['Assurance', 'Predestination', 'Salvation'], false]);
  assert.deepEqual(one.topicTags.map((t) => [t.name, t.groupId]), [['Assurance', null], ['Predestination', null], ['Salvation', null]]);
  assert.deepEqual([one.series.name, one.series.position, one.series.count, one.series.prev, one.series.next.id],
    ['Romans Road', 1, 3, null, 3]);
  assert.deepEqual(one.series.sermons.map((s) => [s.id, s.seriesOrder, s.current]), [[1, 1, true], [3, 2, false], [9, 3, false]]);

  const three = Q.getSermonDetail(db, 3);
  assert.deepEqual([three.series.position, three.series.prev.id, three.series.next.id], [2, 1, 9]);
  assert.deepEqual([three.preachedLocation, three.indexed.preachedLocation, three.edited, three.editedFields],
    ['OGBC (online)', 'WBC', true, ['preached_location']]);
  const eight = Q.getSermonDetail(db, 8);
  assert.deepEqual([eight.title, eight.indexed.title], ['Silver and Gold Have I None', 'Witnesses']);

  // Unparsed citation kept; list citation has two refs
  const six = Q.getSermonDetail(db, 6);
  assert.deepEqual(six.citations.at(-1), {
    ordinal: 2, reference: 'Hezekiah 4:2', raw: 'Hezekiah 4:2', role: 'supporting',
    context: 'Not a real book', parsed: false, refs: [],
  });
  assert.equal(Q.getSermonDetail(db, 5).citations[0].refs.length, 2);
  // Undated parts sort by date: 7 (2019) before 6 (2020)
  assert.deepEqual([six.series.position, six.series.prev.id, six.series.next], [2, 7, null]);
  // Archived sermon: loads, and is its own (only) series member
  const four = Q.getSermonDetail(db, 4);
  assert.deepEqual([four.archived, four.series.count, four.series.sermons[0].archived], [true, 1, true]);
  // Bad metadata is ignored
  assert.deepEqual(Q.getSermonDetail(db, 2).applicationPoints, []);
  assert.deepEqual(six.applicationPoints, []);
  assert.equal(Q.getSermonDetail(db, 9999), null);
  assert.throws(() => Q.getSermonDetail(db, 'abc'), /Invalid sermon id/);
});

test('listSeries: counts without archived, date range, main-text books, group', { skip }, () => {
  const series = Q.listSeries(db);
  assert.deepEqual(series.map((s) => [s.name, s.sermonCount, s.group]), [
    ['Holidays: Easter', 2, 'Holidays'],
    ['Romans Road', 3, 'Series'],
  ]);
  const road = series[1];
  assert.deepEqual([road.firstDate, road.lastDate, road.absolutePath],
    ['2022-03-01', '2025-06-01', path.join('/library', 'Series', 'Romans Road')]);
  assert.deepEqual(road.books, [{ id: ROMANS, name: 'Romans', sermonCount: 1 }]);
  assert.deepEqual(series[0].books.map((b) => b.name), ['John', 'Jude']);
  // A series holding only an archived sermon appears with includeArchived
  assert.deepEqual(Q.listSeries(db, { filters: { includeArchived: true } }).map((s) => [s.name, s.sermonCount]),
    [['Holidays: Easter', 2], ['Old Copies', 1], ['Romans Road', 3]]);
});

test('listLocations: effective locations, most used first, none for NULL or empty', { skip }, () => {
  assert.deepEqual(Q.listLocations(db), [
    { name: 'OGBC', count: 4, plannedCount: 0, lastPreached: '2025-06-01' },
    { name: 'OGBC (online)', count: 1, plannedCount: 0, lastPreached: '2022-03-01' },
    { name: 'Rising Star', count: 1, plannedCount: 0, lastPreached: '2018-01-01' },
    { name: 'WBC', count: 1, plannedCount: 0, lastPreached: '2021-06-01' },
  ]);
  assert.equal(Q.listLocations(db, { filters: { includeArchived: true } })[0].count, 5);
});

test('overviewStats: recent, this week in past years, per year, coverage, totals', { skip }, () => {
  const o = Q.overviewStats(db, { today: '2026-01-05' });
  assert.deepEqual(ids(o.recent), [9, 1, 2, 3, 5, 6, 7, 8]);
  assert.deepEqual(o.thisWeek.map((r) => [r.id, r.yearsAgo]), [[1, 2]]); // archived 4 left out
  assert.deepEqual(o.perYear, [2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025].map((year) => ({ year, count: 1 })));
  assert.equal(o.undated, 1);
  assert.equal(o.bookCoverage.length, 66);
  assert.deepEqual(o.totals, {
    sermons: 9, archived: 1, series: 2, locations: 4, booksPreached: 7, booksWithMainText: 6,
  });
  assert.equal(o.lastIndexed, '2026-01-02T10:00:00');
  // Window edges and the turn of the year
  assert.deepEqual(Q.overviewStats(db, { today: '2026-01-03' }).thisWeek.map((r) => r.id), [8]);
  assert.deepEqual(Q.overviewStats(db, { today: '2027-12-30' }).thisWeek.map((r) => [r.id, r.yearsAgo]), [[8, 10]]);
  assert.deepEqual(Q.overviewStats(db, { today: '2026-01-12' }).thisWeek, []);
  assert.deepEqual(Q.overviewStats(db, { today: '2026-01-12', includeArchived: true }).thisWeek.map((r) => r.id), [4]);
  assert.throws(() => Q.overviewStats(db, { today: '5 Jan' }), /YYYY-MM-DD/);
});

// ------------------------------------------------------------ invariants

test('every count equals the number of results its click returns', { skip }, () => {
  const queries = ['rom 8 grace', 'Rom 8:30', 'Romans', 'grace', 'prodigal', 'faith', 'hope'];
  for (const filters of [{}, { includeArchived: true }, { location: 'OGBC' }, { testament: 'NT', year: [2023, 2024, 2025] }]) {
    const { checks, mismatches } = checkCountsMatchClicks(Q, db, { filters, queries });
    assert.deepEqual(mismatches, [], JSON.stringify(filters));
    assert.ok(checks > 100, `${checks} checks`);
  }
});

test('no N+1: statement executions do not grow with the number of rows', { skip }, () => {
  Q.searchUnified(db, { q: 'rom 8 grace' }); // build the scripture parser first
  const runs = (fn) => countExecutions(fn);
  assert.equal(runs(() => Q.listSermons(db)), 1);
  assert.equal(runs(() => Q.listSermons(db, { filters: { includeArchived: true, topic: 'Hope' } })), 1);
  // Many hits vs one hit: same number of statements
  assert.equal(runs(() => Q.scripturePassage(db, { bookId: ROMANS })), runs(() => Q.scripturePassage(db, { q: 'Jude 3' })));
  assert.equal(runs(() => Q.scripturePassage(db, { bookId: ROMANS })), 2);
  assert.equal(runs(() => Q.searchUnified(db, { q: 'grace' })), runs(() => Q.searchUnified(db, { q: 'whiter' })));
  assert.ok(runs(() => Q.searchUnified(db, { q: 'rom 8 grace' })) <= 9);
  assert.equal(runs(() => Q.getSermonDetail(db, 1)), 5);
  assert.equal(runs(() => Q.bookStats(db)), 1);
  assert.equal(runs(() => Q.listSeries(db)), 1);
  assert.equal(runs(() => Q.listLocations(db)), 1);
  assert.ok(runs(() => Q.overviewStats(db)) <= 6);
});

// ------------------------------------------------------------ IPC

const CHANNELS = ['search:query', 'scripture:passage', 'scripture:books', 'scripture:chapters', 'scripture:verses', 'scripture:parse',
  'sermons:list', 'sermons:detail', 'series:list', 'locations:list', 'locations:vocabulary', 'stats:overview',
  'topics:list', 'topics:browse', 'topics:suggestions', 'layout:get', 'layout:suggest', 'layout:preview', 'layout:diff'];
const WRITE_CHANNELS = ['sermons:update', 'sermons:revert', 'sermons:setArchived', 'sermons:delete', 'sermons:setTopics', 'sermons:revertTopics',
  'topics:create', 'topics:update', 'topics:merge', 'topics:delete', 'topics:addAlias', 'topics:removeAlias',
  'groups:create', 'groups:update', 'groups:reorder', 'groups:delete',
  'suggestions:approve', 'suggestions:map', 'suggestions:reject', 'suggestions:unreject',
  'locations:merge', 'locations:separate', 'locations:dismiss', 'layout:save'];

test('IPC: every channel has a handler, a preload v2 method, and main.js registers them', { skip }, () => {
  assert.deepEqual(Object.keys(Q.IPC_HANDLERS).sort(), [...CHANNELS].sort());
  assert.deepEqual(Object.keys(Q.WRITE_HANDLERS).sort(), [...WRITE_CHANNELS].sort());
  const preload = fs.readFileSync(path.join(APP, 'src/main/preload.js'), 'utf8');
  const v2 = preload.slice(preload.indexOf('v2: {'));
  const invoked = [...v2.matchAll(/ipcRenderer\.invoke\('([a-z]+:[a-zA-Z]+)'/g)].map((m) => m[1]);
  assert.deepEqual(invoked.sort(), [...CHANNELS, ...WRITE_CHANNELS].sort());
  const main = fs.readFileSync(path.join(APP, 'src/main/main.js'), 'utf8');
  // Through handleDatabase, which reconnects first if OneDrive replaced the file
  assert.match(main, /for \(const \[channel, handler\] of Object\.entries\(IPC_HANDLERS\)\) \{\s*handleDatabase\(channel/);
  assert.match(main, /for \(const \[channel, handler\] of Object\.entries\(WRITE_HANDLERS\)\) \{\s*handleDatabase\(channel/);
  // The database status channels go through handleDatabase too
  for (const [, channel] of preload.matchAll(/ipcRenderer\.invoke\('(db-[a-z-]+)'/g)) {
    assert.ok(main.includes(`handleDatabase('${channel}'`), channel);
  }
});

test('IPC: no dead channels: everything main handles is in the preload, and the reverse', { skip }, () => {
  const preload = fs.readFileSync(path.join(APP, 'src/main/preload.js'), 'utf8');
  const main = fs.readFileSync(path.join(APP, 'src/main/main.js'), 'utf8');
  const invoked = new Set([...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((m) => m[1]));
  const handled = new Set([
    ...[...main.matchAll(/(?:ipcMain\.handle|handleDatabase)\('([^']+)'/g)].map((m) => m[1]),
    ...CHANNELS, ...WRITE_CHANNELS,
  ]);
  assert.deepEqual([...invoked].filter((c) => !handled.has(c)), []);
  assert.deepEqual([...handled].filter((c) => !invoked.has(c)), []);
  // ...and every bridge function the preload exposes is declared in the renderer's typed view
  const api = fs.readFileSync(path.join(APP, 'src/renderer/lib/api.ts'), 'utf8');
  const exposed = [...preload.matchAll(/^\s+([a-zA-Z0-9]+): \(/gm)].map((m) => m[1]);
  assert.deepEqual(exposed.filter((name) => !new RegExp(`\\b${name}\\(`).test(api)), []);
});

test('IPC handlers take renderer arguments as sent', { skip }, () => {
  const h = Q.IPC_HANDLERS;
  assert.equal(h['search:query'](db, { q: 'Rom 8:30' }).passage.total, 5);
  assert.equal(h['search:query'](db, undefined).text.total, 0);
  assert.equal(h['scripture:passage'](db, { bookId: ROMANS, chapter: 8 }).total, 5);
  assert.equal(h['scripture:books'](db).length, 66);
  assert.equal(h['scripture:chapters'](db, ROMANS, { filters: { includeArchived: true } }).chapters[7].sermonCount, 6);
  assert.equal(h['scripture:verses'](db, ROMANS, 8, { filters: { includeArchived: true } }).verses[29].sermonCount, 6);
  assert.equal(h['scripture:parse'](db, 'rom 8 hope', { prefix: true }).rest, 'hope');
  assert.equal(h['sermons:list'](db, null).length, 9);
  assert.equal(h['sermons:detail'](db, 1).id, 1);
  assert.equal(h['series:list'](db).length, 2);
  assert.equal(h['locations:list'](db, { filters: {} }).length, 4);
  assert.equal(h['stats:overview'](db, { today: '2026-01-05' }).totals.sermons, 9);
  // Results cross IPC by structured clone: plain data only
  for (const value of [h['search:query'](db, { q: 'rom 8 grace' }), h['sermons:detail'](db, 6), h['stats:overview'](db)]) {
    assert.deepEqual(structuredClone(value), value);
  }
});

test('write handlers edit, revert and archive, returning the fresh detail', { skip }, () => {
  const w = Q.WRITE_HANDLERS;
  const before = Q.getSermonDetail(db, 2);
  try {
    let detail = w['sermons:update'](db, 2, { title: 'Edited title', preachedLocation: '' });
    assert.equal(detail.title, 'Edited title');
    assert.equal(detail.preachedLocation, null);
    assert.deepEqual([...detail.editedFields].sort(), ['preached_location', 'title']);
    assert.equal(detail.indexed.title, before.indexed.title);
    // The edit is searchable at once (FTS row replaced in the same transaction)
    assert.ok(Q.searchUnified(db, { q: 'Edited title' }).text.hits.some((h) => h.id === 2));

    detail = w['sermons:revert'](db, 2, 'title');
    assert.equal(detail.title, before.title);
    assert.deepEqual(detail.editedFields, ['preached_location']);
    detail = w['sermons:revert'](db, 2, 'preachedLocation');
    assert.equal(detail.edited, false);

    detail = w['sermons:setArchived'](db, 2, true);
    assert.equal(detail.archived, true);
    assert.ok(!list().includes(2));
    detail = w['sermons:setArchived'](db, 2, false);
    assert.equal(detail.archived, false);
    assert.ok(list().includes(2));

    assert.throws(() => w['sermons:update'](db, 2, { filepath: 'x' }), /Not an editable field/);
    assert.throws(() => w['sermons:revert'](db, 2, 'archived'), /Not an editable field/);
    assert.throws(() => w['sermons:setArchived'](db, 2, 1), /true or false/);
    assert.throws(() => w['sermons:update'](db, '2', { title: 'x' }), /Invalid sermon id/);
    assert.throws(() => w['sermons:update'](db, 9999, { title: 'x' }), /Sermon not found/);
    assert.throws(() => w['sermons:update'](db, 2, 'title'), /Invalid changes/);
    assert.throws(() => w['sermons:update'](db, 2, ['x']), /Invalid changes/);
    assert.throws(() => w['sermons:update'](db, 2, {}), /No changes/);
    assert.throws(() => w['sermons:update'](db, 2, { constructor: 'x' }), /Not an editable field/);
    assert.throws(() => w['sermons:update'](db, 2, { title: 5 }), /Invalid value/);
    assert.throws(() => w['sermons:revert'](db, 2, 'toString'), /Not an editable field/);
    assert.throws(() => w['sermons:setArchived'](db, 9999, true), /Sermon not found/);
  } finally {
    db.updateSermon(2, { archived: before.archived });
    for (const field of ['title', 'summary', 'preached_date', 'preached_location']) db.revertSermonField(2, field);
  }
  assert.deepEqual(Q.getSermonDetail(db, 2), before);
});
