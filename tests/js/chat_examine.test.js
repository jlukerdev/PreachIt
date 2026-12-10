'use strict';

// examine_sermons (src/main/chat/examine.js) with a stubbed Anthropic client,
// against the query fixture (tests/fixtures/make_query_db.py: sermons 1-9 have
// text, 10 has none): the concurrency limit, the cap, one sermon failing or
// refused, abort, the configured model on every request, progress and usage.
// Skipped when Python or better-sqlite3 (built for this Node) is unavailable.
// Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ROOT, buildDatabase } = require('./helpers/python_db');

const APP = path.join(ROOT, 'src/Application/App/electron');
const CHAT = path.join(APP, 'src/main/chat');
const models = require(path.join(CHAT, 'models.js'));

let DatabaseService = null;
let E = null;
let T = null;
let loadError = null;
try {
  require(path.join(APP, 'node_modules/better-sqlite3'))(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
  E = require(path.join(CHAT, 'examine.js'));
  T = require(path.join(CHAT, 'tools.js'));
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

const WITH_TEXT = [1, 2, 3, 4, 5, 6, 7, 8, 9];

/** The sermon id a request is for, from its prompt */
const titleOf = (params) => /Sermon: “([^”]*)”/.exec(params.messages[0].content)[1];

function verdict(relevant, quote = '', note = 'A note') {
  return {
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify({ relevant, quote, note }) }],
    usage: { input_tokens: 100, output_tokens: 10 },
  };
}

/**
 * A client whose create() answers with respond(params), after `delay` ms;
 * it records every request and how many ran at once.
 */
function stubClient(respond = () => verdict('no'), { delay = 5 } = {}) {
  const stub = { calls: [], inFlight: 0, maxInFlight: 0 };
  stub.beta = {
    messages: {
      create: (params, options = {}) => {
        stub.calls.push({ params, options });
        stub.inFlight++;
        stub.maxInFlight = Math.max(stub.maxInFlight, stub.inFlight);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            stub.inFlight--;
            try {
              resolve(respond(params));
            } catch (error) {
              reject(error);
            }
          }, delay);
          if (options.signal) {
            options.signal.addEventListener('abort', () => {
              clearTimeout(timer);
              stub.inFlight--;
              const error = new Error('Request was aborted.');
              error.name = 'APIUserAbortError';
              reject(error);
            }, { once: true });
          }
        });
      },
    },
  };
  return stub;
}

function run(input, ctx) {
  return T.runTool(E.EXAMINE_TOOL, input, { database: () => db, ctx });
}

async function examine(input, ctx) {
  const result = await run(input, ctx);
  assert.equal(result.isError, false, result.content);
  return JSON.parse(result.content);
}

test('the tool: in the list, strict, after the cheaper tools', { skip }, () => {
  assert.equal(T.TOOLS.at(-1), E.EXAMINE_TOOL);
  assert.equal(T.BY_NAME.get('examine_sermons'), E.EXAMINE_TOOL);
  assert.equal(T.toolDefinition(E.EXAMINE_TOOL).strict, true);
});

test('one request per sermon, at most five at once, results yes first', { skip }, async () => {
  const relevance = { 1: 'yes', 2: 'partly', 3: 'no' };
  const ids = Object.fromEntries(WITH_TEXT.map((id) => [db.statement('SELECT title FROM v_sermons WHERE id = ?').get(id).title, id]));
  const client = stubClient((params) => {
    const id = ids[titleOf(params)];
    return verdict(relevance[id] ?? 'no', id === 1 ? 'All things work together for good.' : 'came home');
  });
  const out = await examine({ sermon_ids: WITH_TEXT, question: 'Does it speak of grace?' }, { client, config: () => ({}) });
  assert.equal(client.calls.length, 9);
  assert.ok(client.maxInFlight <= E.EXAMINE_CONCURRENCY, `${client.maxInFlight} at once`);
  assert.ok(client.maxInFlight > 1, 'runs in parallel');
  assert.deepEqual(out.results.map((r) => r.id).slice(0, 2), [1, 2]);
  assert.deepEqual(out.counts, { yes: 1, partly: 1, no: 7, unknown: 0 });
  assert.equal(out.checked, 9);
  assert.equal(out.results[0].quote, 'All things work together for good.');
  assert.equal(out.results[0].quote_not_found, undefined);
  assert.ok(out.results.filter((r) => r.relevant === 'no').every((r) => !('quote' in r)), 'no quotes for "no"');
  const prompt = client.calls[0].params.messages[0].content;
  assert.match(prompt, /Question: Does it speak of grace\?/);
  assert.match(prompt, /<sermon>\n[^]+\n<\/sermon>/);
});

