'use strict';

// "Suggest questions" on an empty chat: one request asking Claude for example
// questions that show what the chat can do, written for this library (its
// topics, series and years), so the preacher sees the possibilities in their
// own terms. No tools, nothing stored: the questions are only offered.

const { TOOLS, runTool } = require('./tools');
const { fallbackParams, thinkingOptional, supportsEffort } = require('./models');

const SUGGEST_COUNT = 5;
// Room for the questions; a model whose thinking can't be turned off needs room to think as well
const SUGGEST_MAX_TOKENS = 2000;
const SUGGEST_MAX_TOKENS_THINKING = 8000;
const QUESTION_CHARS = 160;
const CONTEXT_CHARS = 12000;

const SUGGEST_SCHEMA = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'The question, as the preacher would ask it' },
          shows: { type: 'string', description: 'What it shows the chat can do, in a few words' },
        },
        required: ['question', 'shows'],
        additionalProperties: false,
      },
    },
  },
  required: ['questions'],
  additionalProperties: false,
};

const SYSTEM = `You write example questions for a preacher trying out "Ask your library": a chat in which Claude answers questions about the preacher's own sermon library by searching and reading it. The library holds, per sermon: title, date and place preached, series, summary, the scripture cited (main text, readings, supporting texts), topics, application points and the full text.

What the chat does well, to show across the questions (one each, no two alike):
- finding where a story, illustration or image has been used before
- finding sermons on a theme even when they never use its word
- tracing how the preacher's teaching on something changed over the years
- scripture coverage: what has been preached from a book, and what never has
- planning: past sermons to build on for a new series or occasion
- where and when things were preached, series and their parts

Write ${SUGGEST_COUNT} questions in the preacher's own voice ("Have I…", "Which of my sermons…"), each under 120 characters, plain words, no sermon ids. Make them specific to this library, using its real topics, books, series and years from the summary below, so they are likely to have good answers. "shows" says in a few words what the question demonstrates (for example "Finds a reused illustration").`;

/** A short JSON summary of the library for the prompt: numbers, topics, series */
async function libraryContext(database) {
  const parts = {};
  for (const [key, name] of [['overview', 'library_overview'], ['topics', 'list_topics'], ['series', 'list_series']]) {
    const tool = TOOLS.find((t) => t.name === name);
    const result = await runTool(tool, {}, { database });
    if (result.isError) {
      if (key === 'overview') throw new Error(result.content);
      continue;
    }
    parts[key] = result.data;
  }
  // Keep the prompt small: the overview first, then as much of the rest as fits
  let text = JSON.stringify(parts);
  if (text.length > CONTEXT_CHARS) {
    if (parts.series && Array.isArray(parts.series.series)) parts.series.series = parts.series.series.slice(0, 40);
    if (parts.topics && Array.isArray(parts.topics.groups)) {
      for (const group of parts.topics.groups) group.topics = group.topics.slice(0, 15);
      parts.topics.ungrouped = (parts.topics.ungrouped || []).slice(0, 30);
    }
    text = JSON.stringify(parts).slice(0, CONTEXT_CHARS);
  }
  return text;
}

/** The questions from the reply: whole, trimmed, distinct, at most SUGGEST_COUNT */
function readQuestions(response) {
  if (response.stop_reason === 'refusal') throw new Error('Claude declined to suggest questions');
  if (response.stop_reason === 'max_tokens') throw new Error('The suggestions were cut off: try again');
  const text = (response.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('The suggestions came back unreadable: try again');
  }
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(parsed && parsed.questions) ? parsed.questions : []) {
    const question = String((item && item.question) || '').replace(/\s+/g, ' ').trim().slice(0, QUESTION_CHARS);
    if (!question || seen.has(question.toLowerCase())) continue;
    seen.add(question.toLowerCase());
    out.push({ question, shows: String((item && item.shows) || '').replace(/\s+/g, ' ').trim().slice(0, 80) });
  }
  if (!out.length) throw new Error('No questions came back: try again');
  return out.slice(0, SUGGEST_COUNT);
}

/**
 * Example questions for this library.
 * @returns {Promise<{questions: {question: string, shows: string}[], usage: {input: number, output: number}, model: string}>}
 */
async function suggestQuestions({ client, model, database, signal }) {
  const context = await libraryContext(database);
  const params = {
    model,
    max_tokens: thinkingOptional(model) ? SUGGEST_MAX_TOKENS : SUGGEST_MAX_TOKENS_THINKING,
    system: SYSTEM,
    messages: [{ role: 'user', content: `<library>\n${context}\n</library>\n\nWrite the example questions.` }],
    output_config: {
      format: { type: 'json_schema', schema: SUGGEST_SCHEMA },
      ...(supportsEffort(model) ? { effort: 'low' } : {}),
    },
    ...(thinkingOptional(model) ? { thinking: { type: 'disabled' } } : {}),
    ...fallbackParams(model),
  };
  const response = await client.beta.messages.create(params, signal ? { signal } : undefined);
  const u = response.usage || {};
  return {
    questions: readQuestions(response),
    usage: {
      input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
      output: u.output_tokens || 0,
    },
    model,
  };
}

module.exports = { suggestQuestions, readQuestions, libraryContext, SUGGEST_SCHEMA, SUGGEST_COUNT };
