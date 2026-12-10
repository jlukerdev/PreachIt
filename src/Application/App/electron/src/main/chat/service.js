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
const { emptyUsage } = require('./store');
const { runChat, describeError } = require('./agent');
const { suggestQuestions } = require('./suggest');
const { sermonLabeller, answerMarkdown, chatMarkdown, fileNameFor } = require('./markdown');

const DEFAULT_CHAT_MODEL = 'claude-opus-5-5';
const DEFAULT_EXAMINE_MODEL = 'claude-haiku-5-5';
const QUESTION_MAX = 4000;

const USAGE_KEYS = Object.keys(emptyUsage());

function addInto(total, usage) {
  for (const key of USAGE_KEYS) total[key] = (total[key] || 0) + (usage[key] || 0);
}

const nonEmpty = (value, fallback) => (typeof value === 'string' && value.trim() ? value.trim() : fallback);

/**
 * @param {object} deps
 * @param {() => object} deps.loadConfig   the saved config, API key decrypted (configManager.load)
 * @param {ReturnType<import('./store').createChatStore>} deps.store
 * @param {(event: object) => void} deps.emit   sends chat-event to the window
 * @param {(apiKey: string) => any} [deps.createClient]  an Anthropic client for the key
 * @param {() => any} [deps.database]    the open DatabaseService after checking the file, or null
 * @param {typeof runChat} [deps.run]    the tool loop (tests replace it)
 * @param {typeof suggestQuestions} [deps.suggest]  example questions (tests replace it)
 */
