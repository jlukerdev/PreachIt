'use strict';

// One answer: the tool loop for a question, on the SDK's tool runner
// (client.beta.messages.toolRunner, streaming, tools from betaTool()). The
// runner sends each step, runs the tools Claude asks for and sends their
// results back, until Claude answers without a tool call (or the step limit).
//
// What it reports, through emit (service.js adds the conversation id):
//   {type: 'text', text, step}   the answer as it is written (step: which
//                                request of the loop; the answer is the last's)
//   {type: 'activity', activity} a tool call starting, its progress, its result
// and what it returns: the messages to append to the conversation (exactly as
// sent and returned: thinking blocks included, never edited, since Opus 5.5's
// thinking is tied to the conversation), the answer, the activity, the usage,
// and how it ended (done, stopped, refused, max-tokens or error).
//
// The history it leaves is always one the API takes: a tool call left without
// a result (stopped, cut off) gets one saying it didn't run.

const { betaTool } = require('@anthropic-ai/sdk/helpers/beta/json-schema');
const { ToolError } = require('@anthropic-ai/sdk/lib/tools/ToolError');
const { TOOLS, runTool } = require('./tools');
const { SYSTEM_PROMPT } = require('./system-prompt');
const { fallbackParams, supportsEffort } = require('./models');
const { emptyUsage } = require('./store');

const MAX_TOKENS = 16000;
const MAX_ITERATIONS = 25;
const DEFAULT_EFFORT = 'medium';
const NOT_RUN = 'Not run: the answer was stopped before this tool call ran.';

/** Today as YYYY-MM-DD, local time (what "this year" means to the user) */
function today(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The user message for a question: the question, and today's date for "last year" and "recently" */
function questionMessage(question, date) {
  return { role: 'user', content: [{ type: 'text', text: `${question}\n\n(Today is ${date}.)` }] };
}

/** How long cached prompt parts are kept: the API offers 5m or 1h */
const CACHE_TTL = '1h';
const CACHE = { type: 'ephemeral', ttl: CACHE_TTL };

function addUsage(total, usage) {
  if (!usage) return;
  total.input += usage.input_tokens || 0;
  total.output += usage.output_tokens || 0;
  total.cacheRead += usage.cache_read_input_tokens || 0;
  total.cacheWrite += usage.cache_creation_input_tokens || 0;
  total.cacheWriteLong += (usage.cache_creation && usage.cache_creation.ephemeral_1h_input_tokens) || 0;
}

const yearOf = (date) => (typeof date === 'string' && /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : null);

/** What a tool returned, in brief, for its activity line */
function summarize(tool, data) {
  if (!data || typeof data !== 'object') return {};
  switch (tool) {
    case 'search_sermons': {
      const total = Math.max(data.text ? data.text.total : 0, data.passage ? data.passage.total : 0);
      return { total };
    }
    case 'get_sermon':
    case 'get_sermon_text':
      return { title: data.title, year: yearOf(data.date) };
    case 'list_topics':
      return { total: data.topics };
    case 'examine_sermons':
      return { count: data.counts.yes + data.counts.partly, total: data.checked };
    case 'scripture_coverage':
    case 'library_overview':
      return {};
    default:
      return typeof data.total === 'number' ? { total: data.total, ...(data.truncated ? { truncated: true } : {}) } : {};
  }
}

/** The SDK's errors as something to do about them */
function describeError(error, model) {
  const name = error && error.constructor ? error.constructor.name : '';
  const status = error && typeof error.status === 'number' ? error.status : null;
  if (name === 'AuthenticationError' || status === 401) return 'The API key was refused: check it in Settings › AI';
  if (name === 'PermissionDeniedError' || status === 403) return `This API key can’t use ${model}: choose another chat model in Settings › AI`;
  if (name === 'NotFoundError' || status === 404) return `The model ${model} isn’t available: choose another chat model in Settings › AI`;
  if (name === 'RateLimitError' || status === 429) return 'Anthropic’s rate limit was reached: wait a minute, then ask again';
  if (name === 'PaymentRequiredError' || status === 402) return 'Anthropic refused the request for billing: check the account’s credit';
  if (name === 'APIConnectionError' || name === 'APIConnectionTimeoutError') return 'Couldn’t reach Anthropic: check the internet connection, then ask again';
  if (name === 'OverloadedError' || status === 529 || (status && status >= 500)) return 'Anthropic is busy or having trouble: try again in a little while';
  if (name === 'BadRequestError' || status === 400) return `Anthropic refused the request: ${error.message}`;
  return (error && error.message) || 'Something went wrong while answering';
}

/** Results for tool calls the last assistant message made that have none: so the history stays valid */
function unansweredResults(messages) {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant' || !Array.isArray(last.content)) return null;
  const calls = last.content.filter((b) => b.type === 'tool_use');
  if (!calls.length) return null;
  return { role: 'user', content: calls.map((b) => ({ type: 'tool_result', tool_use_id: b.id, content: NOT_RUN, is_error: true })) };
}

const textOf = (content) => (Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text).join('') : '');

/**
 * @param {object} p
 * @param {*} p.client                  an Anthropic client
 * @param {string} p.model
 * @param {object[]} p.history          the conversation so far (messages, as stored)
 * @param {string} p.question
 * @param {() => any} p.database        the open DatabaseService after checking the file, or null
 * @param {() => object} p.config       the app config (examine_sermons reads its model from it)
 * @param {(event: object) => void} p.emit
 * @param {AbortSignal} p.signal
 * @param {() => boolean} [p.stillAvailable]  checked after every step: false stops the loop
 * @param {string} [p.date]             today, YYYY-MM-DD
 */
