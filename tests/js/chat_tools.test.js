'use strict';

// The chat's tools (src/main/chat/tools.js) against the query fixture
// (tests/fixtures/make_query_db.py, whose docstring tabulates the sermons):
// every tool runs, bad inputs come back as errors (never exceptions), no
// result carries a path, and lists are capped and say so. Skipped when Python
// or better-sqlite3 (built for this Node) is unavailable.
// Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ROOT, buildDatabase } = require('./helpers/python_db');

const APP = path.join(ROOT, 'src/Application/App/electron');
const CHAT = path.join(APP, 'src/main/chat');
const { validate } = require(path.join(CHAT, 'validate.js'));
const { scrub, htmlSnippetToText, capped } = require(path.join(CHAT, 'shape.js'));

let DatabaseService = null;
let T = null;
let loadError = null;
try {
  require(path.join(APP, 'node_modules/better-sqlite3'))(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
  T = require(path.join(CHAT, 'tools.js'));
} catch (error) {
  loadError = `better-sqlite3 unavailable under this Node: ${error.message.split('\n')[0]}`;
}

const built = DatabaseService
  ? buildDatabase([path.join(ROOT, 'tests/fixtures/make_query_db.py')])
  : { dbPath: null, reason: loadError, cleanup: () => {} };
const skip = built.reason || false;
const LIBRARY = '/Users/someone/Sermon Library';

let db = null;
test.before(async () => {
  if (skip) return;
  db = new DatabaseService(built.dbPath, LIBRARY);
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

async function call(name, input, database = () => db) {
  const tool = T.BY_NAME.get(name);
  assert.ok(tool, name);
  return T.runTool(tool, input, { database });
}

async function data(name, input) {
  const result = await call(name, input);
  assert.equal(result.isError, false, `${name}: ${result.content}`);
  return JSON.parse(result.content);
}

/** Every string anywhere in a value, and every key */
function walk(value, visit, key = null) {
  visit(key, value);
  if (Array.isArray(value)) value.forEach((v) => walk(v, visit));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, visit, k);
}

// One call per tool, covering each
const CALLS = [
  ['search_sermons', { query: 'grace' }],
  ['search_sermons', { query: 'Romans 8' }],
  ['search_sermons', { query: 'Romans 8 predestination', include_archived: true, date_from: '2020', sort: 'newest' }],
  ['search_snippets', { query: 'prodigal' }],
  ['sermons_on_passage', { reference: 'Romans 8' }],
  ['list_topics', {}],
  ['browse_topics', { topics: ['Grace'] }],
  ['list_sermons', { location: 'OGBC', sort: 'oldest' }],
  ['list_sermons', { book: 'Rom' }],
  ['scripture_coverage', {}],
  ['scripture_coverage', { book: 'Romans' }],
  ['scripture_coverage', { book: 'Romans', chapter: 8 }],
  ['list_series', {}],
  ['list_locations', {}],
  ['library_overview', {}],
  ['get_sermon', { id: 1 }],
  ['get_sermon_text', { id: 2 }],
];

test('the tool list: unique names, schemas the API takes, within the strict-mode limits', () => {
  const names = T.TOOLS.map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
  let optional = 0;
  let strict = 0;
  for (const tool of T.TOOLS) {
    assert.match(tool.name, /^[a-z_]{1,64}$/);
    assert.ok(tool.description.length > 40, tool.name);
    const def = T.toolDefinition(tool);
    assert.deepEqual(Object.keys(def.input_schema).sort(), ['additionalProperties', 'properties', 'required', 'type']);
    assert.equal(def.input_schema.additionalProperties, false);
    walk(def.input_schema, (key) => {
      // Not supported by strict mode (grammar-constrained sampling)
      assert.ok(!['minimum', 'maximum', 'minLength', 'maxLength', 'maxItems', 'pattern', 'oneOf'].includes(key), `${tool.name}: ${key}`);
    });
    for (const [, sub] of Object.entries(def.input_schema.properties)) {
      if (sub.type === 'object') assert.equal(sub.additionalProperties, false);
    }
    if (def.strict) {
      strict++;
      optional += Object.keys(def.input_schema.properties).filter((k) => !def.input_schema.required.includes(k)).length;
    }
  }
  assert.ok(strict <= 20, `${strict} strict tools`);
  assert.ok(optional <= 24, `${optional} optional parameters across strict tools`);
  for (const [name] of CALLS) assert.ok(T.BY_NAME.has(name));
  // examine_sermons needs a client: tests/js/chat_examine.test.js
  assert.deepEqual([...new Set(CALLS.map(([n]) => n)), 'examine_sermons'].sort(), names.slice().sort());
});

for (const [name, input] of CALLS) {
  test(`${name} ${JSON.stringify(input)}: runs, and nothing in it is a path`, { skip }, async () => {
    const result = await call(name, input);
    assert.equal(result.isError, false, result.content);
    const value = JSON.parse(result.content);
    walk(value, (key, v) => {
      assert.ok(!['absolutePath', 'filepath', 'folderPath', 'file_hash', 'apiKey'].includes(key), `${name}: key ${key}`);
      if (typeof v === 'string') {
        assert.ok(!v.includes(LIBRARY), `${name}: ${v}`);
        assert.ok(!/^(\/|[A-Za-z]:\\)/.test(v), `${name}: absolute path ${v}`);
        assert.ok(!/\.docx$/i.test(v) || key === 'filename', `${name}: a document path in ${key}`);
      }
    });
  });
}

test('search_sermons: ranked sermons with summaries, and the passage part', { skip }, async () => {
  const words = await data('search_sermons', { query: 'grace' });
  assert.equal(words.read_as.words, 'grace');
  assert.ok(words.text.total >= 1);
  const hit = words.text.sermons[0];
  for (const key of ['id', 'title', 'date', 'snippet', 'matched_in']) assert.ok(key in hit, key);
  assert.doesNotMatch(hit.snippet, /<mark>|&amp;/);
  const passage = await data('search_sermons', { query: 'Romans 8' });
  assert.equal(passage.passage.display, 'Romans 8');
  assert.ok(passage.passage.sermons.every((s) => s.role && s.cites.length));
  assert.ok(!passage.passage.sermons.some((s) => s.id === 4), 'archived left out');
  const withArchived = await data('search_sermons', { query: 'Romans 8', include_archived: true });
  assert.ok(withArchived.passage.sermons.some((s) => s.id === 4 && s.archived));
  const summarised = passage.passage.sermons.find((s) => s.id === 1);
  assert.equal(typeof summarised.summary, 'string');
});

test('search_sermons: limit caps each section and says so', { skip }, async () => {
  const all = await data('search_sermons', { query: 'Romans 8', include_archived: true });
  assert.ok(all.passage.total >= 2);
  const one = await data('search_sermons', { query: 'Romans 8', include_archived: true, limit: 1 });
  assert.equal(one.passage.sermons.length, 1);
  assert.equal(one.passage.truncated, true);
  assert.equal(one.passage.total, all.passage.total);
});

test('sermons_on_passage: roles narrow it; an unreadable passage is an error', { skip }, async () => {
  const all = await data('sermons_on_passage', { reference: 'Romans 8' });
  const main = await data('sermons_on_passage', { reference: 'Romans 8', roles: ['main'] });
  assert.ok(main.sermons.every((s) => s.role === 'main'));
  assert.ok(main.total <= all.total);
  const bad = await call('sermons_on_passage', { reference: 'not a passage at all' });
  assert.equal(bad.isError, true);
});

test('list_sermons and scripture_coverage take a book by name; an unknown one is an error', { skip }, async () => {
  const romans = await data('list_sermons', { book: 'Rom' });
  assert.deepEqual(romans.sermons.map((s) => s.id).sort(), [1, 2, 3, 8, 9]); // the fixture's Romans citations
  const john = await data('scripture_coverage', { book: 'Jn' });
  assert.equal(john.book, 'John');
  assert.equal(john.chapters.length, 21);
  assert.ok(john.never_cited.includes(1));
  assert.ok(!john.never_cited.includes(3));
  const verses = await data('scripture_coverage', { book: 'Romans', chapter: 8 });
  assert.equal(verses.chapter, 8);
  assert.ok(verses.verses.find((v) => v.verse === 28).sermons >= 1);
  assert.equal((await data('scripture_coverage', {})).books.length, 66);
  assert.equal((await call('list_sermons', { book: 'Hezekiah' })).isError, true);
  assert.equal((await call('scripture_coverage', { chapter: 3 })).isError, true);
});

test('list_sermons: filters, limit and truncated', { skip }, async () => {
  const ogbc = await data('list_sermons', { location: 'OGBC' });
  assert.ok(ogbc.sermons.every((s) => s.location === 'OGBC'));
  const two = await data('list_sermons', { limit: 2 });
  assert.equal(two.sermons.length, 2);
  assert.equal(two.truncated, true);
  assert.equal(two.total, 9); // archived left out
  const dated = await data('list_sermons', { date_from: '2023', date_to: '2024' });
  assert.deepEqual(dated.sermons.map((s) => s.id).sort(), [1, 2]);
  const bad = await call('list_sermons', { date_from: 'last spring' });
  assert.equal(bad.isError, true);
  assert.match(bad.content, /dateFrom|date/i);
});

test('get_sermon: the detail without paths; get_sermon_text pages; unknown ids are errors', { skip }, async () => {
  const sermon = await data('get_sermon', { id: 1 });
  assert.equal(sermon.id, 1);
  assert.ok(Array.isArray(sermon.citations));
  assert.equal(sermon.series.name, 'Romans Road');
  assert.ok(sermon.series.sermons.some((s) => s.this));
  assert.ok(sermon.text_chars > 0);
  const text = await data('get_sermon_text', { id: 2 });
  assert.equal(text.next_offset, null);
  assert.match(text.text, /prodigal/);
  for (const name of ['get_sermon', 'get_sermon_text']) {
    const missing = await call(name, { id: 999 });
    assert.equal(missing.isError, true);
    assert.match(missing.content, /no sermon with id 999/);
  }
  const none = await data('get_sermon_text', { id: 10 });
  assert.match(none.note, /No text/);
});

test('browse_topics: names in any case or by alias; no topic found is an error, not the whole library', { skip }, async () => {
  const grace = await data('browse_topics', { topics: ['grace'] });
  assert.deepEqual(grace.topics, ['Grace']);
  assert.ok(grace.total >= 1 && grace.total < 9);
  db.statement("INSERT INTO topic_aliases (alias, topic_id) SELECT 'Unmerited Favour', id FROM topics WHERE name = 'Grace'").run();
  try {
    const aliased = await data('browse_topics', { topics: ['unmerited favour'] });
    assert.deepEqual([aliased.topics, aliased.total], [['Grace'], grace.total]);
  } finally {
    db.statement("DELETE FROM topic_aliases WHERE alias = 'Unmerited Favour'").run();
  }
  const unknown = await call('browse_topics', { topics: ['Forgivness'] });
  assert.equal(unknown.isError, true);
  assert.match(unknown.content, /No topic is called “Forgivness”/);
  assert.equal((await call('browse_topics', { topics: [' '] })).isError, true);
  const partly = await data('browse_topics', { topics: ['Grace', 'Nope'] });
  assert.deepEqual(partly.not_topics, ['Nope']);
});

test('get_sermon: text length without reading the text; archived series parts left out', { skip }, async () => {
  const withText = await data('get_sermon', { id: 2 });
  const page = await data('get_sermon_text', { id: 2, max_chars: 30000 });
  assert.equal(withText.text_chars, page.total_chars);
  assert.equal((await data('get_sermon', { id: 10 })).text_chars, 0);
  db.statement('UPDATE sermons SET archived = 1 WHERE id = 9').run();
  try {
    const one = await data('get_sermon', { id: 1 });
    assert.deepEqual(one.series.sermons.map((s) => s.id), [1, 3]);
  } finally {
    db.statement('UPDATE sermons SET archived = 0 WHERE id = 9').run();
  }
});

test('list_sermons by topic: any case, an alias, or an error for no such topic', { skip }, async () => {
  const grace = await data('list_sermons', { topic: 'GRACE' });
  assert.ok(grace.total >= 1);
  db.statement("INSERT INTO topic_aliases (alias, topic_id) SELECT 'Unmerited Favour', id FROM topics WHERE name = 'Grace'").run();
  try {
    assert.equal((await data('list_sermons', { topic: 'unmerited favour' })).total, grace.total);
  } finally {
    db.statement("DELETE FROM topic_aliases WHERE alias = 'Unmerited Favour'").run();
  }
  const unknown = await call('list_sermons', { topic: 'Forgivness' });
  assert.equal(unknown.isError, true);
  assert.match(unknown.content, /No topic is called “Forgivness”/);
});

test('get_sermon’s text length counts as get_sermon_text does (UTF-16), and empty text is none', { skip }, async () => {
  const original = db.statement('SELECT body FROM sermon_text WHERE sermon_id = 2').get().body;
  try {
    db.statement('UPDATE sermon_text SET body = ? WHERE sermon_id = 2').run(`${original} 🙏🙏`);
    const page = await data('get_sermon_text', { id: 2 });
    assert.equal((await data('get_sermon', { id: 2 })).text_chars, page.total_chars);
    db.statement("UPDATE sermon_text SET body = '' WHERE sermon_id = 2").run();
    assert.equal((await data('get_sermon', { id: 2 })).text_chars, 0);
    assert.match((await data('get_sermon_text', { id: 2 })).note, /No text/);
  } finally {
    db.statement('UPDATE sermon_text SET body = ? WHERE sermon_id = 2').run(original);
  }
});

test('bad inputs come back as errors Claude can act on', { skip }, async () => {
  const cases = [
    ['get_sermon', {}, /id is required/],
    ['get_sermon', { id: '1' }, /id must be a whole number/],
    ['get_sermon', { id: 1, extra: true }, /unknown field "extra"/],
    ['search_sermons', { query: 5 }, /query must be text/],
    ['browse_topics', { topics: 'Grace' }, /topics must be a list/],
    ['sermons_on_passage', { reference: 'Romans 8', roles: ['primary'] }, /roles\[0\] must be one of/],
    ['search_sermons', null, /query is required/],
  ];
  for (const [name, input, message] of cases) {
    const result = await call(name, input);
    assert.equal(result.isError, true, name);
    assert.match(result.content, message);
  }
});

test('an optional field sent as null is left out; a required one is still required', () => {
  const schema = { type: 'object', properties: { query: { type: 'string' }, series_id: { type: 'integer' } }, required: ['query'], additionalProperties: false };
  assert.deepEqual(validate(schema, { query: 'grief', series_id: null }), { ok: true, value: { query: 'grief' } });
  assert.match(validate(schema, { query: null }).error, /query must be text/);
});

test('enum values match whatever their case, given back as the schema spells them', () => {
  const schema = { type: 'object', properties: { sort: { type: 'string', enum: ['newest', 'oldest'] } }, required: [], additionalProperties: false };
  assert.deepEqual(validate(schema, { sort: 'Newest' }), { ok: true, value: { sort: 'newest' } });
});

test('no database, or one that needs upgrading, is an error, not an exception', { skip }, async () => {
  const none = await call('list_series', {}, () => null);
  assert.deepEqual([none.isError, none.content], [true, 'No library database is open']);
  const closed = await call('list_series', {}, () => ({ isConnected: () => false }));
  assert.equal(closed.isError, true);
  const old = await call('list_series', {}, () => ({ isConnected: () => true, getSchemaStatus: () => ({ needsUpgrade: true }) }));
  assert.match(old.content, /needs an upgrade/);
  const failing = await call('list_series', {}, () => { throw new Error('disk gone'); });
  assert.match(failing.content, /disk gone/);
});

test('the database is looked up for every call (a file swapped in by OneDrive is used)', { skip }, async () => {
  let lookups = 0;
  await call('list_series', {}, () => { lookups++; return db; });
  await call('list_locations', {}, () => { lookups++; return db; });
  assert.equal(lookups, 2);
});

test('scrub drops path keys at any depth; snippets lose their markup', () => {
  assert.deepEqual(scrub({ a: 1, absolutePath: '/x', nested: [{ filepath: 'a.docx', ok: 'yes' }], series: { folderPath: 'S/x', name: 'n' } }),
    { a: 1, nested: [{ ok: 'yes' }], series: { name: 'n' } });
  assert.equal(htmlSnippetToText('Wash me &amp; I shall be <mark>whiter</mark> than snow &lt;3 «x»'), 'Wash me & I shall be «whiter» than snow <3 "x"');
  assert.deepEqual(capped([1, 2, 3], 2), { items: [1, 2], total: 3, truncated: true });
});
