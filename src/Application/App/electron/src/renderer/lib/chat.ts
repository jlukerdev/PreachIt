// The chat (Ask your library) in the renderer: whether it shows, and why
// not. The rule is main's (src/main/chat/availability.js), which decides;
// this copy only decides what to show. Both run over
// tests/fixtures/chat_availability_cases.json so they never disagree.

import type { AppConfig, ChatActivity, ChatUsage } from './types';

export type ChatOffReason = 'off' | 'claude-off' | 'no-key';

export interface ChatStatus {
  available: boolean;
  reason: ChatOffReason | null;
  /** reason 'no-key' because a saved key can't be read on this machine */
  keyUnreadable: boolean;
}

type ChatConfig = Pick<AppConfig, 'enableChat' | 'enableClaudeIntegration' | 'hasApiKey' | 'apiKeyUnreadable'>;

/** Checked in main's order, so the message names the first thing to fix */
export function chatStatus(config: Partial<ChatConfig> | null | undefined): ChatStatus {
  const c = config ?? {};
  if (c.enableChat !== true) return { available: false, reason: 'off', keyUnreadable: false };
  if (c.enableClaudeIntegration !== true) return { available: false, reason: 'claude-off', keyUnreadable: false };
  if (c.hasApiKey !== true) return { available: false, reason: 'no-key', keyUnreadable: c.apiKeyUnreadable === true };
  return { available: true, reason: null, keyUnreadable: false };
}

export function chatOffMessage(reason: ChatOffReason | null | undefined, keyUnreadable = false): string {
  switch (reason) {
    case 'off':
      return 'Turn on Ask your library in Settings › AI';
    case 'claude-off':
      return 'Claude is turned off in Settings › AI';
    case 'no-key':
      return keyUnreadable ? 'The saved API key can’t be read here: enter it again' : 'Add an API key in Settings › AI';
    default:
      return '';
  }
}

// ----- Cost: per-answer estimates from the usage main reports

/** Dollars per million tokens. A model missing here shows tokens only. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  /** writing to the cache for 5 minutes (1.25× input) */
  cacheWrite: number;
  /** writing to the cache for an hour (2× input), which the chat uses */
  cacheWriteLong: number;
}

export const PRICES: Record<string, ModelPrice> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWriteLong: 8 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWriteLong: 4 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, cacheWriteLong: 0.2 },
};

/** Every token a turn used, the chat's and examine_sermons' together */
export function totalTokens(usage: ChatUsage): number {
  return usage.input + usage.output + usage.cacheRead + usage.cacheWrite + usage.examineInput + usage.examineOutput;
}

/**
 * The estimated cost in dollars: the main loop at the chat model's rates,
 * examine_sermons at its model's; null when a model that was used has no
 * price here.
 */
export function estimateCost(usage: ChatUsage, model: string | null | undefined, examineModel?: string | null): number | null {
  const main = model ? PRICES[model] : undefined;
  if (!main) return null;
  const long = Math.min(usage.cacheWriteLong ?? 0, usage.cacheWrite);
  let dollars = (usage.input * main.input + usage.output * main.output + usage.cacheRead * main.cacheRead
    + (usage.cacheWrite - long) * main.cacheWrite + long * main.cacheWriteLong) / 1e6;
  if (usage.examineInput || usage.examineOutput) {
    const examine = examineModel ? PRICES[examineModel] : undefined;
    if (!examine) return null;
    dollars += (usage.examineInput * examine.input + usage.examineOutput * examine.output) / 1e6;
  }
  return dollars;
}

export function formatCost(dollars: number): string {
  if (dollars < 0.01) return 'under $0.01';
  return `$${dollars.toFixed(2)}`;
}

/** "12,400 tokens · about $0.04" */
export function usageLine(usage: ChatUsage, model: string | null | undefined, examineModel?: string | null): string {
  const tokens = totalTokens(usage);
  if (!tokens) return '';
  const cost = estimateCost(usage, model, examineModel);
  const count = `${tokens.toLocaleString('en-US')} token${tokens === 1 ? '' : 's'}`;
  return cost === null ? count : `${count} · about ${formatCost(cost)}`;
}

// ----- Activity: one line per tool call, in plain words

const quoted = (value: unknown) => `“${String(value)}”`;
const n = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

