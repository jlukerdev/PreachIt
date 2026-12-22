'use strict';

// examine_sermons: check many sermons against one question without the chat's
// model reading them all. One request per sermon on the examine model
// (Settings › AI, `examineModel`, read at the start of every call so a change
// applies to the next question), a few at a time, each given the sermon's text
// (the first EXAMINE_TEXT_CHARS characters) and the question, answering in a
// fixed shape: {relevant: yes|no|partly, quote, note}. The chat's model then
// sees short verdicts instead of whole sermons, and reads the best few itself.
//
// One sermon failing (an API error, a refusal, an answer cut off) comes back
// as relevant 'unknown' with the reason, not as an error for the whole tool.
// The conversation's AbortSignal stops it: requests in flight are cancelled and
// no more start. Progress and token usage are reported through ctx as each
// sermon finishes, so a stopped run still counts what it spent.

const Q = require('../db/queries');
const { when } = require('./shape');
const { fallbackParams, thinkingOptional, supportsEffort } = require('./models');

const EXAMINE_CAP = 50;
const EXAMINE_CONCURRENCY = 5;
const EXAMINE_TEXT_CHARS = 30000;
// Room for the verdict; a model whose thinking can't be turned off needs room to think as well
const EXAMINE_MAX_TOKENS = 2000;
const EXAMINE_MAX_TOKENS_THINKING = 16000;
const DEFAULT_EXAMINE_MODEL = 'claude-haiku-5-5';
const QUOTE_CHARS = 400;
const NOTE_CHARS = 300;

const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    relevant: { type: 'string', enum: ['yes', 'partly', 'no'] },
    quote: { type: 'string' },
    note: { type: 'string' },
  },
  required: ['relevant', 'quote', 'note'],
  additionalProperties: false,
};

const SYSTEM = [
  'You check one sermon from a pastor’s sermon library against a question about the library.',
  'Answer only from the sermon text you are given. relevant: "yes" if the sermon clearly addresses the question,',
  '"partly" if it touches on it, "no" if it doesn’t. quote: the sentence or two from the sermon that best shows',
  'it, copied exactly (empty when relevant is "no"). note: one short sentence on how the sermon bears on the',
  'question, naming what a reader would look for.',
].join(' ');

/** "Checked 12 of 38" */
const progressMessage = (done, total) => `Checked ${done} of ${total} sermon${total === 1 ? '' : 's'}`;

/** Whitespace and curly quotes folded, so a faithful quote is found in the text */
const fold = (text) => String(text).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();

