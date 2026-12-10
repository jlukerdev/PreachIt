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
//
// index.json beside them holds each chat's summary (what the chat list
// shows), so listing doesn't read whole conversations. It is only a cache:
// an entry is used while its chat file's size and modification time match,
// a chat file it doesn't know (or that changed outside the app) is read once
// and added, and an entry whose file is gone is dropped.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ID = /^[a-f0-9-]{8,64}$/;
const INDEX = 'index.json';
const INDEX_VERSION = 1;
const TITLE_MAX = 80;

function emptyUsage() {
  // cacheWrite counts every token written to the cache; cacheWriteLong the
  // part kept for an hour (priced higher)
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWriteLong: 0, examineInput: 0, examineOutput: 0 };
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

  /** Write to a temporary file beside it, then rename: never a half-written file */
  function writeWhole(file, value) {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, file);
  }

  // ---- The index: id → {size, mtimeMs, summary}
  const indexFile = path.join(dir, INDEX);

  function readIndex() {
    const stored = read(indexFile);
    const chats = stored && stored.version === INDEX_VERSION && stored.chats && typeof stored.chats === 'object' && !Array.isArray(stored.chats)
      ? stored.chats
      : {};
    return new Map(Object.entries(chats));
  }

  function writeIndex(index) {
    ensureDir();
    writeWhole(indexFile, { version: INDEX_VERSION, chats: Object.fromEntries(index) });
  }

  function summaryOf(c) {
    return {
      id: c.id,
      title: c.title,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      model: c.model ?? null,
      turnCount: Array.isArray(c.turns) ? c.turns.length : 0,
    };
  }

  const entryFor = (stat, summary) => ({ size: stat.size, mtimeMs: stat.mtimeMs, summary });
  /** An entry still true of its file (summary null: a file that couldn't be read) */
  const fresh = (id, entry, stat) => !!entry && typeof entry === 'object'
    && entry.size === stat.size && entry.mtimeMs === stat.mtimeMs
    && (entry.summary === null || (!!entry.summary && typeof entry.summary === 'object' && entry.summary.id === id));

  /** Keep the index in step with one chat (a failure here only costs a re-read later) */
  function indexChat(conversation, file) {
    try {
      const index = readIndex();
      index.set(conversation.id, entryFor(fs.statSync(file), summaryOf(conversation)));
      writeIndex(index);
    } catch {
      // the next list() reads the chat file instead
    }
  }

  function unindex(ids) {
    try {
      const index = readIndex();
      let changed = false;
      for (const id of ids) changed = index.delete(id) || changed;
      if (changed) writeIndex(index);
    } catch {
      // list() drops entries whose file is gone
    }
  }

  function save(conversation) {
    ensureDir();
    const file = fileFor(conversation.id);
    writeWhole(file, conversation);
    indexChat(conversation, file);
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

  /** Newest first, without messages: from the index, reading only chats it doesn't know */
  function list() {
    if (!fs.existsSync(dir)) return [];
    const index = readIndex();
    const seen = new Set();
    let changed = false;
    const out = [];
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json') || !ID.test(name.slice(0, -5))) continue;
      const id = name.slice(0, -5);
      const file = path.join(dir, name);
      let stat;
      try {
        stat = fs.statSync(file);
      } catch {
        continue; // removed while listing
      }
      seen.add(id);
      let entry = index.get(id);
      if (!fresh(id, entry, stat)) {
        const c = read(file);
        if (!c || c.id !== id) {
          // A broken file is skipped, and read again only once it changes
          entry = entryFor(stat, null);
        } else {
          entry = entryFor(stat, summaryOf(c));
        }
        index.set(id, entry);
        changed = true;
      }
      if (entry.summary) out.push(entry.summary);
    }
    for (const id of index.keys()) {
      if (!seen.has(id)) {
        index.delete(id);
        changed = true;
      }
    }
    if (changed) {
      try {
        writeIndex(index);
      } catch {
        // listing still works; the index is rebuilt next time
      }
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
    unindex([id]);
    return true;
  }

  /** Every chat, the index (and any temporary file left by a crash); returns how many chats */
  function removeAll() {
    if (!fs.existsSync(dir)) return 0;
    let count = 0;
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith('.json') && ID.test(name.slice(0, -5))) {
        fs.unlinkSync(path.join(dir, name));
        count++;
      } else if (name.endsWith('.tmp') || name === INDEX) {
        fs.unlinkSync(path.join(dir, name));
      }
    }
    return count;
  }

  return { dir, create, get, list, count, save, rename, remove, removeAll };
}

module.exports = { createChatStore, titleFrom, emptyUsage };