export interface ActivityLine {
  /** what it did: "Searched “lament”" */
  text: string;
  /** what came back: "38 sermons" */
  result?: string;
  /** a sermon's title, set apart (italic) */
  title?: string;
  failed?: boolean;
}

export function activityLine(a: ChatActivity): ActivityLine {
  const input = a.input ?? {};
  const s = a.summary ?? {};
  const count = (fallback = 'sermon') =>
    typeof s.total === 'number' ? `${s.truncated ? 'over ' : ''}${n(s.total, fallback)}` : undefined;
  let line: ActivityLine;
  switch (a.tool) {
    case 'search_sermons':
      line = { text: `Searched ${quoted(input.query ?? '')}`, result: count() };
      break;
    case 'search_snippets':
      line = { text: `Looked for ${quoted(input.query ?? '')} in the text`, result: typeof s.total === 'number' ? n(s.total, 'passage') : undefined };
      break;
    case 'sermons_on_passage':
      line = { text: `Looked up ${String(input.reference ?? 'a passage')}`, result: count() };
      break;
    case 'list_topics':
      line = { text: 'Read the topic list', result: typeof s.total === 'number' ? n(s.total, 'topic') : undefined };
      break;
    case 'browse_topics':
      line = { text: `Browsed ${Array.isArray(input.topics) ? input.topics.map(quoted).join(', ') : 'topics'}`, result: count() };
      break;
    case 'list_sermons':
      line = { text: 'Listed sermons', result: count() };
      break;
    case 'scripture_coverage':
      line = { text: input.book ? `Checked what has been preached from ${String(input.book)}${input.chapter ? ` ${input.chapter}` : ''}` : 'Checked what has been preached book by book' };
      break;
    case 'list_series':
      line = { text: 'Read the list of series', result: typeof s.total === 'number' ? n(s.total, 'series', 'series') : undefined };
      break;
    case 'list_locations':
      line = { text: 'Read the list of places', result: typeof s.total === 'number' ? n(s.total, 'place') : undefined };
      break;
    case 'library_overview':
      line = { text: 'Read the library overview' };
      break;
    case 'get_sermon':
      line = s.title ? { text: 'Looked at', title: s.title, result: s.year ? String(s.year) : undefined } : { text: 'Looked at a sermon' };
      break;
    case 'get_sermon_text':
      line = s.title ? { text: 'Reading', title: s.title, result: s.year ? String(s.year) : undefined } : { text: 'Reading a sermon' };
      break;
    case 'examine_sermons': {
      const ids = Array.isArray(input.sermon_ids) ? input.sermon_ids.length : 0;
      if (!a.done) {
        const p = a.progress;
        line = { text: p && p.total ? `Checking ${n(p.total, 'sermon')}: ${p.done} done` : `Checking ${n(ids, 'sermon')}` };
      } else {
        line = { text: `Checked ${n(typeof s.total === 'number' ? s.total : ids, 'sermon')}`, result: typeof s.count === 'number' ? `${s.count} relevant` : undefined };
      }
      break;
    }
    default:
      line = { text: a.tool.replace(/_/g, ' ') };
  }
  if (s.error) return { ...line, result: s.error === 'Stopped' ? 'stopped' : 'failed', failed: true };
  return line;
}

// ----- The answer: a small Markdown subset, as data the components render
// (no HTML is ever built from it). [[sermon:123]] becomes a sermon link.

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'sermon'; id: number };

export type Block =
  | { type: 'p'; children: Inline[] }
  | { type: 'h'; level: 2 | 3 | 4; children: Inline[] }
  | { type: 'list'; ordered: boolean; start: number; items: Inline[][] }
  | { type: 'quote'; children: Inline[] }
  | { type: 'rule' };