test('each request uses examineModel from the config, read again for every call', { skip }, async () => {
  const client = stubClient();
  let config = { examineModel: 'claude-sonnet-5-5' };
  const out = await examine({ sermon_ids: [1, 2], question: 'q' }, { client, config: () => config });
  assert.equal(out.model, 'claude-sonnet-5-5');
  assert.ok(client.calls.every((c) => c.params.model === 'claude-sonnet-5-5'));
  config = { examineModel: 'claude-haiku-5-5' };
  await examine({ sermon_ids: [3], question: 'q' }, { client, config: () => config });
  assert.equal(client.calls.at(-1).params.model, 'claude-haiku-5-5');
  await examine({ sermon_ids: [3], question: 'q' }, { client, config: () => ({}) });
  assert.equal(client.calls.at(-1).params.model, E.DEFAULT_EXAMINE_MODEL);
});

test('the request: structured output; Haiku without fallback or thinking, Opus and Sonnet with the fallback', { skip }, async () => {
  const client = stubClient();
  await examine({ sermon_ids: [1], question: 'q' }, { client, config: () => ({ examineModel: 'claude-haiku-5-5' }) });
  const haiku = client.calls.at(-1).params;
  assert.deepEqual(haiku.output_config.format, { type: 'json_schema', schema: E.VERDICT_SCHEMA });
  assert.deepEqual(haiku.thinking, { type: 'disabled' });
  assert.equal(haiku.output_config.effort, 'low', 'thinking turns off only at effort high or below');
  assert.ok(haiku.max_tokens <= 4000);
  assert.equal('fallbacks' in haiku, false);
  assert.equal('betas' in haiku, false);
  for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5']) {
    await examine({ sermon_ids: [1], question: 'q' }, { client, config: () => ({ examineModel: model }) });
    const params = client.calls.at(-1).params;
    assert.equal(params.fallbacks, 'default');
    assert.deepEqual(params.betas, [models.FALLBACK_BETA]);
    assert.equal('thinking' in params, false, `${model} can't turn thinking off`);
    assert.equal(params.output_config.effort, 'low');
    assert.ok(params.max_tokens >= 16000, 'room to think as well as answer');
  }
  assert.equal(models.supportsFallback('claude-haiku-5-5'), false);
  assert.equal(models.supportsFallback('some-new-model'), false);
  await examine({ sermon_ids: [1], question: 'q' }, { client, config: () => ({ examineModel: 'some-new-model' }) });
  const unknown = client.calls.at(-1).params;
  assert.deepEqual([unknown.output_config.effort, unknown.thinking, unknown.fallbacks], [undefined, undefined, undefined]);
});

test('more than the cap is an error before any request; none at all too', { skip }, async () => {
  const client = stubClient();
  const many = Array.from({ length: E.EXAMINE_CAP + 1 }, (_, i) => i + 1);
  const over = await run({ sermon_ids: many, question: 'q' }, { client });
  assert.equal(over.isError, true);
  assert.match(over.content, /At most 50 sermons at a time \(51 given\)/);
  assert.equal((await run({ sermon_ids: [], question: 'q' }, { client })).isError, true);
  assert.equal((await run({ sermon_ids: [1], question: '  ' }, { client })).isError, true);
  assert.equal((await run({ sermon_ids: [1], question: 'q' }, {})).isError, true, 'no client');
  assert.equal(client.calls.length, 0);
  // Repeated ids count once
  const twice = await examine({ sermon_ids: [1, 1, 2], question: 'q' }, { client });
  assert.equal(twice.checked, 2);
});

