'use strict';

// The queries behind the chat's reading tools (src/main/db/queries/text.js):
// sermonText (a sermon's body a page at a time) and searchSnippets (the
// words around each full-text match), against the search fixture
// (tests/fixtures/make_search_db.py), with a long body added to sermon 10.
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
  ? buildDatabase([path.join(ROOT, 'tests/fixtures/make_search_db.py')])
  : { dbPath: null, reason: loadError, cleanup: () => {} };
const skip = built.reason || false;

// Sermon 10 had no text: 80 paragraphs of ~300 characters, one mentioning lament
const PARAGRAPH = (i) => `Paragraph ${i}. ${'The Lord is near to the brokenhearted and saves the crushed in spirit. '.repeat(4).trim()}`;
const LONG_BODY = Array.from({ length: 80 }, (_, i) => (i === 25 ? `${PARAGRAPH(i)} A lament for the city.` : PARAGRAPH(i))).join('\n');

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
  db.db.prepare("INSERT INTO sermon_text (sermon_id, body, extracted_at) VALUES (10, ?, '2026-01-01')").run(LONG_BODY);
  db.db.prepare("INSERT INTO sermons_fts (sermons_fts) VALUES ('rebuild')").run();
});
test.after(() => {
  if (db) db.close();
  built.cleanup();
});

test('sermonText: pages reach the end exactly, each ending at a paragraph', { skip }, () => {
  let offset = 0;
  const pages = [];
  for (;;) {
    const page = Q.sermonText(db, 10, { offset, maxChars: 2000 });
    pages.push(page);
    assert.equal(page.offset, offset);
    assert.equal(page.totalChars, LONG_BODY.length);
    assert.ok(page.text.length <= 2000);
    if (page.nextOffset === null) break;
    assert.ok(page.text.endsWith('\n'), 'breaks after a paragraph');
    assert.equal(page.nextOffset, offset + page.text.length);
    offset = page.nextOffset;
  }
  assert.ok(pages.length > 5);
  assert.equal(pages.map((p) => p.text).join(''), LONG_BODY);
  assert.equal(pages.at(-1).nextOffset, null);
});

test('sermonText: the default page is ~12 000 characters; a short body is one page', { skip }, () => {
  const first = Q.sermonText(db, 10);
  assert.ok(first.text.length <= 12000 && first.text.length > 11000);
  assert.ok(first.nextOffset > 0);
  const short = Q.sermonText(db, 2);
  assert.deepEqual(
    [short.text, short.nextOffset, short.offset, short.hasText, short.archived],
    ['The prodigal son came home and the father ran to meet him.', null, 0, true, false],
  );
});

test('sermonText: an offset past the end is an empty last page; no sermon is null', { skip }, () => {
  const past = Q.sermonText(db, 2, { offset: 10_000 });
  assert.deepEqual([past.text, past.nextOffset, past.offset], ['', null, past.totalChars]);
  assert.equal(Q.sermonText(db, 999), null);
  assert.throws(() => Q.sermonText(db, 'x'), /Invalid sermon id/);
});

test('sermonText: archived sermons are readable by id, flagged', { skip }, () => {
  const page = Q.sermonText(db, 4);
  assert.equal(page.archived, true);
  assert.match(page.text, /prodigal son/);
});

test('sermonText: a long run with no line break still breaks between words', { skip }, () => {
  db.db.prepare('UPDATE sermon_text SET body = ? WHERE sermon_id = 9').run('word '.repeat(1000));
  try {
    const page = Q.sermonText(db, 9, { maxChars: 1000 });
    assert.ok(page.text.endsWith(' ') && page.text.length <= 1000);
  } finally {
    db.db.prepare('UPDATE sermon_text SET body = ? WHERE sermon_id = 9')
      .run('We read through Romans, chapter by chapter, from law to grace.');
  }
});

test('sermonText: a blank body is no text, and its length agrees with sermonTextLength', { skip }, () => {
  db.db.prepare('UPDATE sermon_text SET body = ? WHERE sermon_id = 9').run('\n\n  \n');
  try {
    const page = Q.sermonText(db, 9);
    assert.deepEqual([page.hasText, page.text, page.totalChars, page.nextOffset], [false, '', 0, null]);
    assert.equal(Q.sermonTextLength(db, 9), page.totalChars);
  } finally {
    db.db.prepare('UPDATE sermon_text SET body = ? WHERE sermon_id = 9')
      .run('We read through Romans, chapter by chapter, from law to grace.');
  }
});

test('searchSnippets: the words around each match, marked « », plain text', { skip }, () => {
  const result = Q.searchSnippets(db, { q: 'prodigal' });
  assert.deepEqual(result.hits.map((h) => h.id), [2]); // 4 is archived
  assert.equal(result.mode, 'all');
  const [hit] = result.hits;
  assert.equal(hit.inBody, true);
  assert.match(hit.snippet, /«prodigal»/);
  assert.doesNotMatch(hit.snippet, /<mark>|\u0002/);
  // Archived ones on request
  assert.deepEqual(Q.searchSnippets(db, { q: 'prodigal', filters: { includeArchived: true } }).hits.map((h) => h.id).sort(), [2, 4]);
});

