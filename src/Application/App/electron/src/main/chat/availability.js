'use strict';

// Whether the chat (Ask your library) can be used, from the saved config as
// main reads it (config.js load(): apiKey is the decrypted key, '' when there
// is none or it can't be read here). The authority: chat:send checks it on
// every call. The renderer's copy (src/renderer/lib/chat.ts) decides only
// what to show; tests/fixtures/chat_availability_cases.json keeps them in step.
//
// Reasons, checked in this order so the message names the first thing to fix:
//   'off'        enableChat is false
//   'claude-off' enableClaudeIntegration is false
//   'no-key'     no API key, or a saved one that can't be decrypted

/** @returns {{available: boolean, reason: null | 'off' | 'claude-off' | 'no-key'}} */
function chatStatus(config) {
  const c = config || {};
  if (c.enableChat !== true) return { available: false, reason: 'off' };
  if (c.enableClaudeIntegration !== true) return { available: false, reason: 'claude-off' };
  if (typeof c.apiKey !== 'string' || c.apiKey.trim() === '') return { available: false, reason: 'no-key' };
  return { available: true, reason: null };
}

const OFF_MESSAGES = {
  off: 'Turn on Ask your library in Settings › AI',
  'claude-off': 'Claude is turned off in Settings › AI',
  'no-key': 'Add an API key in Settings › AI',
};

/** A short reason for a refused chat:send */
function chatOffError(reason) {
  return OFF_MESSAGES[reason] || 'The chat is off';
}

module.exports = { chatStatus, chatOffError };
