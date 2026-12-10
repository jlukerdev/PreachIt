'use strict';

// Chat history: one JSON file per conversation under <configDir>/chats/,
// never in the library database (which lives in OneDrive with a strict,
// migrated schema; chats are personal and per machine).
//
// A conversation: {id, title, createdAt, updatedAt, model, messages, turns, usage}
//   messages  the API conversation exactly as sent and returned (full
//             content, thinking blocks included); appended, never edited,
//             since Opus 5.5's thinking is tied to the conversation
//   turns     one per question, for the interface: {question, messageIndex
//             (where its user message is in messages), activity, usage,
//             status, error, startedAt, finishedAt}
//   usage     totals over every turn

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ID = /^[a-f0-9-]{8,64}$/;
const TITLE_MAX = 80;

function emptyUsage() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, examineInput: 0, examineOutput: 0 };
}

/** A title from the first question: one line, trimmed to TITLE_MAX characters */
function titleFrom(question) {
  const line = String(question || '').replace(/\s+/g, ' ').trim();
  if (!line) return 'New chat';
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line;
}

function createChatStore(dir) {
  const fileFor = (id) => {
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('Not a chat id');
    return path.join(dir, `${id}.json`);
  };

  const ensureDir = () => fs.mkdirSync(dir, { recursive: true });

  function read(file) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }

  /** Write to a temporary file beside it, then rename: never a half-written chat */
  function save(conversation) {
    ensureDir();
    const file = fileFor(conversation.id);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(conversation));
    fs.renameSync(tmp, file);
    return conversation;
  }

  function create({ question, model }) {
    const now = new Date().toISOString();
    return save({
      id: crypto.randomUUID(),
      title: titleFrom(question),
      createdAt: now,
      updatedAt: now,
      model: model || null,
      messages: [],
      turns: [],
      usage: emptyUsage(),
    });
  }

  function get(id) {
    const file = fileFor(id);
    return fs.existsSync(file) ? read(file) : null;
  }

  /** Newest first, without messages */
  function list() {
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json') || !ID.test(name.slice(0, -5))) continue;
      const c = read(path.join(dir, name));
      if (!c || typeof c.id !== 'string') continue;
      out.push({
        id: c.id,
        title: c.title,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        model: c.model ?? null,
        turnCount: Array.isArray(c.turns) ? c.turns.length : 0,
      });
    }
    return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  /** How many chats, without reading them */
  function count() {
    if (!fs.existsSync(dir)) return 0;
    return fs.readdirSync(dir).filter((name) => name.endsWith('.json') && ID.test(name.slice(0, -5))).length;
  }

  function rename(id, title) {
    const c = get(id);
    if (!c) throw new Error('That chat no longer exists');
    const next = String(title ?? '').replace(/\s+/g, ' ').trim();
    if (!next) throw new Error('A chat needs a title');
    c.title = next.slice(0, 200);
    return save(c);
  }

  function remove(id) {
    const file = fileFor(id);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return true;
  }

  /** Every chat (and any temporary file left by a crash); returns how many chats */
  function removeAll() {
    if (!fs.existsSync(dir)) return 0;
    let count = 0;
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith('.json') && ID.test(name.slice(0, -5))) {
        fs.unlinkSync(path.join(dir, name));
        count++;
      } else if (name.endsWith('.tmp')) {
        fs.unlinkSync(path.join(dir, name));
      }
    }
    return count;
  }

  return { dir, create, get, list, count, save, rename, remove, removeAll };
}

module.exports = { createChatStore, titleFrom, emptyUsage };