test('one sermon failing, refused or cut off is "unknown" with the reason; the rest are checked', { skip }, async () => {
  const titles = Object.fromEntries([1, 2, 3, 6].map((id) => [db.statement('SELECT title FROM v_sermons WHERE id = ?').get(id).title, id]));
  const client = stubClient((params) => {
    const id = titles[titleOf(params)];
    if (id === 1) throw Object.assign(new Error('529 Overloaded'), { status: 529 });
    if (id === 2) return { stop_reason: 'refusal', content: [], usage: { input_tokens: 50, output_tokens: 0 } };
    if (id === 3) return { stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"rel' }], usage: { input_tokens: 50, output_tokens: 4000 } };
    return verdict('yes', 'Ye must be born again');
  });
  const out = await examine({ sermon_ids: [1, 2, 3, 6, 10, 999, 0, -4], question: 'q' }, { client });
  const by = Object.fromEntries(out.results.map((r) => [r.id, r]));
  assert.equal(by[6].relevant, 'yes');
  assert.deepEqual([by[1].relevant, by[2].relevant, by[3].relevant], ['unknown', 'unknown', 'unknown']);
  assert.match(by[1].note, /The check failed: 529 Overloaded/);
  assert.match(by[2].note, /declined/);
  assert.match(by[3].note, /cut off/);
  assert.match(by[10].note, /No text/);
  assert.match(by[999].note, /no sermon with id 999/);
  assert.match(by[0].note, /no sermon with id 0/);
  assert.equal(client.calls.length, 4, 'no request for a sermon without text or one that is gone');
  assert.deepEqual(out.counts, { yes: 1, partly: 0, no: 0, unknown: 7 });
});

test('a quote not in the text is flagged; a long sermon says how much was read', { skip }, async () => {
  const original = db.statement('SELECT body FROM sermon_text WHERE sermon_id = 2').get().body;
  const long = `${original}\n${'And the father ran to meet him on the road. '.repeat(1500)}`;
  db.statement('UPDATE sermon_text SET body = ? WHERE sermon_id = 2').run(long);
  try {
    const client = stubClient(() => verdict('yes', 'The father  ran to meet him.'));
    const out = await examine({ sermon_ids: [2], question: 'q' }, { client });
    const [result] = out.results;
    assert.equal(result.quote_not_found, undefined, 'whitespace and case don’t matter');
    assert.equal(result.total_chars, long.length);
    assert.ok(result.read_chars <= E.EXAMINE_TEXT_CHARS && result.read_chars > E.EXAMINE_TEXT_CHARS - 200);
    assert.match(client.calls[0].params.messages[0].content, /the first \d+ of \d+ characters/);
    const invented = stubClient(() => verdict('yes', 'The elder brother was angry.'));
    assert.equal((await examine({ sermon_ids: [2], question: 'q' }, { client: invented })).results[0].quote_not_found, true);
    const skipping = stubClient(() => verdict('yes', 'The prodigal son came home … the father ran to meet him...'));
    assert.equal((await examine({ sermon_ids: [2], question: 'q' }, { client: skipping })).results[0].quote_not_found, undefined);
    const halfInvented = stubClient(() => verdict('yes', 'The prodigal son came home ... and wept'));
    assert.equal((await examine({ sermon_ids: [2], question: 'q' }, { client: halfInvented })).results[0].quote_not_found, true);
  } finally {
    db.statement('UPDATE sermon_text SET body = ? WHERE sermon_id = 2').run(original);
  }
});

test('progress after each sermon, and usage for every response', { skip }, async () => {
  const client = stubClient();
  const progress = [];
  const usage = [];
  await examine({ sermon_ids: [1, 2, 3], question: 'q' }, {
    client,
    config: () => ({ examineModel: 'claude-haiku-5-5' }),
    onProgress: (p) => progress.push(p.message),
    onUsage: (u, model) => usage.push([u, model]),
  });
  assert.deepEqual(progress, ['Checked 0 of 3 sermons', 'Checked 1 of 3 sermons', 'Checked 2 of 3 sermons', 'Checked 3 of 3 sermons']);
  assert.equal(usage.length, 3);
  assert.deepEqual(usage[0], [{ input: 100, output: 10 }, 'claude-haiku-5-5']);
  assert.equal(E.progressMessage(1, 1), 'Checked 1 of 1 sermon');
});

test('a sermon whose text is empty isn’t sent', { skip }, async () => {
  const original = db.statement('SELECT body FROM sermon_text WHERE sermon_id = 3').get().body;
  db.statement("UPDATE sermon_text SET body = '  ' WHERE sermon_id = 3").run();
  try {
    const client = stubClient();
    const out = await examine({ sermon_ids: [3], question: 'q' }, { client });
    assert.equal(client.calls.length, 0);
    assert.equal(out.results[0].relevant, 'unknown');
  } finally {
    db.statement('UPDATE sermon_text SET body = ? WHERE sermon_id = 3').run(original);
  }
});

test('an error outside one sermon’s check stops the rest from starting', { skip }, async () => {
  const client = stubClient(() => verdict('no'), { delay: 5 });
  let reports = 0;
  const result = await run({ sermon_ids: WITH_TEXT, question: 'q' }, {
    client,
    onProgress: () => {
      reports++;
      if (reports === 2) throw new Error('progress failed');
    },
  });
  assert.equal(result.isError, true);
  const started = client.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(client.calls.length, started, 'nothing started after it returned');
  assert.ok(started < WITH_TEXT.length);
});

test('abort: requests in flight are cancelled, no more start, and the call rejects', { skip }, async () => {
  const controller = new AbortController();
  const client = stubClient(() => verdict('no'), { delay: 40 });
  const usage = [];
  const pending = run({ sermon_ids: WITH_TEXT, question: 'q' }, { client, signal: controller.signal, onUsage: (u) => usage.push(u) });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(client.calls.length, E.EXAMINE_CONCURRENCY);
  controller.abort();
  await assert.rejects(pending);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(client.calls.length, E.EXAMINE_CONCURRENCY, 'nothing started after the abort');
  assert.ok(client.calls.every((c) => c.options.signal === controller.signal));
  assert.equal(usage.length, 0);
  assert.equal(client.inFlight, 0);
});
