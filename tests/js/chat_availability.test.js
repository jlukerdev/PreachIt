'use strict';

// The chat's availability rule in main (src/main/chat/availability.js), over
// the cases in tests/fixtures/chat_availability_cases.json, which the
// renderer's copy (lib/chat.ts, tests/renderer/chat.test.ts) runs too.
// Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const { chatStatus, chatOffError } = require(path.join(ROOT, 'src/Application/App/electron/src/main/chat/availability.js'));
const { cases } = require(path.join(ROOT, 'tests/fixtures/chat_availability_cases.json'));

for (const c of cases) {
  test(`chatStatus: ${c.name}`, () => {
    assert.deepEqual(chatStatus(c.config), { available: c.expect.available, reason: c.expect.reason });
  });
}

test('chatStatus: no config at all is off', () => {
  assert.deepEqual(chatStatus(null), { available: false, reason: 'off' });
  assert.deepEqual(chatStatus(undefined), { available: false, reason: 'off' });
});

test('a whitespace-only key is no key', () => {
  assert.equal(chatStatus({ enableChat: true, enableClaudeIntegration: true, apiKey: '   ' }).reason, 'no-key');
});

test('each reason has its own message, naming Settings › AI', () => {
  const messages = ['off', 'claude-off', 'no-key'].map(chatOffError);
  assert.equal(new Set(messages).size, 3);
  for (const m of messages) assert.match(m, /Settings › AI/);
});
