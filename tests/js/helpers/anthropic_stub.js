'use strict';

// A real Anthropic SDK client whose fetch answers from a script of streamed
// replies, so the chat's tool loop runs through the SDK's own tool runner and
// stream parsing, with every request recorded. Each script entry is a reply
// (reply()), an HTTP error (httpError()), a function (request → entry), or an
// Error to throw from fetch (a connection failure).

const path = require('node:path');
const { ROOT } = require('./python_db');

const SDK = path.join(ROOT, 'src/Application/App/electron/node_modules/@anthropic-ai/sdk');

function sse(events) {
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}

let counter = 0;

/**
 * A streamed assistant reply.
 * @param {object} p
 * @param {string} [p.text]          text before any tool calls (streamed word by word)
 * @param {{id?: string, name: string, input: object}[]} [p.tools]
 * @param {string} [p.stop]          stop_reason (default: tool_use with tools, else end_turn)
 * @param {object} [p.usage]
 * @param {boolean} [p.thinking]     start with a thinking block (as Opus 5.5 does)
 */
function reply({ text, tools = [], stop, usage = {}, thinking = false } = {}) {
  const u = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...usage };
  const events = [{
    type: 'message_start',
    message: {
      id: `msg_${++counter}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [],
      stop_reason: null, stop_sequence: null,
      usage: { input_tokens: u.input_tokens, output_tokens: 1, cache_read_input_tokens: u.cache_read_input_tokens, cache_creation_input_tokens: u.cache_creation_input_tokens, ...(u.cache_creation ? { cache_creation: u.cache_creation } : {}) },
    },
  }];
  let index = 0;
  if (thinking) {
    events.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
    events.push({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: 'Let me think.' } });
    events.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: `sig-${counter}` } });
    events.push({ type: 'content_block_stop', index });
    index++;
  }
  if (text) {
    events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
    for (const part of text.split(/(?<= )/)) events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: part } });
    events.push({ type: 'content_block_stop', index });
    index++;
  }
  for (const call of tools) {
    const id = call.id || `toolu_${++counter}`;
    events.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name: call.name, input: {} } });
    events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) } });
    events.push({ type: 'content_block_stop', index });
    index++;
  }
  const stopReason = stop || (tools.length ? 'tool_use' : 'end_turn');
  events.push({ type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: u.output_tokens } });
  events.push({ type: 'message_stop' });
  return { status: 200, body: sse(events), headers: { 'content-type': 'text/event-stream' } };
}

/** A whole (not streamed) reply, for messages.create without stream */
function message({ text, stop = 'end_turn', usage = {} } = {}) {
  return {
    status: 200,
    body: JSON.stringify({
      id: `msg_${++counter}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5',
      content: text ? [{ type: 'text', text }] : [], stop_reason: stop, stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...usage },
    }),
    headers: { 'content-type': 'application/json' },
  };
}

function httpError(status, message = 'error', type = 'api_error') {
  return {
    status,
    body: JSON.stringify({ type: 'error', error: { type, message } }),
    headers: { 'content-type': 'application/json', 'x-should-retry': 'false' },
  };
}

/**
 * @param {Array} script  replies in order
 * @returns {{client: any, requests: {url: string, headers: Headers, body: any}[], remaining: () => number}}
 */
function stubAnthropic(script) {
  const Anthropic = require(SDK).default;
  const queue = [...script];
  const requests = [];
  const fetch = async (url, init = {}) => {
    const request = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) };
    requests.push(request);
    let entry = queue.shift();
    if (typeof entry === 'function') entry = entry(request);
    if (!entry) throw new Error('The script has no more replies');
    if (entry instanceof Error) throw entry;
    if (init.signal && init.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    return new Response(entry.body, { status: entry.status, headers: { 'request-id': `req_${requests.length}`, ...entry.headers } });
  };
  const client = new Anthropic({ apiKey: 'sk-ant-test', fetch, maxRetries: 0 });
  return { client, requests, remaining: () => queue.length };
}

module.exports = { stubAnthropic, reply, message, httpError };
