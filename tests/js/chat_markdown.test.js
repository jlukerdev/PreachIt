'use strict';

// src/main/chat/markdown.js: Copy answer and Export chat, and the service
// calls behind chat:copyAnswer and chat:export.
// Run: node --test tests/js/chat_markdown.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHAT = path.resolve(__dirname, '../../src/Application/App/electron/src/main/chat');
const M = require(path.join(CHAT, 'markdown.js'));
const { createChatStore } = require(path.join(CHAT, 'store.js'));
const { createChatService } = require(path.join(CHAT, 'service.js'));

// A stand-in for DatabaseService: sermons 1 and 2 exist
const SERMONS = { 1: { title: 'Called and *Justified*', filename: 'a.docx', preached_year: 2024 }, 2: { title: '', filename: 'b.docx', preached_year: null } };
const fakeDb = () => ({
  isConnected: () => true,
  statement: () => ({ get: ({ id }) => SERMONS[id] }),
});

test('answers: sermons written out by title and year, follow-up lines left out', () => {
  const label = M.sermonLabeller(fakeDb);
  const text = 'See [[sermon:1]] and [[sermon:2]], not [[sermon:9]].\n\nMore.\n\n[[followup: What about grief?]]\n[[follow-up: And Advent?]]\n';
  assert.equal(M.answerMarkdown(text, label), 'See *Called and \\*Justified\\** (2024) and *b.docx*, not sermon 9.\n\nMore.');
});

test('no library open: sermons are "sermon N"', () => {
  assert.equal(M.answerMarkdown('[[sermon:1]]', M.sermonLabeller(() => null)), 'sermon 1');
  assert.equal(M.answerMarkdown('[[sermon:1]]', M.sermonLabeller(() => ({ isConnected: () => false }))), 'sermon 1');
});

test('a chat: title, then each question and answer, with what went wrong said', () => {
  const md = M.chatMarkdown({
    title: 'Grace', createdAt: '2026-12-09T10:00:00.000Z', model: 'claude-opus-5-5',
    turns: [
      { question: 'Have I preached on grace?', answer: 'Yes: [[sermon:1]].\n[[followup: When?]]', status: 'done' },
      { question: 'And  mercy?', answer: '', status: 'error', error: 'The API key was refused' },
    ],
  }, M.sermonLabeller(fakeDb));
  assert.equal(md, [
    '# Grace', '', '*Asked in Preach It on 2026-12-09, answered by claude-opus-5-5.*', '',
    '## Have I preached on grace?', '', 'Yes: *Called and \\*Justified\\** (2024).', '',
    '## And mercy?', '', '*The answer failed: The API key was refused*', '',
  ].join('\n').trim() + '\n');
});

test('file names: from the title, safe on every system', () => {
  assert.equal(M.fileNameFor('Grief: what/where?'), 'Grief what where.md');
  assert.equal(M.fileNameFor('  ...  '), 'Chat.md');
  assert.equal(M.fileNameFor(''), 'Chat.md');
});

test('the service: an answer or the whole chat as Markdown; missing ones are errors', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-chat-md-'));
  try {
    const store = createChatStore(dir);
    const chat = store.create({ question: 'Grace?', model: 'm' });
    chat.turns.push({ question: 'Grace?', answer: 'Yes: [[sermon:1]]', status: 'done' }, { question: 'More?', answer: '', status: 'stopped' });
    store.save(chat);
    const svc = createChatService({ loadConfig: () => ({}), store, emit: () => {}, database: fakeDb });
    assert.deepEqual(svc.answerMarkdown(chat.id, 0), { success: true, data: 'Yes: *Called and \\*Justified\\** (2024)' });
    assert.match(svc.answerMarkdown(chat.id, 1).error, /no answer to copy/);
    assert.match(svc.answerMarkdown(chat.id, 7).error, /no answer to copy/);
    assert.match(svc.answerMarkdown('abcdef12-0000', 0).error, /no longer exists/);
    const exported = svc.chatMarkdown(chat.id);
    assert.equal(exported.data.fileName, 'Grace.md');
    assert.match(exported.data.markdown, /^# Grace\?\n/);
    assert.match(exported.data.markdown, /\*Stopped before it finished\.\*/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
