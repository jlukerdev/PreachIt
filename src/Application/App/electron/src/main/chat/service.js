'use strict';

// The chat's main-process side, behind the chat:* IPC channels (main.js
// registers them). Kept free of Electron so tests can drive it: main passes
// in how to read the config, where chats are stored and how to send
// chat-event to the window.
//
// chat:send is refused unless chatStatus(config) says the chat is available
// (the renderer hides it too, but only for display); history (list, get,
// rename, delete) stays reachable so chats can be cleared with the chat off.

const { chatStatus, chatOffError } = require('./availability');

/**
 * @param {object} deps
 * @param {() => object} deps.loadConfig   the saved config, API key decrypted (configManager.load)
 * @param {ReturnType<import('./store').createChatStore>} deps.store
 * @param {(event: object) => void} deps.emit   sends chat-event to the window
 */
function createChatService({ loadConfig, store, emit }) {
  /** The conversation being answered: {conversationId, controller} */
  let running = null;

  const ok = (data) => ({ success: true, data });
  const fail = (error, extra = {}) => ({ success: false, error, ...extra });

  function gate() {
    const status = chatStatus(loadConfig());
    return status.available ? null : fail(chatOffError(status.reason), { reason: status.reason });
  }

  async function send(payload) {
    const refused = gate();
    if (refused) return refused;
    if (!payload || typeof payload.question !== 'string' || !payload.question.trim()) {
      return fail('Ask a question first');
    }
    if (running) return fail('Claude is still answering: wait, or press Stop');
    return fail('The chat isn’t ready yet');
  }

  function stop(conversationId) {
    if (!running) return ok(false);
    if (conversationId && running.conversationId !== conversationId) return ok(false);
    running.controller.abort();
    return ok(true);
  }

  /**
   * After a settings change: if the chat went from available to unavailable,
   * stop any answer in progress and tell the window why. Stored chats are kept.
   */
  function configChanged(before, after) {
    const was = chatStatus(before);
    const now = chatStatus(after);
    if (!was.available || now.available) return false;
    const conversationId = running ? running.conversationId : null;
    if (running) running.controller.abort();
    emit({ conversationId, type: 'disabled', reason: now.reason });
    return true;
  }

  const wrap = (fn) => {
    try {
      return ok(fn());
    } catch (error) {
      return fail(error.message);
    }
  };

  return {
    send,
    stop,
    configChanged,
    isRunning: () => !!running,
    list: () => wrap(() => store.list()),
    count: () => wrap(() => store.count()),
    get: (id) => wrap(() => store.get(id)),
    rename: (id, title) => wrap(() => store.rename(id, title)),
    delete: (id) => wrap(() => {
      if (running && running.conversationId === id) running.controller.abort();
      return store.remove(id);
    }),
    deleteAll: () => wrap(() => {
      if (running) running.controller.abort();
      return store.removeAll();
    }),
  };
}

module.exports = { createChatService };
