'use strict';

// A chat as Markdown, for Copy answer and Export chat: the answer as Claude
// wrote it, with each [[sermon:ID]] written out as the sermon's title and
// year (the app shows those as links; outside it they would mean nothing),
// and the suggested follow-up lines left out.

const CITATION = /\[\[sermon:(\d+)\]\]/g;
// One suggested follow-up, on a line of its own (lib/chat.ts FOLLOW_UP reads
// the same form)
const FOLLOW_UP_LINE = /^[ \t]*\[\[follow-?up:[^\n]*\]\][ \t]*$/gim;

const LABEL_SQL = 'SELECT title, filename, preached_year FROM v_sermons WHERE id = :id';

/**
 * A function from a sermon id to how it reads in Markdown: "*Title* (2024)",
 * or "sermon 12" when it isn't in the library or no library is open.
 * Looked up once per id.
 */
function sermonLabeller(database) {
  const cache = new Map();
  let svc = null;
  try {
    svc = database ? database() : null;
    if (svc && typeof svc.isConnected === 'function' && !svc.isConnected()) svc = null;
  } catch {
    svc = null;
  }
  return (id) => {
    if (cache.has(id)) return cache.get(id);
    let label = `sermon ${id}`;
    try {
      const row = svc ? svc.statement(LABEL_SQL).get({ id }) : null;
      const title = row && (row.title || row.filename);
      if (title) label = `*${String(title).replace(/\*/g, '\\*')}*${row.preached_year ? ` (${row.preached_year})` : ''}`;
    } catch {
      // the plain label
    }
    cache.set(id, label);
    return label;
  };
}

/** An answer's Markdown: citations written out, follow-up suggestions left out */
function answerMarkdown(text, label) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(FOLLOW_UP_LINE, '')
    .replace(CITATION, (_, id) => label(Number(id)))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const STATUS_NOTES = {
  stopped: 'Stopped before it finished.',
  error: 'The answer failed',
  refused: 'Claude declined to answer this question.',
  'max-tokens': 'The answer was cut off.',
};

/** A whole chat: its title, then each question and answer */
function chatMarkdown(conversation, label) {
  const lines = [`# ${conversation.title || 'Chat'}`, ''];
  const started = conversation.createdAt ? String(conversation.createdAt).slice(0, 10) : null;
  lines.push(`*Asked in Preach It${started ? ` on ${started}` : ''}${conversation.model ? `, answered by ${conversation.model}` : ''}.*`, '');
  for (const turn of conversation.turns || []) {
    lines.push(`## ${String(turn.question || '').replace(/\s+/g, ' ').trim()}`, '');
    const answer = answerMarkdown(turn.answer, label);
    if (answer) lines.push(answer, '');
    const note = STATUS_NOTES[turn.status];
    if (note) lines.push(`*${turn.status === 'error' && turn.error ? `${note}: ${turn.error}` : note}*`, '');
  }
  return `${lines.join('\n').trim()}\n`;
}

/** A file name from a chat's title */
function fileNameFor(title) {
  const name = String(title || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 80)
    .trim();
  return `${name || 'Chat'}.md`;
}

module.exports = { sermonLabeller, answerMarkdown, chatMarkdown, fileNameFor, FOLLOW_UP_LINE };