/** The quote is in the text: each piece of it, when it skips words with an ellipsis */
function quoteFound(text, quote) {
  const haystack = fold(text);
  const pieces = quote.split(/\s*(?:\.\.\.|…)\s*/).map(fold).filter((p) => p.replace(/[^\p{L}\p{N}]/gu, '') !== '');
  return pieces.length > 0 && pieces.every((piece) => haystack.includes(piece.replace(/^[\s.,;:!?'"]+|[\s,;:'"]+$/g, '')));
}

function clip(text, max) {
  const value = String(text ?? '').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

// examine requests set no cache breakpoints, so all their input is full-price input
function usageOf(response) {
  const u = (response && response.usage) || {};
  return {
    input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
    output: u.output_tokens || 0,
  };
}

/** The verdict in a response, or the reason there isn't one */
function readVerdict(response) {
  if (response.stop_reason === 'refusal') return { error: 'The model declined to check this sermon' };
  if (response.stop_reason === 'max_tokens') return { error: 'The check was cut off before it finished' };
  const text = (response.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: 'The check didn’t answer in the expected shape' };
  }
  if (!parsed || !['yes', 'partly', 'no'].includes(parsed.relevant)) {
    return { error: 'The check didn’t answer in the expected shape' };
  }
  return { verdict: parsed };
}

/**
 * Run fn over items, at most `limit` at once. No more start once signal
 * aborts or one of them throws; it settles when every started one has,
 * rejecting with the first error.
 */
async function pool(items, limit, signal, fn) {
  let next = 0;
  let failure = null;
  const worker = async () => {
    while (next < items.length && !failure && !(signal && signal.aborted)) {
      const index = next++;
      try {
        await fn(items[index], index);
      } catch (error) {
        failure = failure || { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw failure.error;
}

/**
 * @param {*} svc DatabaseService
 * @param {{sermon_ids: number[], question: string}} input  validated
 * @param {object} ctx
 * @param {*} ctx.client            an Anthropic client
 * @param {() => object} [ctx.config]  the app config, read once per call (examineModel)
 * @param {AbortSignal} [ctx.signal]
 * @param {(p: {done: number, total: number, message: string}) => void} [ctx.onProgress]
 * @param {(u: {input: number, output: number}, model: string) => void} [ctx.onUsage]
 */
async function examineSermons(svc, input, ctx = {}) {
  const question = input.question.trim();
  if (!question) throw new Error('Give the question to check the sermons against');
  const ids = [...new Set(input.sermon_ids)];
  if (!ids.length) throw new Error('Give at least one sermon id');
  if (ids.length > EXAMINE_CAP) {
    throw new Error(`At most ${EXAMINE_CAP} sermons at a time (${ids.length} given): narrow the list, or call it again with the rest`);
  }
  if (!ctx.client) throw new Error('Claude isn’t available to check sermons');
  const config = (ctx.config && ctx.config()) || {};
  const model = typeof config.examineModel === 'string' && config.examineModel.trim()
    ? config.examineModel.trim() : DEFAULT_EXAMINE_MODEL;

  // Read every sermon first: the database is synchronous, and the requests then run unhindered
  const results = ids.map((id) => {
    const page = id > 0 ? Q.sermonText(svc, id, { maxChars: EXAMINE_TEXT_CHARS }) : null;
    if (!page) return { result: { id, relevant: 'unknown', note: `There is no sermon with id ${id}` } };
    const base = { id, title: page.title, date: when(page.date, page.year), ...(page.archived ? { archived: true } : {}), ...(page.planned ? { planned: true } : {}) };
    if (!page.hasText) return { result: { ...base, relevant: 'unknown', note: 'No text was extracted from this sermon’s document' } };
    return { base, page };
  });
  const toCheck = results.filter((r) => r.page);
  const total = toCheck.length;
  let done = 0;
  const report = () => ctx.onProgress && ctx.onProgress({ done, total, message: progressMessage(done, total) });
  report();

  await pool(toCheck, EXAMINE_CONCURRENCY, ctx.signal, async (entry) => {
    const { base, page } = entry;
    const partial = page.nextOffset !== null;
    const header = `Sermon: “${page.title}”${base.date ? ` (${page.planned ? 'planned for ' : ''}${base.date})` : ''}${partial ? ` — the first ${page.text.length} of ${page.totalChars} characters` : ''}`;
    const params = {
      model,
      max_tokens: thinkingOptional(model) ? EXAMINE_MAX_TOKENS : EXAMINE_MAX_TOKENS_THINKING,
      system: SYSTEM,
      messages: [{ role: 'user', content: `${header}\n\n<sermon>\n${page.text}\n</sermon>\n\nQuestion: ${question}` }],
      // A yes/no check: no thinking where it can be turned off, else as little as the model allows
      output_config: {
        format: { type: 'json_schema', schema: VERDICT_SCHEMA },
        // low on Haiku 5.5 too: thinking can only be turned off at effort high or below
        ...(supportsEffort(model) ? { effort: 'low' } : {}),
      },
      ...(thinkingOptional(model) ? { thinking: { type: 'disabled' } } : {}),
      ...fallbackParams(model),
    };
    let outcome;
    try {
      const response = await ctx.client.beta.messages.create(params, { signal: ctx.signal });
      if (ctx.onUsage) ctx.onUsage(usageOf(response), model);
      outcome = readVerdict(response);
    } catch (error) {
      if (ctx.signal && ctx.signal.aborted) throw error;
      outcome = { error: `The check failed: ${clip(error && error.message, 200) || 'unknown error'}` };
    }
    if (outcome.error) {
      entry.result = { ...base, relevant: 'unknown', note: outcome.error };
    } else {
      const v = outcome.verdict;
      const quote = v.relevant === 'no' ? '' : clip(v.quote, QUOTE_CHARS);
      entry.result = {
        ...base,
        relevant: v.relevant,
        ...(quote ? { quote } : {}),
        // A quote that isn't in the text as given is flagged, not passed on as the sermon's words
        ...(quote && !quoteFound(page.text, quote) ? { quote_not_found: true } : {}),
        note: clip(v.note, NOTE_CHARS),
        ...(partial ? { read_chars: page.text.length, total_chars: page.totalChars } : {}),
      };
    }
    done++;
    report();
  });
  if (ctx.signal && ctx.signal.aborted) {
    const error = new Error('Stopped');
    error.name = 'AbortError';
    throw error;
  }

  const order = { yes: 0, partly: 1, unknown: 2, no: 3 };
  const list = results.map((r) => r.result).sort((a, b) => order[a.relevant] - order[b.relevant]);
  const counts = { yes: 0, partly: 0, no: 0, unknown: 0 };
  for (const r of list) counts[r.relevant]++;
  return { question, model, checked: list.length, counts, results: list };
}

const EXAMINE_TOOL = {
  name: 'examine_sermons',
  description:
    'Check many sermons against a question at once: a smaller model reads each one (the first ~30 000 characters) '
    + 'and answers relevant yes/partly/no with a quote and a note. Use it when more than a handful of candidates '
    + `need checking (up to ${EXAMINE_CAP} ids), then read the best few yourself with get_sermon_text before `
    + 'quoting them. Results come back yes first; "unknown" means that sermon couldn’t be checked.',
  strict: true,
  inputSchema: {
    type: 'object',
    properties: {
      sermon_ids: { type: 'array', items: { type: 'integer' }, description: `Sermons to check, up to ${EXAMINE_CAP}` },
      question: { type: 'string', description: 'What to look for, as a question each sermon can be checked against' },
    },
    required: ['sermon_ids', 'question'],
    additionalProperties: false,
  },
  handler: examineSermons,
};

module.exports = {
  EXAMINE_TOOL,
  examineSermons,
  EXAMINE_CAP,
  EXAMINE_CONCURRENCY,
  EXAMINE_TEXT_CHARS,
  DEFAULT_EXAMINE_MODEL,
  VERDICT_SCHEMA,
  progressMessage,
};
