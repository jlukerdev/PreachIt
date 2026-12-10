'use strict';

// The chat's tool loop (src/main/chat/agent.js) through the real SDK tool
// runner, with fetch answering from a script (helpers/anthropic_stub.js) and
// the tools reading the query fixture (tests/fixtures/make_query_db.py):
// the event sequence, the requests sent (cache, effort, fallback, strict
// tools), history appended and never edited, stop, refusal, max_tokens, API
// errors and the step limit. Skipped when Python or better-sqlite3 (built for
// this Node) is unavailable.
// Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ROOT, buildDatabase } = require('./helpers/python_db');
const { stubAnthropic, reply, httpError } = require('./helpers/anthropic_stub');

const APP = path.join(ROOT, 'src/Application/App/electron');
const CHAT = path.join(APP, 'src/main/chat');

let DatabaseService = null;
let A = null;
let loadError = null;
try {
  require(path.join(APP, 'node_modules/better-sqlite3'))(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
  A = require(path.join(CHAT, 'agent.js'));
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

const clone = (value) => JSON.parse(JSON.stringify(value));

async function ask(script, options = {}) {
  const stub = stubAnthropic(script);
  const events = [];
  const controller = options.controller || new AbortController();
  const result = await A.runChat({
    client: stub.client,
    model: options.model || 'claude-opus-5-5',
    history: options.history || [],
    question: options.question || 'Have I preached on grace?',
    database: () => db,
    config: () => ({ examineModel: 'claude-haiku-5-5' }),
    emit: (event) => {
      events.push(event);
      if (options.onEvent) options.onEvent(event, controller);
    },
    signal: controller.signal,
    stillAvailable: options.stillAvailable,
    date: '2026-12-09',
  });
  return { result, events, requests: stub.requests, remaining: stub.remaining };
}

test('a question with two tool calls: streamed text, activity, the answer and the usage', { skip }, async () => {
  const { result, events, requests } = await ask([
    reply({ thinking: true, text: 'Let me look. ', tools: [{ id: 't1', name: 'search_sermons', input: { query: 'grace' } }, { id: 't2', name: 'get_sermon', input: { id: 1 } }] }),
    reply({ thinking: true, text: 'Yes: [[sermon:1]] and [[sermon:9]].', usage: { input_tokens: 50, output_tokens: 30, cache_read_input_tokens: 400 } }),
  ]);
  assert.equal(result.status, 'done');
  assert.equal(result.error, null);
  assert.equal(result.answer, 'Yes: [[sermon:1]] and [[sermon:9]].');
  assert.equal(requests.length, 2);

  const kinds = events.map((e) => e.type);
  assert.deepEqual(kinds.filter((k) => k === 'activity').length, 4); // started and finished, each
  const text = (step) => events.filter((e) => e.type === 'text' && e.step === step).map((e) => e.text).join('');
  assert.equal(text(0), 'Let me look. ');
  assert.equal(text(1), result.answer);
  assert.ok(kinds.indexOf('activity') > kinds.indexOf('text'), 'tools run after the text before them');

  assert.deepEqual(result.activity.map((a) => [a.id, a.tool, a.done]), [['t1', 'search_sermons', true], ['t2', 'get_sermon', true]]);
  assert.ok(result.activity[0].summary.total >= 1);
  assert.equal(result.activity[1].summary.title, 'Called and Justified');
  assert.equal(result.activity[1].summary.year, 2024);

  assert.deepEqual(result.usage, { input: 150, output: 50, cacheRead: 400, cacheWrite: 0, cacheWriteLong: 0, examineInput: 0, examineOutput: 0 });

  // The conversation: the question, Claude's reply as returned (thinking included), the tool results, the answer
  assert.deepEqual(result.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal(result.messages[0].content[0].text, 'Have I preached on grace?\n\n(Today is 2026-12-09.)');
  assert.equal(result.messages[1].content[0].type, 'thinking');
  assert.match(result.messages[1].content[0].signature, /^sig-\d+$/);
  const results = result.messages[2].content;
  assert.deepEqual(results.map((r) => r.tool_use_id), ['t1', 't2']);
  assert.ok(results.every((r) => !r.is_error));
  assert.equal(JSON.parse(results[1].content).title, 'Called and Justified');
});

test('the request: cached system prompt and conversation, effort, fallback, strict tools, no thread', { skip }, async () => {
  const { requests } = await ask([reply({ text: 'Nothing found.' })]);
  const [{ body, headers, url }] = requests;
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(body.stream, true);
  assert.equal(body.max_tokens, A.MAX_TOKENS);
  assert.deepEqual(body.output_config, { effort: A.DEFAULT_EFFORT });
  // Kept an hour, so a follow-up after a pause still reads the history from the cache
  assert.deepEqual(body.cache_control, { type: 'ephemeral', ttl: '1h' });
  assert.deepEqual(body.system[0].cache_control, { type: 'ephemeral', ttl: '1h' });
  assert.equal(body.fallbacks, 'default');
  assert.match(headers.get('anthropic-beta') || '', /server-side-fallback-2026-07-01/);
  assert.match(url, /\/v1\/messages/);
  assert.equal(body.thread, undefined);
  assert.equal(body.max_iterations, undefined, 'a runner setting, not sent');
  const names = body.tools.map((t) => t.name);
  assert.ok(names.includes('examine_sermons') && names.includes('search_sermons'));
  assert.equal(body.tools.find((t) => t.name === 'get_sermon').strict, true);
  assert.equal(body.tools.find((t) => t.name === 'search_sermons').strict, undefined);
  assert.ok(body.tools.every((t) => t.input_schema && t.input_schema.additionalProperties === false));
});

test('Haiku 5.5: effort, no fallback; an older model: neither, nor automatic caching', { skip }, async () => {
  const haiku = (await ask([reply({ text: 'ok' })], { model: 'claude-haiku-5-5' })).requests[0];
  assert.deepEqual(haiku.body.output_config, { effort: 'medium' });
  assert.equal(haiku.body.fallbacks, undefined);
  assert.doesNotMatch(haiku.headers.get('anthropic-beta') || '', /server-side-fallback/);
  const older = (await ask([reply({ text: 'ok' })], { model: 'claude-haiku-4-5' })).requests[0];
  assert.equal(older.body.output_config, undefined);
  assert.equal(older.body.cache_control, undefined);
  assert.deepEqual(older.body.system[0].cache_control, { type: 'ephemeral', ttl: '1h' });
});

test('usage: hour-long cache writes are counted apart, for their price', { skip }, async () => {
  const { result } = await ask([reply({
    text: 'ok',
    usage: { cache_creation_input_tokens: 900, cache_creation: { ephemeral_1h_input_tokens: 700, ephemeral_5m_input_tokens: 200 } },
  })]);
  assert.equal(result.usage.cacheWrite, 900);
  assert.equal(result.usage.cacheWriteLong, 700);
});

test('history: sent back exactly as stored, the new turn only appended', { skip }, async () => {
  const first = await ask([
    reply({ thinking: true, tools: [{ id: 'a1', name: 'list_series', input: {} }] }),
    reply({ thinking: true, text: 'Three series.' }),
  ], { question: 'What series are there?' });
  const stored = clone(first.result.messages);
  const second = await ask([reply({ text: 'Romans Road ran longest.' })], { history: clone(stored), question: 'Which ran longest?' });
  const sent = second.requests[0].body.messages;
  assert.deepEqual(sent.slice(0, stored.length), stored, 'earlier messages unchanged, thinking signatures included');
  assert.equal(sent.length, stored.length + 1);
  assert.match(sent.at(-1).content[0].text, /^Which ran longest\?/);
  // Within one answer each request extends the one before
  const [r1, r2] = first.requests.map((r) => r.body.messages);
  assert.deepEqual(r2.slice(0, r1.length), r1);
});

test('a bad tool input or a failing tool is an error result Claude sees, not a failed answer', { skip }, async () => {
  const { result } = await ask([
    reply({ tools: [{ id: 'b1', name: 'get_sermon', input: { id: 'one' } }, { id: 'b2', name: 'get_sermon', input: { id: 999 } }] }),
    reply({ text: 'I couldn’t find that sermon.' }),
  ]);
  assert.equal(result.status, 'done');
  const results = result.messages[2].content;
  assert.deepEqual(results.map((r) => r.is_error), [true, true]);
  assert.match(results[0].content, /id must be a whole number/);
  assert.match(results[1].content, /no sermon with id 999/);
  assert.match(result.activity[1].summary.error, /no sermon with id 999/);
});

test('stop while a tool runs: stopped, no more requests, every tool call answered', { skip }, async () => {
  const { result, requests, remaining } = await ask([
    reply({ text: 'Searching. ', tools: [{ id: 's1', name: 'search_sermons', input: { query: 'grace' } }] }),
    reply({ text: 'never sent' }),
  ], {
    onEvent: (event, controller) => {
      if (event.type === 'activity' && !event.activity.done) controller.abort();
    },
  });
  assert.equal(result.status, 'stopped');
  assert.equal(requests.length, 1);
  assert.equal(remaining(), 1);
  // A quick database read finishes anyway; its result is kept (the history stays valid either way)
  const last = result.messages.at(-1);
  assert.equal(last.role, 'user');
  assert.deepEqual(last.content.map((r) => r.tool_use_id), ['s1']);
  // 'Searching.' was a preamble to the tool call, not the answer
  assert.equal(result.answer, '');
  assert.ok(result.activity.every((a) => a.done));
});

test('stop landing inside the tool step: the preamble to the tool calls isn’t kept as the answer', { skip }, async () => {
  // A runner that fails the tool step itself on Stop (as a slow tool can),
  // before the next step starts
  const controller = new AbortController();
  const message = {
    content: [{ type: 'text', text: 'Let me check. ' }, { type: 'tool_use', id: 't1', name: 'search_sermons', input: { query: 'grace' } }],
    stop_reason: 'tool_use',
    usage: { input_tokens: 10, output_tokens: 5 },
  };
  const runner = {
    async *[Symbol.asyncIterator]() {
      const listeners = [];
      yield {
        on: (event, listener) => { if (event === 'text') listeners.push(listener); },
        finalMessage: async () => {
          for (const listener of listeners) listener('Let me check. ');
          return message;
        },
      };
    },
    generateToolResponse: async () => {
      controller.abort();
      throw new Error('Request was aborted.');
    },
  };
  const result = await A.runChat({
    client: { beta: { messages: { toolRunner: () => runner } } },
    model: 'claude-opus-5-5',
    history: [],
    question: 'Grace?',
    database: () => db,
    config: () => ({}),
    emit: () => {},
    signal: controller.signal,
    date: '2026-12-09',
  });
  assert.equal(result.status, 'stopped');
  assert.equal(result.answer, '');
  assert.deepEqual(result.messages.at(-1).content.map((r) => r.tool_use_id), ['t1']);
});

test('stop while the answer streams: stopped, the partial reply not kept', { skip }, async () => {
  const { result } = await ask([reply({ text: 'A long answer that is being written' })], {
    onEvent: (event, controller) => {
      if (event.type === 'text') controller.abort();
    },
  });
  assert.equal(result.status, 'stopped');
  assert.deepEqual(result.messages.map((m) => m.role), ['user']);
});

test('a refusal ends the answer without running its tools, and leaves the conversation as it was', { skip }, async () => {
  const { result, requests } = await ask([reply({ stop: 'refusal', tools: [{ id: 'r1', name: 'list_series', input: {} }] })]);
  assert.equal(result.status, 'refused');
  assert.match(result.error, /declined/);
  assert.equal(requests.length, 1);
  assert.equal(result.activity.length, 0);
  assert.deepEqual(result.messages, []);
  // Also after earlier steps, and with an empty reply (which the API wouldn't take back)
  const later = await ask([reply({ tools: [{ id: 'r2', name: 'list_series', input: {} }] }), reply({ stop: 'refusal' })]);
  assert.equal(later.result.status, 'refused');
  assert.deepEqual(later.result.messages, []);
});

test('the context window filled: cut off, saying to start a new chat', { skip }, async () => {
  const { result } = await ask([reply({ text: 'Half an answer', stop: 'model_context_window_exceeded' })]);
  assert.equal(result.status, 'max-tokens');
  assert.match(result.error, /start a new chat/);
  assert.equal(result.answer, 'Half an answer');
});

test('max_tokens: a cut-off tool call isn’t run; a cut-off answer is kept as far as it got', { skip }, async () => {
  const calls = await ask([reply({ text: 'Let me ', stop: 'max_tokens', tools: [{ id: 'm1', name: 'list_series', input: {} }] })]);
  assert.equal(calls.result.status, 'max-tokens');
  assert.equal(calls.result.activity.length, 0);
  assert.equal(calls.result.messages.at(-1).content[0].content, A.NOT_RUN);
  const long = await ask([reply({ text: 'A very long answer', stop: 'max_tokens' })]);
  assert.equal(long.result.status, 'max-tokens');
  assert.equal(long.result.answer, 'A very long answer');
  assert.match(long.result.error, /cut off/);
  assert.equal(long.result.messages.at(-1).role, 'assistant');
});

test('API errors become messages that say what to do', { skip }, async () => {
  const cases = [
    [httpError(401, 'invalid x-api-key', 'authentication_error'), /API key was refused/],
    [httpError(429, 'rate limited', 'rate_limit_error'), /rate limit/],
    [httpError(529, 'overloaded', 'overloaded_error'), /busy/],
    [httpError(404, 'model not found', 'not_found_error'), /claude-opus-5-5 isn’t available/],
    [httpError(400, 'messages: bad', 'invalid_request_error'), /refused the request: .*messages: bad/],
    [new TypeError('fetch failed'), /Couldn’t reach Anthropic/],
  ];
  for (const [entry, message] of cases) {
    const { result } = await ask([entry]);
    assert.equal(result.status, 'error');
    assert.match(result.error, message);
    assert.deepEqual(result.messages.map((m) => m.role), ['user']);
  }
});

test('stopped while the answer is written after a tool call: the answer is what was being written', { skip }, async () => {
  let texts = 0;
  const { result } = await ask([
    reply({ text: 'I will look. ', tools: [{ id: 'p1', name: 'list_series', input: {} }] }),
    reply({ text: 'Three series ran over the years and more' }),
  ], {
    onEvent: (event, controller) => {
      if (event.type === 'text' && event.step === 1 && ++texts === 2) controller.abort();
    },
  });
  assert.equal(result.status, 'stopped');
  // (the stub's reply arrives whole, so more of it may have been read before the stop)
  assert.match(result.answer, /^Three series /);
});

test('turned off as the last step finishes: the finished answer stands', { skip }, async () => {
  const { result } = await ask([reply({ text: 'Done.' })], { stillAvailable: () => false });
  assert.deepEqual([result.status, result.error, result.answer], ['done', null, 'Done.']);
});

test('the chat turned off between steps stops the loop', { skip }, async () => {
  let available = true;
  const { result, requests } = await ask([
    () => {
      available = false;
      return reply({ tools: [{ id: 'o1', name: 'list_series', input: {} }] });
    },
    reply({ text: 'never sent' }),
  ], { stillAvailable: () => available });
  assert.equal(result.status, 'stopped');
  assert.match(result.error, /turned off/);
  assert.equal(requests.length, 1);
  assert.equal(result.activity.length, 0);
});

test('the step limit: no tools run on the last step, and the answer says it stopped', { skip }, async () => {
  const script = Array.from({ length: A.MAX_ITERATIONS + 2 }, (_, i) => reply({ tools: [{ id: `l${i}`, name: 'list_locations', input: {} }] }));
  const { result, requests } = await ask(script);
  assert.equal(requests.length, A.MAX_ITERATIONS);
  assert.equal(result.status, 'error');
  assert.match(result.error, /Stopped after 25 steps/);
  assert.equal(result.activity.length, A.MAX_ITERATIONS - 1);
  assert.equal(result.messages.at(-1).content[0].content, A.NOT_RUN);
});

test('summaries for the activity lines', () => {
  assert.deepEqual(A.summarize('search_sermons', { text: { total: 4 }, passage: { total: 7 } }), { total: 7 });
  assert.deepEqual(A.summarize('list_sermons', { total: 60, truncated: true }), { total: 60, truncated: true });
  assert.deepEqual(A.summarize('get_sermon_text', { title: 'T', date: '2019-04-01' }), { title: 'T', year: 2019 });
  assert.deepEqual(A.summarize('examine_sermons', { checked: 38, counts: { yes: 3, partly: 2, no: 33, unknown: 0 } }), { count: 5, total: 38 });
  assert.deepEqual(A.summarize('library_overview', { totals: {} }), {});
});
