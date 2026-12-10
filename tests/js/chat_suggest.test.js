'use strict';

// "Suggest questions" (src/main/chat/suggest.js, chat:suggestQuestions): one
// structured-output request with a summary of the library, through the real
// SDK with fetch answering from a script (helpers/anthropic_stub.js), over
// the query fixture (tests/fixtures/make_query_db.py). Skipped when Python or
// better-sqlite3 (built for this Node) is unavailable.
// Run: node --test tests/js/chat_suggest.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { ROOT, buildDatabase } = require('./helpers/python_db');
const { stubAnthropic, message, httpError } = require('./helpers/anthropic_stub');

const APP = path.join(ROOT, 'src/Application/App/electron');
const CHAT = path.join(APP, 'src/main/chat');
const S = require(path.join(CHAT, 'suggest.js'));

let DatabaseService = null;
let loadError = null;
try {
  require(path.join(APP, 'node_modules/better-sqlite3'))(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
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

const QUESTIONS = {
  questions: [
    { question: '  Have I used the lost sheep  before? ', shows: 'Finds a reused illustration' },
    { question: 'have i used the lost sheep before?', shows: 'duplicate' },
    { question: 'Which parts of Romans have I never preached?', shows: 'Scripture gaps' },
    { question: '', shows: 'empty' },
  ],
};

test('one request: the library summarised, structured output, low effort; the questions tidied', { skip }, async () => {
  const stub = stubAnthropic([message({ text: JSON.stringify(QUESTIONS), usage: { input_tokens: 3000, output_tokens: 300 } })]);
  const result = await S.suggestQuestions({ client: stub.client, model: 'claude-opus-5-5', database: () => db });
  assert.deepEqual(result.questions, [
    { question: 'Have I used the lost sheep before?', shows: 'Finds a reused illustration' },
    { question: 'Which parts of Romans have I never preached?', shows: 'Scripture gaps' },
  ]);
  assert.deepEqual(result.usage, { input: 3000, output: 300 });
  const [{ body }] = stub.requests;
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(body.tools, undefined);
  assert.equal(body.output_config.effort, 'low');
  assert.deepEqual(body.output_config.format, { type: 'json_schema', schema: S.SUGGEST_SCHEMA });
  const prompt = body.messages[0].content;
  assert.match(prompt, /<library>[\s\S]*"overview"[\s\S]*<\/library>/);
  assert.match(prompt, /"topics"/);
  assert.doesNotMatch(prompt, /\/library\/|filepath|file_hash/); // no paths or hashes
});

test('Haiku: thinking off; a refusal, a cut-off or nothing usable is an error', { skip }, async () => {
  const haiku = stubAnthropic([message({ text: JSON.stringify(QUESTIONS) })]);
  await S.suggestQuestions({ client: haiku.client, model: 'claude-haiku-5-5', database: () => db });
  assert.deepEqual(haiku.requests[0].body.thinking, { type: 'disabled' });
  const cases = [
    [message({ text: '{}', stop: 'refusal' }), /declined/],
    [message({ text: '{"questions": [', stop: 'max_tokens' }), /cut off/],
    [message({ text: 'not json' }), /unreadable/],
    [message({ text: '{"questions": []}' }), /No questions/],
  ];
  for (const [answer, message] of cases) {
    const stub = stubAnthropic([answer]);
    await assert.rejects(S.suggestQuestions({ client: stub.client, model: 'claude-opus-5-5', database: () => db }), message);
  }
});

test('no library open: an error before any request', async () => {
  const stub = stubAnthropic([]);
  await assert.rejects(S.suggestQuestions({ client: stub.client, model: 'claude-opus-5-5', database: () => null }), /No library database is open/);
  assert.equal(stub.requests.length, 0);
});

test('the service: gated like asking; API errors in plain words', { skip }, async () => {
  const { createChatService } = require(path.join(CHAT, 'service.js'));
  const { createChatStore } = require(path.join(CHAT, 'store.js'));
  const store = createChatStore(path.join(os.tmpdir(), 'preachit-unused-chats'));
  const ON = { enableChat: true, enableClaudeIntegration: true, apiKey: 'sk-test', chatModel: 'claude-sonnet-5-5' };
  let stub = null;
  const svc = (config) => createChatService({ loadConfig: () => config, store, emit: () => {}, createClient: () => stub.client, database: () => db });

  stub = stubAnthropic([]);
  const off = await svc({ ...ON, enableChat: false }).suggestQuestions();
  assert.equal(off.success, false);
  assert.equal(off.reason, 'off');
  assert.equal(stub.requests.length, 0);

  stub = stubAnthropic([message({ text: JSON.stringify(QUESTIONS) })]);
  const ok = await svc(ON).suggestQuestions();
  assert.equal(ok.success, true);
  assert.equal(ok.data.model, 'claude-sonnet-5-5');
  assert.equal(stub.requests[0].body.model, 'claude-sonnet-5-5');

  stub = stubAnthropic([httpError(401, 'authentication_error', 'invalid x-api-key')]);
  const refused = await svc(ON).suggestQuestions();
  assert.match(refused.error, /API key was refused/);
});