test('searchSnippets: sermonIds and limit narrow it; truncated says more matched', { skip }, () => {
  const all = Q.searchSnippets(db, { q: 'grace' });
  assert.ok(all.total >= 2);
  const one = Q.searchSnippets(db, { q: 'grace', limit: 1 });
  assert.equal(one.hits.length, 1);
  assert.equal(one.total, all.total);
  assert.equal(one.truncated, true);
  assert.equal(all.truncated, false);
  const only = Q.searchSnippets(db, { q: 'grace', sermonIds: [9] });
  assert.deepEqual(only.hits.map((h) => h.id), [9]);
  assert.deepEqual(Q.searchSnippets(db, { q: 'grace', sermonIds: [] }).hits, []);
});

test('searchSnippets: a match deep in a long body is found and shown in context', { skip }, () => {
  const { hits } = Q.searchSnippets(db, { q: 'lament' });
  assert.deepEqual(hits.map((h) => h.id), [10]);
  assert.match(hits[0].snippet, /«lament» for the city/);
});

test('searchSnippets: FTS syntax in the question never throws', { skip }, () => {
  for (const q of ['"unclosed', 'NEAR(grace', 'grace AND OR NOT', '*', '-', 'col:umn', '^start', '(((', 'grace"']) {
    assert.doesNotThrow(() => Q.searchSnippets(db, { q }), q);
  }
  assert.deepEqual(Q.searchSnippets(db, { q: '' }).hits, []);
  assert.deepEqual(Q.searchSnippets(db, { q: '!!!' }).hits, []);
});

test('searchSnippets: when no sermon has every word, any word (mode any)', { skip }, () => {
  const result = Q.searchSnippets(db, { q: 'prodigal nicodemus' });
  assert.equal(result.mode, 'any');
  assert.deepEqual(result.hits.map((h) => h.id).sort(), [2, 6]);
});

test('searchSnippets: sermons named by id are searched even when archived', { skip }, () => {
  assert.deepEqual(Q.searchSnippets(db, { q: 'prodigal', sermonIds: [4] }).hits.map((h) => h.id), [4]);
  assert.throws(() => Q.searchSnippets(db, { q: 'grace', sermonIds: Array.from({ length: 501 }, (_, i) => i + 1) }), /At most 500/);
});

test('searchSnippets: nothing found has no mode', { skip }, () => {
  assert.deepEqual(Q.searchSnippets(db, { q: 'zebra quokka' }), { query: 'zebra quokka', mode: null, total: 0, plannedCount: 0, truncated: false, hits: [] });
});

test('searchSnippets: the sermon\'s own « » never pass for a match', { skip }, () => {
  db.db.prepare("UPDATE sermon_text SET body = ? WHERE sermon_id = 8").run('The word «shalom» means peace. Peter and John at the gate.');
  db.db.prepare("INSERT INTO sermons_fts (sermons_fts) VALUES ('rebuild')").run();
  try {
    const [hit] = Q.searchSnippets(db, { q: 'silver' }).hits; // only in the title
    assert.equal(hit.inBody, false);
    assert.match(hit.snippet, /«Silver»/);
    const [peace] = Q.searchSnippets(db, { q: 'peace' }).hits;
    assert.equal(peace.snippet.includes('"shalom"'), true);
    assert.match(peace.snippet, /«peace»/);
  } finally {
    db.db.prepare("UPDATE sermon_text SET body = ? WHERE sermon_id = 8").run('Peter and John healed the lame man at the temple gate.');
    db.db.prepare("INSERT INTO sermons_fts (sermons_fts) VALUES ('rebuild')").run();
  }
});

test('sermonText: an offset inside a surrogate pair moves past it', { skip }, () => {
  db.db.prepare('UPDATE sermon_text SET body = ? WHERE sermon_id = 9').run('Joy 😀 comes in the morning.');
  try {
    const page = Q.sermonText(db, 9, { offset: 5 });
    assert.equal(page.offset, 6);
    assert.equal(page.text, ' comes in the morning.');
  } finally {
    db.db.prepare('UPDATE sermon_text SET body = ? WHERE sermon_id = 9')
      .run('We read through Romans, chapter by chapter, from law to grace.');
  }
});

test('searchSnippets: a match only in the title still gives a snippet', { skip }, () => {
  const { hits } = Q.searchSnippets(db, { q: 'silver' }); // sermon 8's edited title
  assert.deepEqual(hits.map((h) => h.id), [8]);
  assert.equal(hits[0].inBody, false);
  assert.match(hits[0].snippet, /«Silver»/);
});