const INLINE = /\[\[sermon:(\d+)\]\]|\*\*(.+?)\*\*|__(.+?)__|(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?!\*)|(?<!\w)_(?!\s)(.+?)(?<!\s)_(?!\w)|`([^`]+)`/g;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  const push = (t: string) => {
    if (!t) return;
    const prev = out[out.length - 1];
    if (prev && prev.type === 'text') prev.text += t;
    else out.push({ type: 'text', text: t });
  };
  for (const m of text.matchAll(INLINE)) {
    push(text.slice(last, m.index));
    if (m[1]) out.push({ type: 'sermon', id: Number(m[1]) });
    else if (m[2] || m[3]) out.push({ type: 'strong', children: parseInline(m[2] || m[3]) });
    else if (m[4] || m[5]) out.push({ type: 'em', children: parseInline(m[4] || m[5]) });
    else if (m[6]) out.push({ type: 'code', text: m[6] });
    last = (m.index ?? 0) + m[0].length;
  }
  push(text.slice(last));
  return out;
}

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*(\d+)[.)]\s+(.*)$/;
// A closing run of # is dropped only after a space ("## On C#" keeps its #)
const HEADING = /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

/** Paragraphs, headings, lists and quotes from the answer's Markdown */
// ----- Suggested follow-ups: [[followup: …]] lines at the end of an answer
// (the system prompt asks for them; main's markdown.js leaves them out of
// copies and exports)

const FOLLOW_UP = /^\s*\[\[follow-?up:\s*(.*?)\s*\]\]\s*$/i;
/** A follow-up line still being written ("[[foll", "[[followup: Wha"): hidden until it's whole */
function followUpStart(line: string): boolean {
  const t = line.trim().toLowerCase();
  if (!t.startsWith('[')) return false;
  return ['[[followup:', '[[follow-up:'].some((marker) => marker.startsWith(t) || t.startsWith(marker));
}

/** An answer without its follow-up lines, and the questions they suggest (at most three) */
export function splitFollowUps(text: string): { body: string; followUps: string[] } {
  const followUps: string[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const kept: string[] = [];
  lines.forEach((line, i) => {
    const match = FOLLOW_UP.exec(line);
    if (match) {
      const question = match[1].replace(/\s+/g, ' ').trim();
      if (question && !followUps.includes(question)) followUps.push(question);
    } else if (!(i === lines.length - 1 && line.trim() && followUpStart(line))) {
      kept.push(line);
    }
  });
  return { body: kept.join('\n').trimEnd(), followUps: followUps.slice(0, 3) };
}

export function parseAnswer(text: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; start: number; items: string[] } | null = null;
  let quote: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ type: 'p', children: parseInline(para.join(' ')) });
    para = [];
  };
  const flushList = () => {
    if (list) blocks.push({ type: 'list', ordered: list.ordered, start: list.start, items: list.items.map(parseInline) });
    list = null;
  };
  const flushQuote = () => {
    if (quote.length) blocks.push({ type: 'quote', children: parseInline(quote.join(' ')) });
    quote = [];
  };
  const flush = () => {
    flushPara();
    flushList();
    flushQuote();
  };
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flush();
      continue;
    }
    if (RULE.test(line)) {
      flush();
      blocks.push({ type: 'rule' });
      continue;
    }
    const heading = HEADING.exec(line);
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (heading) {
      flush();
      const level = Math.min(4, Math.max(2, heading[1].length + 1)) as 2 | 3 | 4;
      blocks.push({ type: 'h', level, children: parseInline(heading[2]) });
    } else if (bullet || numbered) {
      flushPara();
      flushQuote();
      const ordered = !!numbered;
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, start: numbered ? Number(numbered[1]) : 1, items: [] };
      }
      list.items.push(numbered ? numbered[2] : bullet![1]);
    } else if (/^\s*>/.test(line)) {
      flushPara();
      flushList();
      quote.push(line.replace(/^\s*>\s?/, ''));
    } else if (list && /^\s{2,}\S/.test(raw)) {
      // a list item's continuation line
      list.items[list.items.length - 1] += ` ${line.trim()}`;
    } else {
      flushList();
      flushQuote();
      para.push(line.trim());
    }
  }
  flush();
  return blocks;
}

/** The sermon ids an answer cites, in order, once each */
export function citedSermons(text: string): number[] {
  const ids: number[] = [];
  for (const m of text.matchAll(/\[\[sermon:(\d+)\]\]/g)) {
    const id = Number(m[1]);
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

export const EXAMPLE_QUESTIONS = [
  'Have I already used the prodigal son as an illustration?',
  'Which sermons dealt with grief without using the word?',
  'How has my teaching on the Sabbath changed over the years?',
  'Which parts of 1 Peter have I never preached?',
  'Find three sermons I could build on for an Advent series on waiting.',
];
