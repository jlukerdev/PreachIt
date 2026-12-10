#!/usr/bin/env node
'use strict';

// Ask your library, Phase 7 (docs/ai-chat-plan.md): measure the chat on a COPY
// of the real library, never the original. Runs questions through the same
// tool loop the app uses (src/main/chat/agent.js) and reports, per question,
// the tool calls, steps, tokens, estimated cost and time, and the answer.
// These are real, billed API calls: the key comes from ANTHROPIC_API_KEY.
//
//   ANTHROPIC_API_KEY=… node tests/acceptance/chat.js <copy of sermon_index.db> \
//     [--model claude-opus-5-5] [--examine-model claude-haiku-5-5] [--json out.json] [--suggest] [question …]
//
// With no questions, asks the five from the top of the plan. --suggest first
// asks for a set of suggested questions (Suggest questions in the app), then,
// with no questions given, asks the first of them. Each answer reports the
// follow-up questions it ended with and its hour-long cache writes.

const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const ROOT = path.resolve(__dirname, '..', '..');
const APP = path.join(ROOT, 'src/Application/App/electron');
const DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
const { runChat } = require(path.join(APP, 'src/main/chat/agent.js'));
const { suggestQuestions } = require(path.join(APP, 'src/main/chat/suggest.js'));
const FOLLOW_UP = /^\s*\[\[follow-?up:\s*(.*?)\s*\]\]\s*$/gim;
const Anthropic = require(path.join(APP, 'node_modules/@anthropic-ai/sdk')).default;

const QUESTIONS = [
  'Have I already used the prodigal son as an illustration?',
  'Which sermons dealt with grief without using the word?',
  'How has my teaching on the Sabbath changed over the years?',
  'Which parts of 1 Peter have I never preached?',
  'Find three sermons I could build on for an Advent series on waiting.',
];

// Dollars per million tokens (lib/chat.ts PRICES)
const PRICES = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWriteLong: 8 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWriteLong: 4 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, cacheWriteLong: 0.2 },
};

function cost(usage, model, examineModel) {
  const m = PRICES[model];
  const e = PRICES[examineModel];
  if (!m || !e) return null;
  const long = usage.cacheWriteLong || 0;
  return (usage.input * m.input + usage.output * m.output + usage.cacheRead * m.cacheRead
    + (usage.cacheWrite - long) * m.cacheWrite + long * m.cacheWriteLong
    + usage.examineInput * e.input + usage.examineOutput * e.output) / 1e6;
}

function parseArgs(argv) {
  const out = { db: null, model: 'claude-opus-5-5', examineModel: 'claude-haiku-5-5', json: null, suggest: false, questions: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--model') out.model = argv[++i];
    else if (a === '--examine-model') out.examineModel = argv[++i];
    else if (a === '--json') out.json = argv[++i];
    else if (a === '--suggest') out.suggest = true;
    else if (!out.db) out.db = a;
    else out.questions.push(a);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.db || !process.env.ANTHROPIC_API_KEY) {
    console.error('Usage: ANTHROPIC_API_KEY=… node tests/acceptance/chat.js <copy of sermon_index.db> [--model M] [--examine-model M] [--json F] [--suggest] [question …]');
    process.exit(2);
  }
  const svc = new DatabaseService(path.resolve(args.db), path.dirname(path.resolve(args.db)));
  const log = console.log;
  console.log = () => {};
  try {
    await svc.open();
  } finally {
    console.log = log;
  }
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  console.log(`Chat model ${args.model}, examine model ${args.examineModel}\n`);
  let suggested = null;
  if (args.suggest) {
    const started = performance.now();
    suggested = await suggestQuestions({ client, model: args.model, database: () => svc });
    const u = suggested.usage;
    const dollars = cost({ input: u.input, output: u.output, cacheRead: 0, cacheWrite: 0, examineInput: 0, examineOutput: 0 }, args.model, args.examineModel);
    suggested.dollars = dollars;
    console.log(`Suggested questions (${((performance.now() - started) / 1000).toFixed(1)} s, input ${u.input}, output ${u.output}, $${dollars.toFixed(3)}):`);
    for (const s of suggested.questions) console.log(`   - ${s.question}  [${s.shows}]`);
    console.log('');
  }
  const questions = args.questions.length ? args.questions : suggested ? [suggested.questions[0].question] : QUESTIONS;
  const results = [];
  for (const question of questions) {
    const started = performance.now();
    let firstText = null;
    const result = await runChat({
      client,
      model: args.model,
      history: [],
      question,
      database: () => svc,
      config: () => ({ examineModel: args.examineModel }),
      emit: (event) => {
        if (event.type === 'text' && firstText === null) firstText = performance.now() - started;
      },
      signal: new AbortController().signal,
    });
    const seconds = (performance.now() - started) / 1000;
    const dollars = cost(result.usage, args.model, args.examineModel);
    const steps = result.messages.filter((m) => m.role === 'assistant').length;
    const reads = result.activity.filter((a) => a.tool === 'get_sermon_text').length;
    const examined = result.activity.filter((a) => a.tool === 'examine_sermons')
      .reduce((n, a) => n + (Array.isArray(a.input.sermon_ids) ? a.input.sermon_ids.length : 0), 0);
    const record = {
      question, status: result.status, error: result.error, steps, tools: result.activity.map((a) => a.tool),
      reads, examined, usage: result.usage, dollars, seconds, firstTextSeconds: firstText === null ? null : firstText / 1000,
      answer: result.answer,
      followUps: [...result.answer.matchAll(FOLLOW_UP)].map((m) => m[1]),
    };
    results.push(record);
    console.log(`Q: ${question}`);
    console.log(`   ${result.status}${result.error ? ` (${result.error})` : ''} · ${steps} steps · ${result.activity.length} tool calls · ${reads} full reads · ${examined} sermons examined · ${seconds.toFixed(1)} s`);
    console.log(`   tools: ${record.tools.join(', ') || '(none)'}`);
    console.log(`   tokens: input ${result.usage.input}, output ${result.usage.output}, cache read ${result.usage.cacheRead}, cache write ${result.usage.cacheWrite} (1h ${result.usage.cacheWriteLong}), examine ${result.usage.examineInput}/${result.usage.examineOutput}`);
    console.log(`   cost: ${dollars === null ? 'unknown model' : `$${dollars.toFixed(3)}`}`);
    console.log(`   follow-ups (${record.followUps.length}): ${record.followUps.join(' | ') || '(none)'}`);
    console.log(`   answer: ${result.answer.replace(/\s+/g, ' ').slice(0, 300)}${result.answer.length > 300 ? '…' : ''}\n`);
  }
  const total = results.reduce((n, r) => n + (r.dollars || 0), 0) + (suggested ? suggested.dollars : 0);
  console.log(`Total: $${total.toFixed(3)} for ${results.length} questions${suggested ? ' and one set of suggestions' : ''}`);
  if (args.json) fs.writeFileSync(args.json, JSON.stringify({ model: args.model, examineModel: args.examineModel, suggested, results }, null, 2));
  svc.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
