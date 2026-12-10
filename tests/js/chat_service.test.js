'use strict';

// The chat's main-process side without Electron: chat:send refused unless the
// chat is available, a running answer stopped when Claude is turned off, and
// the chat store (one JSON file per conversation under the config folder).
// Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHAT = path.resolve(__dirname, '../../src/Application/App/electron/src/main/chat');
const { createChatService } = require(path.join(CHAT, 'service.js'));
const { createChatStore, titleFrom } = require(path.join(CHAT, 'store.js'));

const ON = { enableChat: true, enableClaudeIntegration: true, apiKey: 'sk-ant-test-1234', chatModel: 'claude-opus-5-5' };

function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-chats-'));
  try {
    return fn(path.join(dir, 'chats'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function service(config, extra = {}) {
  const events = [];
  const store = extra.store || createChatStore(path.join(os.tmpdir(), 'preachit-unused-chats'));
  const svc = createChatService({ loadConfig: () => config, store, emit: (e) => events.push(e), ...extra });
  return { svc, events };
}

test('chat:send is refused for each reason the chat is unavailable, naming it', async () => {
  const cases = [
    [{ ...ON, enableChat: false }, 'off', /Turn on Ask your library/],
    [{ ...ON, enableClaudeIntegration: false }, 'claude-off', /Claude is turned off/],
    [{ ...ON, apiKey: '' }, 'no-key', /Add an API key/],
  ];
  for (const [config, reason, message] of cases) {
    const { svc } = service(config);
    const result = await svc.send({ question: 'Have I preached on grief?' });
    assert.equal(result.success, false);
    assert.equal(result.reason, reason);
    assert.match(result.error, message);
  }
});

test('chat:send reads the config on every call, so turning Claude off applies at once', async () => {
  const config = { ...ON };
  const { svc } = service(config);
  config.enableClaudeIntegration = false;
  assert.equal((await svc.send({ question: 'x' })).reason, 'claude-off');
});

test('turning the chat off while it is available tells the window why; staying available does nothing', () => {
  const { svc, events } = service(ON);
  assert.equal(svc.configChanged(ON, { ...ON, chatModel: 'claude-sonnet-5-5' }), false);
  assert.equal(svc.configChanged({ ...ON, enableChat: false }, { ...ON, enableChat: false, apiKey: '' }), false);
  assert.deepEqual(events, []);
  assert.equal(svc.configChanged(ON, { ...ON, apiKey: '' }), true);
  assert.deepEqual(events, [{ conversationId: null, type: 'disabled', reason: 'no-key' }]);
  svc.configChanged(ON, { ...ON, enableClaudeIntegration: false });
  assert.equal(events[1].reason, 'claude-off');
});

test('history stays reachable with the chat off: list, get, rename, delete', () => {
  withDir((dir) => {
    const store = createChatStore(dir);
    const a = store.create({ question: 'Which sermons dealt with grief?', model: 'claude-opus-5-5' });
    const { svc } = service({ ...ON, enableChat: false }, { store });
    assert.deepEqual(svc.list().data.map((c) => c.id), [a.id]);
    assert.equal(svc.get(a.id).data.title, 'Which sermons dealt with grief?');
    assert.equal(svc.rename(a.id, '  Grief  ').data.title, 'Grief');
    assert.equal(svc.delete(a.id).success, true);
    assert.equal(svc.get(a.id).data, null);
    store.create({ question: 'one' });
    store.create({ question: 'two' });
    assert.deepEqual(svc.count(), { success: true, data: 2 });
    assert.deepEqual(svc.deleteAll(), { success: true, data: 2 });
    assert.deepEqual(svc.list().data, []);
  });
});

test('store: one file per chat, newest first, written whole, ids checked', () => {
  withDir((dir) => {
    const store = createChatStore(dir);
    assert.deepEqual(store.list(), []); // no folder yet
    const first = store.create({ question: 'first', model: 'm' });
    const second = store.create({ question: 'second', model: 'm' });
    second.updatedAt = new Date(Date.now() + 1000).toISOString();
    store.save(second);
    assert.deepEqual(store.list().map((c) => c.title), ['second', 'first']);
    assert.deepEqual(fs.readdirSync(dir).sort(), [`${first.id}.json`, `${second.id}.json`, 'index.json'].sort());
    // Paths can't be smuggled in as ids
    assert.throws(() => store.get('../config'), /Not a chat id/);
    assert.throws(() => store.remove('../../etc/passwd'), /Not a chat id/);
    // A broken file is skipped, not fatal
    fs.writeFileSync(path.join(dir, 'deadbeef-0000.json'), '{ not json');
    assert.equal(store.list().length, 2);
    assert.throws(() => store.rename(first.id, '   '), /needs a title/);
  });
});

test('store: the chat list comes from index.json, kept in step with the chat files', () => {
  withDir((dir) => {
    const store = createChatStore(dir);
    const a = store.create({ question: 'Grief', model: 'm' });
    const b = store.create({ question: 'Advent', model: 'm' });
    const indexed = () => Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')).chats).sort();
    assert.deepEqual(indexed(), [a.id, b.id].sort());

    // An unchanged file isn't read: the same size and time give the summary in the index
    const fileA = path.join(dir, `${a.id}.json`);
    // (a whole-second time, which utimes sets exactly)
    const mtime = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    fs.utimesSync(fileA, mtime, mtime);
    store.list();
    fs.writeFileSync(fileA, fs.readFileSync(fileA, 'utf8').replace('"title":"Grief"', '"title":"Bzzzz"'));
    fs.utimesSync(fileA, mtime, mtime);
    assert.ok(store.list().some((c) => c.title === 'Grief'));
    // A file changed outside the app is read again
    fs.utimesSync(fileA, new Date(mtime.getTime() + 5000), new Date(mtime.getTime() + 5000));
    assert.ok(store.list().some((c) => c.title === 'Bzzzz'));

    // Saving, renaming and a follow-up turn update the index
    store.rename(a.id, 'Grief and hope');
    const c = store.get(b.id);
    c.turns.push({ question: 'More?' });
    store.save(c);
    const list = store.list();
    assert.equal(list.find((x) => x.id === a.id).title, 'Grief and hope');
    assert.equal(list.find((x) => x.id === b.id).turnCount, 1);

    // A chat file added or deleted outside the app is picked up; a deleted one leaves the index
    const copy = { ...store.get(a.id), id: 'abcdef12-3456' };
    fs.writeFileSync(path.join(dir, 'abcdef12-3456.json'), JSON.stringify(copy));
    assert.equal(store.list().length, 3);
    fs.unlinkSync(fileA);
    assert.deepEqual(store.list().map((x) => x.id).sort(), [b.id, 'abcdef12-3456'].sort());
    assert.deepEqual(indexed(), [b.id, 'abcdef12-3456'].sort());

    // remove() takes it out of the index; a broken or missing index is rebuilt
    store.remove('abcdef12-3456');
    assert.deepEqual(indexed(), [b.id]);
    fs.writeFileSync(path.join(dir, 'index.json'), '{ not json');
    assert.deepEqual(store.list().map((x) => x.title), ['Advent']);
    fs.unlinkSync(path.join(dir, 'index.json'));
    assert.deepEqual(store.list().map((x) => x.title), ['Advent']);
    assert.deepEqual(indexed(), [b.id]);
    assert.equal(store.count(), 1);

    // Delete all takes the index with it
    assert.equal(store.removeAll(), 1);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.deepEqual(store.list(), []);
  });
});

test('titles come from the first question, on one line and not too long', () => {
  assert.equal(titleFrom('  How has my teaching\non the Sabbath changed?  '), 'How has my teaching on the Sabbath changed?');
  assert.equal(titleFrom(''), 'New chat');
  const long = titleFrom('word '.repeat(40));
  assert.ok(long.length <= 80 && long.endsWith('…'));
});

// ----- chat:send with the tool loop replaced: what the service does around it

/** A run() that answers from `respond(args)`, recording its calls; waits for `gate` when given */
function fakeRun(respond = () => ({}), gate = null) {
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    if (gate) {
      await new Promise((resolve) => {
        if (args.signal.aborted) resolve();
        args.signal.addEventListener('abort', resolve, { once: true });
        gate.release = resolve;
      });
    }
    const out = respond(args);
    return {
      messages: [{ role: 'user', content: [{ type: 'text', text: args.question }] }, { role: 'assistant', content: [{ type: 'thinking', thinking: 't', signature: 's' }, { type: 'text', text: 'An answer' }] }],
      answer: 'An answer',
      activity: [{ id: 'x', tool: 'list_series', input: {}, done: true, summary: { total: 3 } }],
      usage: { input: 10, output: 5, cacheRead: 100, cacheWrite: 0, examineInput: 0, examineOutput: 0 },
      status: args.signal.aborted ? 'stopped' : 'done',
      error: null,
      ...out,
    };
  };
  run.calls = calls;
  return run;
}

function sending(dir, { config = { ...ON }, run = fakeRun(), clients = [] } = {}) {
  const store = createChatStore(dir);
  const events = [];
  const svc = createChatService({
    loadConfig: () => config,
    store,
    emit: (e) => events.push(e),
    createClient: (apiKey) => {
      clients.push(apiKey);
      return { fake: true };
    },
    database: () => 'db',
    run,
  });
  return { svc, store, events, config, run, clients };
}

test('chat:send starts an answer, then saves it: messages appended, the turn and the usage', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-chats-'));
  try {
    const { svc, store, events, run, clients } = sending(dir);
    const sent = await svc.send({ question: '  Have I preached on grief?  ' });
    assert.equal(sent.success, true);
    const id = sent.data.conversationId;
    assert.equal(events[0].type, 'started');
    assert.equal(events[0].conversationId, id);
    assert.equal(events[0].title, 'Have I preached on grief?');
    await svc.idle();
    assert.equal(svc.isRunning(), false);
    assert.deepEqual(clients, ['sk-ant-test-1234']);
    assert.equal(run.calls[0].question, 'Have I preached on grief?');
    assert.equal(run.calls[0].model, 'claude-opus-5-5');
    assert.deepEqual(run.calls[0].history, []);
    assert.equal(run.calls[0].database(), 'db');
    assert.equal(run.calls[0].stillAvailable(), true);
    assert.equal(run.calls[0].config().examineModel, 'claude-haiku-5-5');
    const saved = store.get(id);
    assert.equal(saved.messages.length, 2);
    assert.equal(saved.turns[0].status, 'done');
    assert.equal(saved.turns[0].answer, 'An answer');
    assert.equal(saved.turns[0].messageIndex, 0);
    assert.equal(saved.turns[0].examineModel, 'claude-haiku-5-5');
    assert.ok(saved.turns[0].finishedAt);
    assert.deepEqual(saved.usage, { input: 10, output: 5, cacheRead: 100, cacheWrite: 0, cacheWriteLong: 0, examineInput: 0, examineOutput: 0 });
    assert.equal(events.at(-1).type, 'done');
    assert.equal(events.at(-1).turn.status, 'done');
    // The key never goes to the window
    assert.ok(!JSON.stringify(events).includes('sk-ant'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a follow-up sends the stored history and keeps the chat’s model; usage adds up', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-chats-'));
  try {
    const { svc, store, config, run } = sending(dir);
    const id = (await svc.send({ question: 'first' })).data.conversationId;
    await svc.idle();
    const stored = store.get(id).messages;
    config.chatModel = 'claude-sonnet-5-5';
    assert.equal((await svc.send({ conversationId: id, question: 'second' })).success, true);
    await svc.idle();
    assert.deepEqual(run.calls[1].history, stored);
    assert.equal(run.calls[1].model, 'claude-opus-5-5');
    const saved = store.get(id);
    assert.equal(saved.messages.length, 4);
    assert.deepEqual(saved.messages.slice(0, 2), stored, 'earlier messages untouched');
    assert.equal(saved.turns[1].messageIndex, 2);
    assert.equal(saved.usage.input, 20);
    // A new chat takes the new model
    await svc.send({ question: 'third' });
    await svc.idle();
    assert.equal(run.calls[2].model, 'claude-sonnet-5-5');
    assert.equal((await svc.send({ conversationId: 'deadbeef-1234', question: 'x' })).error, 'That chat no longer exists');
    assert.match((await svc.send({ question: 'x'.repeat(4001) })).error, /at most 4000 characters/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('one answer at a time; Stop ends it as stopped and saves what there is', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-chats-'));
  try {
    const gate = {};
    const { svc, store } = sending(dir, { run: fakeRun(() => ({}), gate) });
    const id = (await svc.send({ question: 'slow' })).data.conversationId;
    assert.equal(svc.isRunning(), true);
    // Saved straight away, the turn running
    assert.equal(store.get(id).turns[0].status, 'running');
    assert.match((await svc.send({ question: 'another' })).error, /still answering/);
    assert.deepEqual(svc.stop('deadbeef-0000'), { success: true, data: false }, 'another chat’s id stops nothing');
    assert.deepEqual(svc.stop(id), { success: true, data: true });
    await svc.idle();
    assert.equal(store.get(id).turns[0].status, 'stopped');
    assert.equal((await svc.send({ conversationId: id, question: 'again' })).success, true);
    gate.release();
    await svc.idle();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a chat deleted while it is answered isn’t saved again; the window hears it ended', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-chats-'));
  try {
    const gate = {};
    const { svc, store, events } = sending(dir, { run: fakeRun(() => ({}), gate) });
    const id = (await svc.send({ question: 'to delete' })).data.conversationId;
    assert.equal(svc.delete(id).success, true);
    await svc.idle();
    assert.equal(store.get(id), null);
    assert.equal(events.at(-1).type, 'done');
    // Delete all, the same
    const other = (await svc.send({ question: 'another' })).data.conversationId;
    svc.deleteAll();
    await svc.idle();
    assert.equal(store.get(other), null);
    assert.equal(store.count(), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude turned off while answering: the answer stops, and the loop sees it is no longer available', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-chats-'));
  try {
    const gate = {};
    const { svc, store, events, config, run } = sending(dir, { run: fakeRun(() => ({}), gate) });
    const id = (await svc.send({ question: 'q' })).data.conversationId;
    const before = { ...config };
    // examine_sermons keeps the model recorded for the turn
    config.examineModel = 'claude-sonnet-5-5';
    assert.equal(run.calls[0].config().examineModel, 'claude-haiku-5-5');
    config.enableClaudeIntegration = false;
    assert.equal(run.calls[0].stillAvailable(), false);
    svc.configChanged(before, config);
    await svc.idle();
    assert.equal(store.get(id).turns[0].status, 'stopped');
    assert.deepEqual(events.find((e) => e.type === 'disabled'), { conversationId: id, type: 'disabled', reason: 'claude-off' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a turn left running by a quit shows as stopped; a failing loop is an error turn; no rename mid-answer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-chats-'));
  try {
    const store = createChatStore(dir);
    const chat = store.create({ question: 'q', model: 'claude-opus-5-5' });
    chat.turns.push({ question: 'q', messageIndex: 0, activity: [], answer: '', status: 'running' });
    store.save(chat);
    const failing = async () => {
      throw new Error('boom');
    };
    const { svc } = sending(dir, { run: failing });
    assert.equal(svc.get(chat.id).data.turns[0].status, 'stopped');
    const id = (await svc.send({ question: 'q' })).data.conversationId;
    await svc.idle();
    const turn = svc.get(id).data.turns[0];
    assert.deepEqual([turn.status, turn.error], ['error', 'boom']);
    // A result of an odd shape, or a chat saved without usage, doesn't leave it 'still answering'
    const old = store.create({ question: 'old', model: 'claude-opus-5-5' });
    delete old.usage;
    store.save(old);
    const odd = sending(dir, { run: async () => ({ status: 'done' }) });
    assert.equal((await odd.svc.send({ conversationId: old.id, question: 'q' })).success, true);
    await odd.svc.idle();
    assert.equal(odd.svc.isRunning(), false);
    assert.equal((await odd.svc.send({ question: 'next' })).success, true);
    await odd.svc.idle();
    const gate = {};
    const slow = sending(dir, { run: fakeRun(() => ({}), gate) });
    const running = (await slow.svc.send({ question: 'q' })).data.conversationId;
    assert.equal(slow.svc.get(running).data.turns[0].status, 'running');
    assert.match(slow.svc.rename(running, 'New').error, /Wait for the answer/);
    slow.svc.stop();
    await slow.svc.idle();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