function createChatService({ loadConfig, store, emit, createClient, database = () => null, run = runChat, suggest = suggestQuestions }) {
  /** The conversation being answered: {conversationId, controller, deleted, done} */
  let running = null;

  const ok = (data) => ({ success: true, data });
  const fail = (error, extra = {}) => ({ success: false, error, ...extra });

  function gate() {
    const status = chatStatus(loadConfig());
    return status.available ? null : fail(chatOffError(status.reason), { reason: status.reason });
  }

  /**
   * chat:send {conversationId?, question} → {conversationId}. Answers in the
   * background: progress comes as chat-event, the stored chat is saved when
   * the answer ends (however it ends).
   */
  async function send(payload) {
    const refused = gate();
    if (refused) return refused;
    if (!payload || typeof payload.question !== 'string' || !payload.question.trim()) {
      return fail('Ask a question first');
    }
    const question = payload.question.trim();
    if (question.length > QUESTION_MAX) return fail(`A question can be at most ${QUESTION_MAX} characters`);
    if (running) return fail('Claude is still answering: wait, or press Stop');
    const config = loadConfig();
    let conversation;
    try {
      if (payload.conversationId) {
        conversation = store.get(payload.conversationId);
        if (!conversation) return fail('That chat no longer exists');
      } else {
        conversation = store.create({ question, model: nonEmpty(config.chatModel, DEFAULT_CHAT_MODEL) });
      }
    } catch (error) {
      return fail(error.message);
    }
    // A chat keeps the model it started with: its history (thinking included) is that model's
    const model = nonEmpty(conversation.model, nonEmpty(config.chatModel, DEFAULT_CHAT_MODEL));
    const turn = {
      question,
      messageIndex: conversation.messages.length,
      activity: [],
      answer: '',
      usage: emptyUsage(),
      status: 'running',
      error: null,
      model,
      examineModel: nonEmpty(config.examineModel, DEFAULT_EXAMINE_MODEL),
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    conversation.turns.push(turn);
    conversation.updatedAt = turn.startedAt;
    try {
      store.save(conversation);
    } catch (error) {
      return fail(`The chat couldn’t be saved: ${error.message}`);
    }
    const controller = new AbortController();
    const job = { conversationId: conversation.id, controller, deleted: false };
    running = job;
    const emitFor = (event) => emit({ conversationId: conversation.id, ...event });
    emitFor({ type: 'started', title: conversation.title, turn });
    job.done = answer(job, conversation, turn, config, model, emitFor)
      .catch((error) => console.error('[chat] The answer could not be finished:', error))
      .finally(() => {
        if (running === job) running = null;
      });
    return ok({ conversationId: conversation.id });
  }

  async function answer(job, conversation, turn, config, model, emitFor) {
    let result;
    try {
      result = await run({
        client: createClient(config.apiKey),
        model,
        history: [...conversation.messages],
        question: turn.question,
        database,
        // examine_sermons uses the model recorded for this turn, so the record is true
        config: () => ({ ...loadConfig(), examineModel: turn.examineModel }),
        emit: emitFor,
        signal: job.controller.signal,
        stillAvailable: () => chatStatus(loadConfig()).available,
      });
    } catch (error) {
      // runChat reports its own failures; this is a bug or a client that couldn't be made
      result = { messages: [], answer: '', activity: [], usage: emptyUsage(), status: 'error', error: error.message || 'Something went wrong' };
    }
    Object.assign(turn, {
      activity: result.activity,
      answer: result.answer,
      usage: result.usage,
      status: result.status,
      error: result.error,
      finishedAt: new Date().toISOString(),
    });
    // Appended only: earlier messages are never touched
    if (Array.isArray(result.messages)) conversation.messages.push(...result.messages);
    conversation.usage = conversation.usage || emptyUsage();
    addInto(conversation.usage, result.usage || {});
    conversation.updatedAt = turn.finishedAt;
    if (running === job) running = null;
    // A chat deleted while it was answered stays deleted; the window still hears that it ended
    if (!job.deleted) {
      try {
        store.save(conversation);
      } catch (error) {
        turn.status = 'error';
        turn.error = `The answer couldn’t be saved: ${error.message}`;
      }
    }
    emitFor({ type: 'done', turn });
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

  /** Stop an answer whose chat is being deleted: it mustn't be saved again */
  function cancel(job) {
    job.deleted = true;
    job.controller.abort();
  }

  /**
   * A turn saved as running whose answer isn't running here (the app quit
   * while it ran) is shown as stopped.
   */
  function withLiveStatus(conversation) {
    if (!conversation || !Array.isArray(conversation.turns)) return conversation;
    const live = running && running.conversationId === conversation.id;
    for (const [i, turn] of conversation.turns.entries()) {
      const current = live && i === conversation.turns.length - 1;
      if (turn.status === 'running' && !current) turn.status = 'stopped';
    }
    return conversation;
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
    /** Settles when the answer in progress has been saved (main waits for it when quitting) */
    idle: () => (running ? running.done : Promise.resolve()),
    list: () => wrap(() => store.list()),
    count: () => wrap(() => store.count()),
    get: (id) => wrap(() => withLiveStatus(store.get(id))),
    rename: (id, title) => wrap(() => {
      if (running && running.conversationId === id) throw new Error('Wait for the answer to finish, then rename the chat');
      return store.rename(id, title);
    }),
    delete: (id) => wrap(() => {
      if (running && running.conversationId === id) cancel(running);
      return store.remove(id);
    }),
    deleteAll: () => wrap(() => {
      if (running) cancel(running);
      return store.removeAll();
    }),
    /**
     * chat:suggestQuestions → {questions: [{question, shows}], usage, model}:
     * example questions written for this library, on the chat model. Gated
     * like send; nothing is stored.
     */
    suggestQuestions: async () => {
      const refused = gate();
      if (refused) return refused;
      const config = loadConfig();
      const model = nonEmpty(config.chatModel, DEFAULT_CHAT_MODEL);
      try {
        return ok(await suggest({ client: createClient(config.apiKey), model, database }));
      } catch (error) {
        return fail(describeError(error, model));
      }
    },
    /** One finished answer as Markdown (Copy answer), sermons written out by title */
    answerMarkdown: (id, turnIndex) => wrap(() => {
      const conversation = store.get(id);
      if (!conversation) throw new Error('That chat no longer exists');
      const turn = Number.isInteger(turnIndex) ? conversation.turns[turnIndex] : null;
      if (!turn || !turn.answer) throw new Error('There is no answer to copy');
      return answerMarkdown(turn.answer, sermonLabeller(database));
    }),
    /** The whole chat as Markdown (Export chat): {fileName, markdown} */
    chatMarkdown: (id) => wrap(() => {
      const conversation = store.get(id);
      if (!conversation) throw new Error('That chat no longer exists');
      return { fileName: fileNameFor(conversation.title), markdown: chatMarkdown(conversation, sermonLabeller(database)) };
    }),
  };
}

module.exports = { createChatService };