async function runChat({ client, model, history, question, database, config, emit, signal, stillAvailable, date }) {
  const usage = emptyUsage();
  const activity = [];
  const messages = [questionMessage(question, date || today())];
  let answer = '';
  let status = 'done';
  let error = null;
  let step = 0;
  /** What each step has streamed so far: on Stop, the answer is the step being written */
  const streamed = [];
  /** The step still being written (null once it ends: its words then lead into tool calls) */
  let writing = null;

  const report = (entry) => emit({ type: 'activity', activity: { ...entry } });

  const tools = TOOLS.map((tool) => betaTool({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...(tool.strict ? { strict: true } : {}),
    run: async (input, context) => {
      const entry = { id: context && context.toolUse ? context.toolUse.id : `${tool.name}-${activity.length}`, tool: tool.name, input: input ?? {} };
      activity.push(entry);
      report(entry);
      const result = await runTool(tool, input, {
        database,
        ctx: {
          client,
          config,
          signal,
          onProgress: (p) => {
            entry.progress = { done: p.done, total: p.total };
            report(entry);
          },
          onUsage: (u) => {
            usage.examineInput += u.input;
            usage.examineOutput += u.output;
          },
        },
      });
      entry.done = true;
      entry.summary = result.isError ? { error: result.content } : summarize(tool.name, result.data);
      report(entry);
      if (result.isError) throw new ToolError(result.content);
      return result.content;
    },
  }));
  // The tool definitions and the system prompt never change: one cache entry
  // for them; the growing conversation after them is cached automatically
  // (on models that take it). Both are kept for an hour, so a follow-up asked
  // after a pause still reads the history from the cache
  const fifthGeneration = supportsEffort(model);
  const params = {
    model,
    max_tokens: MAX_TOKENS,
    max_iterations: MAX_ITERATIONS,
    thread: false,
    system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: CACHE }],
    tools,
    messages: [...history, ...messages],
    ...(fifthGeneration ? { output_config: { effort: DEFAULT_EFFORT }, cache_control: CACHE } : {}),
    ...fallbackParams(model),
  };

  let lastStop = null;
  try {
    const runner = client.beta.messages.toolRunner({ ...params, stream: true }, { signal });
    for await (const stream of runner) {
      const thisStep = step++;
      streamed[thisStep] = '';
      writing = thisStep;
      stream.on('text', (text) => {
        streamed[thisStep] += text;
        emit({ type: 'text', text, step: thisStep });
      });
      const message = await stream.finalMessage();
      addUsage(usage, message.usage);
      messages.push({ role: 'assistant', content: message.content });
      lastStop = message.stop_reason;
      const hasToolCalls = message.content.some((b) => b.type === 'tool_use');
      writing = null;
      if (!hasToolCalls) answer = textOf(message.content);
      if (message.stop_reason === 'refusal') {
        status = 'refused';
        error = 'Claude declined to answer this question';
        break;
      }
      if (message.stop_reason === 'model_context_window_exceeded') {
        status = 'max-tokens';
        error = 'The chat has grown too long to continue: start a new chat';
        answer = textOf(message.content);
        break;
      }
      if (message.stop_reason === 'max_tokens') {
        // A tool call cut off mid-input must not run; a long answer is kept as far as it got
        status = 'max-tokens';
        error = hasToolCalls ? 'The answer ran out of room while choosing what to look up' : 'The answer was cut off: it ran out of room';
        if (hasToolCalls) answer = textOf(message.content);
        break;
      }
      // More would follow only after tool calls: a finished answer stays finished
      if (hasToolCalls && stillAvailable && !stillAvailable()) {
        status = 'stopped';
        error = 'The chat was turned off in Settings';
        break;
      }
      if (hasToolCalls && thisStep === MAX_ITERATIONS - 1) {
        // The runner sends no more: don't run tools whose results would go nowhere
        status = 'error';
        error = `Stopped after ${MAX_ITERATIONS} steps without finishing: ask a narrower question`;
        break;
      }
      if (hasToolCalls) {
        const results = await runner.generateToolResponse(signal);
        if (results) messages.push(results);
      }
    }
    if (status === 'done' && lastStop === 'tool_use') {
      status = 'error';
      error = 'The answer ended without finishing';
    }
  } catch (caught) {
    if (signal && signal.aborted) {
      status = 'stopped';
    } else {
      status = 'error';
      error = describeError(caught, model);
    }
  }
  if (status === 'stopped' && !answer && writing !== null) {
    // What the step in progress was writing when it stopped, so it isn't lost
    // (a finished step's words were a preamble to its tool calls, not an answer)
    answer = streamed[writing];
  }
  if (status === 'refused') {
    // A refused turn isn't kept in the conversation: its reply can be empty
    // (which the API won't take back), and the question would be refused again
    messages.length = 0;
  }
  const pending = unansweredResults(messages);
  if (pending) messages.push(pending);
  for (const entry of activity) {
    if (!entry.done) {
      entry.done = true;
      entry.summary = { error: 'Stopped' };
    }
  }
  return { messages, answer, activity, usage, status, error };
}

module.exports = {
  runChat,
  summarize,
  describeError,
  questionMessage,
  unansweredResults,
  today,
  MAX_TOKENS,
  MAX_ITERATIONS,
  CACHE_TTL,
  DEFAULT_EFFORT,
  NOT_RUN,
};
