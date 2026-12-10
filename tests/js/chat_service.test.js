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
    assert.deepEqual(fs.readdirSync(dir).sort(), [`${first.id}.json`, `${second.id}.json`].sort());
    // Paths can't be smuggled in as ids
    assert.throws(() => store.get('../config'), /Not a chat id/);
    assert.throws(() => store.remove('../../etc/passwd'), /Not a chat id/);
    // A broken file is skipped, not fatal
    fs.writeFileSync(path.join(dir, 'deadbeef-0000.json'), '{ not json');
    assert.equal(store.list().length, 2);
    assert.throws(() => store.rename(first.id, '   '), /needs a title/);
  });
});

test('titles come from the first question, on one line and not too long', () => {
  assert.equal(titleFrom('  How has my teaching\non the Sabbath changed?  '), 'How has my teaching on the Sabbath changed?');
  assert.equal(titleFrom(''), 'New chat');
  const long = titleFrom('word '.repeat(40));
  assert.ok(long.length <= 80 && long.endsWith('…'));
});
