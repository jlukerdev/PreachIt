// Ask your library, Phase 6 (docs/ai-chat-plan.md): the chat view against a
// fake main process wrapped in ipcLike(): asking, the streamed answer and its
// activity lines, Stop, stored chats (open, rename, delete), sermon links,
// the usage line, the palette's question; and the pieces it is built from
// (lib/chat.ts: the Markdown subset, activity lines, cost).
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/svelte';
import Ask from '../../src/Application/App/electron/src/renderer/views/Ask.svelte';
import ChatAnswer from '../../src/Application/App/electron/src/renderer/lib/domain/ChatAnswer.svelte';
import ChatActivity from '../../src/Application/App/electron/src/renderer/lib/domain/ChatActivity.svelte';
import ConfirmHost from '../../src/Application/App/electron/src/renderer/lib/components/ConfirmHost.svelte';
import {
  activityLine,
  citedSermons,
  estimateCost,
  parseAnswer,
  parseInline,
  splitFollowUps,
  usageLine,
} from '../../src/Application/App/electron/src/renderer/lib/chat';
import { app } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { route, startRouter } from '../../src/Application/App/electron/src/renderer/lib/router.svelte';
import { runShortcut } from '../../src/Application/App/electron/src/renderer/lib/shortcuts';
import { dialogs, settleConfirm } from '../../src/Application/App/electron/src/renderer/lib/stores/dialogs.svelte';
import type { ChatEvent, ChatTurn, ChatUsage, Conversation } from '../../src/Application/App/electron/src/renderer/lib/types';

const tick = () => new Promise((r) => setTimeout(r, 0));

const USAGE: ChatUsage = { input: 2000, output: 500, cacheRead: 30000, cacheWrite: 0, examineInput: 100000, examineOutput: 4000 };

function turn(overrides: Partial<ChatTurn> = {}): ChatTurn {
  return {
    question: 'Have I preached on grace?', messageIndex: 0, activity: [], answer: 'Yes, in [[sermon:1]].',
    usage: USAGE, status: 'done', error: null, model: 'claude-opus-5-5', examineModel: 'claude-haiku-5-5',
    startedAt: '2026-12-09T10:00:00.000Z', finishedAt: '2026-12-09T10:00:30.000Z', ...overrides,
  };
}

const CHAT: Conversation = {
  id: 'aaaa-1111', title: 'Have I preached on grace?', createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:00:30.000Z',
  model: 'claude-opus-5-5', messages: [], turns: [turn()], usage: USAGE,
};

// Enough of a sermon for its link and the detail pane
const SERMON = {
  id: 1, title: 'Called and Justified', filename: 'a.docx', filepath: 'Romans/a.docx', absolutePath: '/lib/Romans/a.docx', documentExists: true,
  summary: 'Romans 8:30.', preachedDate: '2024-02-04', year: 2024, preachedLocation: 'OGBC',
  indexed: { title: 'Called and Justified', summary: 'Romans 8:30.', preachedDate: '2024-02-04', preachedYear: 2024, preachedLocation: 'OGBC' },
  edited: false, editedFields: [], archived: false, indexedAt: '2026-01-01T00:00:00Z', lastModified: null,
  mainTexts: [], citations: [], topics: [], topicTags: [], topicsEdited: false, rawTopics: [], applicationPoints: [], tone: [], series: null,
};

let listener: ((event: ChatEvent) => void) | null = null;
const emit = (event: ChatEvent) => listener?.(event);

const api = {
  getConfig: vi.fn(async () => app.config),
  onChatEvent: vi.fn((callback: (event: ChatEvent) => void) => {
    listener = callback;
    return () => {
      listener = null;
    };
  }),
  chat: {
    send: vi.fn(async () => ({ success: true, data: { conversationId: 'bbbb-2222' } })),
    stop: vi.fn(async () => ({ success: true, data: true })),
    list: vi.fn(async () => ({ success: true, data: [{ id: CHAT.id, title: CHAT.title, createdAt: CHAT.createdAt, updatedAt: CHAT.updatedAt, model: CHAT.model, turnCount: 1 }] })),
    count: vi.fn(async () => ({ success: true, data: 1 })),
    get: vi.fn(async (id: string) => ({ success: true, data: id === CHAT.id ? structuredClone(CHAT) : null })),
    rename: vi.fn(async (id: string, title: string) => ({ success: true, data: { ...CHAT, id, title } })),
    delete: vi.fn(async () => ({ success: true, data: true })),
    deleteAll: vi.fn(async () => ({ success: true, data: 1 })),
    copyAnswer: vi.fn(async () => ({ success: true, data: true })),
    export: vi.fn(async () => ({ success: true, data: '/Users/me/Documents/Grace.md' })),
    suggestQuestions: vi.fn(async (): Promise<unknown> => ({
      success: true,
      data: {
        questions: [
          { question: 'Have I used the story of the lost sheep before?', shows: 'Finds a reused illustration' },
          { question: 'Which parts of Romans have I never preached?', shows: 'Scripture gaps' },
        ],
        usage: { input: 4000, output: 500 },
        model: 'claude-opus-5-5',
      },
    })),
  },
  v2: {
    sermonDetail: vi.fn(async (id: number) => ({
      success: true,
      data: id === 1 ? SERMON : null,
    })),
  },
};

async function goTo(hash: string) {
  startRouter('/ask');
  history.replaceState(null, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await tick();
}

async function renderAsk(hash = '#/ask') {
  await goTo(hash);
  render(Ask, { active: true });
  render(ConfirmHost);
  await waitFor(() => expect(api.chat.list).toHaveBeenCalled());
  await tick();
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  listener = null;
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  Object.assign(app, {
    ready: true, initError: null, databaseError: null, connected: true,
    schema: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false },
    info: { platform: 'darwin', version: '2.5.0', schemaRequired: 9 },
    config: { enableChat: true, enableClaudeIntegration: true, hasApiKey: true, chatModel: 'claude-opus-5-5', examineModel: 'claude-haiku-5-5' },
  });
});

describe('the answer’s Markdown (lib/chat.ts)', () => {
  it('paragraphs, headings, lists and quotes', () => {
    const blocks = parseAnswer('## Found it\n\nIn **two** sermons:\n\n- [[sermon:12]]\n- [[sermon:48]], *briefly*\n\n1. first\n2. second\n\n> A quote\n\nAfter.');
    expect(blocks.map((b) => b.type)).toEqual(['h', 'p', 'list', 'list', 'quote', 'p']);
    expect(parseAnswer('## Teaching on C#\n\n* * *\n\n---\n\n## Done ##').map((b) => b.type)).toEqual(['h', 'rule', 'rule', 'h']);
    expect(parseAnswer('## Teaching on C#')[0]).toMatchObject({ children: [{ type: 'text', text: 'Teaching on C#' }] });
    expect(parseAnswer('## Done ##')[0]).toMatchObject({ children: [{ type: 'text', text: 'Done' }] });
    expect(blocks[0]).toMatchObject({ type: 'h', level: 3 });
    expect(blocks[2]).toMatchObject({ type: 'list', ordered: false });
    expect(blocks[3]).toMatchObject({ type: 'list', ordered: true, start: 1 });
  });

  it('inline: bold, italics, code and sermon links; half-written markup stays text', () => {
    expect(parseInline('a **b** *c* `d` [[sermon:7]]')).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'strong', children: [{ type: 'text', text: 'b' }] },
      { type: 'text', text: ' ' },
      { type: 'em', children: [{ type: 'text', text: 'c' }] },
      { type: 'text', text: ' ' },
      { type: 'code', text: 'd' },
      { type: 'text', text: ' ' },
      { type: 'sermon', id: 7 },
    ]);
    expect(parseInline('see [[sermon:1')).toEqual([{ type: 'text', text: 'see [[sermon:1' }]);
    expect(parseInline('**unclosed')).toEqual([{ type: 'text', text: '**unclosed' }]);
    expect(parseInline('2 * 3 * 4')).toEqual([{ type: 'text', text: '2 * 3 * 4' }]);
    expect(parseInline('<script>alert(1)</script>')).toEqual([{ type: 'text', text: '<script>alert(1)</script>' }]);
    expect(citedSermons('[[sermon:3]] and [[sermon:1]], again [[sermon:3]]')).toEqual([3, 1]);
  });

  it('renders as elements, never HTML: a script in the answer is text', async () => {
    render(ChatAnswer, { text: 'Hello <b>there</b> <img src=x onerror=alert(1)>\n\n- one\n- two' });
    expect(screen.getByText(/Hello <b>there<\/b>/)).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('sermon links show the title and year; a missing sermon is “Unknown sermon”', async () => {
    render(ChatAnswer, { text: 'See [[sermon:1]] and [[sermon:99]].' });
    const link = await screen.findByRole('link', { name: /Called and Justified/ });
    expect(link.getAttribute('href')).toBe('#/sermons?id=1'); // outside the Ask view
    expect(link.textContent).toContain('(2024)');
    expect(await screen.findByText('Unknown sermon')).toBeTruthy();
  });

  it('a sermon whose lookup fails stays a link to it, not “Unknown sermon”', async () => {
    api.v2.sermonDetail.mockImplementationOnce(async () => {
      throw new Error('The database is busy');
    });
    render(ChatAnswer, { text: 'See [[sermon:7]].' });
    await waitFor(() => expect(api.v2.sermonDetail).toHaveBeenCalledWith(7));
    await tick();
    const link = screen.getByRole('link', { name: /Sermon 7/ });
    expect(link.getAttribute('href')).toBe('#/sermons?id=7');
    expect(screen.queryByText('Unknown sermon')).toBeNull();
  });
});

describe('suggested follow-ups (lib/chat.ts)', () => {
  it('[[followup: …]] lines come out of the answer as questions; one still being written is hidden', () => {
    expect(splitFollowUps('Yes, twice.\n\n[[followup: Which year?]]\n[[Follow-up:  And  where? ]]\n[[followup: Which year?]]')).toEqual({
      body: 'Yes, twice.',
      followUps: ['Which year?', 'And where?'],
    });
    expect(splitFollowUps('Yes.\n\n[[followup: Which')).toEqual({ body: 'Yes.', followUps: [] });
    expect(splitFollowUps('Yes.\n\n[[fol')).toEqual({ body: 'Yes.', followUps: [] });
    // a citation on the last line is kept
    expect(splitFollowUps('See\n[[sermon:4]]').body).toBe('See\n[[sermon:4]]');
    expect(splitFollowUps('a\n[[followup: 1]]\n[[followup: 2]]\n[[followup: 3]]\n[[followup: 4]]').followUps).toHaveLength(3);
  });
});

describe('activity lines and cost (lib/chat.ts)', () => {
  it('says what each tool did in plain words', () => {
    expect(activityLine({ id: '1', tool: 'search_sermons', input: { query: 'lament' }, done: true, summary: { total: 38 } })).toEqual({ text: 'Searched “lament”', result: '38 sermons' });
    expect(activityLine({ id: '2', tool: 'get_sermon_text', input: { id: 4 }, done: true, summary: { title: 'The God Who Weeps', year: 2019 } })).toEqual({ text: 'Reading', title: 'The God Who Weeps', result: '2019' });
    expect(activityLine({ id: '3', tool: 'examine_sermons', input: { sermon_ids: [1, 2, 3] }, progress: { done: 12, total: 38 } }).text).toBe('Checking 38 sermons: 12 done');
    expect(activityLine({ id: '4', tool: 'examine_sermons', input: { sermon_ids: [1, 2] }, done: true, summary: { count: 1, total: 2 } })).toEqual({ text: 'Checked 2 sermons', result: '1 relevant' });
    expect(activityLine({ id: '5', tool: 'get_sermon', input: { id: 9 }, done: true, summary: { error: 'There is no sermon with id 9' } })).toMatchObject({ failed: true, result: 'failed' });
  });

  it('prices the chat at its model and examine_sermons at its own; an unknown model shows tokens only', () => {
    // Opus 5.5: 2000×4 + 500×20 + 30000×0.2 = 24000; Haiku 5.5: 100000×0.1 + 4000×0.5 = 12000 (per million)
    expect(estimateCost(USAGE, 'claude-opus-5-5', 'claude-haiku-5-5')).toBeCloseTo(0.036, 6);
    expect(estimateCost(USAGE, 'claude-future-9', 'claude-haiku-5-5')).toBeNull();
    // Cache writes: 5-minute ones at 1.25× input, hour-long ones (the chat's) at 2×
    const writes = { ...USAGE, cacheRead: 0, examineInput: 0, examineOutput: 0, input: 0, output: 0, cacheWrite: 1_000_000, cacheWriteLong: 600_000 };
    expect(estimateCost(writes, 'claude-opus-5-5')).toBeCloseTo(0.4 * 5 + 0.6 * 8, 6);
    // a chat from before 2.5 has no cacheWriteLong: all 5-minute writes
    expect(estimateCost({ ...writes, cacheWriteLong: undefined }, 'claude-opus-5-5')).toBeCloseTo(5, 6);
    expect(estimateCost(USAGE, 'claude-opus-5-5', 'claude-future-9')).toBeNull();
    expect(estimateCost({ ...USAGE, examineInput: 0, examineOutput: 0 }, 'claude-opus-5-5', 'claude-future-9')).toBeCloseTo(0.024, 6);
    expect(usageLine(USAGE, 'claude-opus-5-5', 'claude-haiku-5-5')).toBe('136,500 tokens · about $0.04');
    expect(usageLine(USAGE, 'claude-future-9', null)).toBe('136,500 tokens');
    expect(usageLine({ ...USAGE, input: 10, output: 1, cacheRead: 0, examineInput: 0, examineOutput: 0 }, 'claude-opus-5-5')).toBe('11 tokens · about under $0.01');
  });
});

describe('ChatActivity', () => {
  it('open while working, folded once the answer arrives', async () => {
    const activity = [{ id: 'a', tool: 'search_sermons', input: { query: 'grace' }, done: true, summary: { total: 3 } }];
    const view = render(ChatActivity, { activity, running: true });
    expect(screen.getByRole('button', { name: /Working/ }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Searched “grace”')).toBeTruthy();
    await view.rerender({ activity, running: false });
    const toggle = screen.getByRole('button', { name: /Looked at the library 1 time/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(toggle);
    expect(screen.getByText('Searched “grace”')).toBeTruthy();
  });
});

describe('the Ask view', () => {
  it('empty: the privacy note, no fixed examples; asking sends the question', async () => {
    await renderAsk();
    expect(screen.getByText('Ask questions about your sermons in plain words.')).toBeTruthy();
    expect(screen.getByText(/is sent to Anthropic/)).toBeTruthy();
    const box = screen.getByRole('textbox', { name: 'Your question' });
    await fireEvent.input(box, { target: { value: 'Have I preached on hope?' } });
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(api.chat.send).toHaveBeenCalledWith({ conversationId: null, question: 'Have I preached on hope?' }));
    await waitFor(() => expect(route.query.chat).toBe('bbbb-2222'));
    expect(api.chat.suggestQuestions).not.toHaveBeenCalled(); // only when asked for
  });

  it('Suggest questions: Claude’s questions for this library, with what each shows and the cost; one is asked on a click', async () => {
    await renderAsk();
    expect(screen.queryByRole('list', { name: 'Suggested questions' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Suggest questions' }));
    const list = await screen.findByRole('list', { name: 'Suggested questions' });
    expect(api.chat.suggestQuestions).toHaveBeenCalledTimes(1);
    expect(within(list).getByText('Finds a reused illustration')).toBeTruthy();
    // Opus 5.5: 4000×4 + 500×20 per million = $0.026
    expect(screen.getByText('4,500 tokens · about $0.03')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Suggest others' })).toBeTruthy();
    await fireEvent.click(within(list).getByRole('button', { name: /lost sheep/ }));
    await waitFor(() => expect(api.chat.send).toHaveBeenCalledWith({ conversationId: null, question: 'Have I used the story of the lost sheep before?' }));
  });

  it('Suggest questions refused or failing: says why', async () => {
    api.chat.suggestQuestions.mockImplementationOnce(async () => ({ success: false, error: 'Anthropic’s rate limit was reached: wait a minute, then ask again' }));
    await renderAsk();
    await fireEvent.click(screen.getByRole('button', { name: 'Suggest questions' }));
    expect(await screen.findByText(/rate limit was reached/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Suggest questions' })).toBeTruthy();
  });

  it('Shift+Enter doesn’t send', async () => {
    await renderAsk();
    const box = screen.getByRole('textbox', { name: 'Your question' });
    await fireEvent.input(box, { target: { value: 'line one' } });
    await fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(api.chat.send).not.toHaveBeenCalled();
  });

  it('streams the answer and the activity, offers Stop, then shows the finished turn with its usage', async () => {
    await renderAsk(`#/ask?chat=${CHAT.id}`);
    await screen.findByText('Have I preached on grace?', { selector: '.question' });
    const live = turn({ question: 'And on hope?', status: 'running', answer: '', activity: [], usage: { ...USAGE, input: 0, output: 0, cacheRead: 0, examineInput: 0, examineOutput: 0 }, startedAt: '2026-12-09T11:00:00.000Z' });
    emit({ conversationId: CHAT.id, type: 'started', title: CHAT.title, turn: live });
    await tick();
    expect(screen.getByText('And on hope?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    emit({ conversationId: CHAT.id, type: 'text', text: 'Let me look. ', step: 0 });
    emit({ conversationId: CHAT.id, type: 'activity', activity: { id: 't1', tool: 'search_sermons', input: { query: 'hope' } } });
    await tick();
    expect(screen.getByText('Let me look.')).toBeTruthy();
    expect(screen.getByText('Searched “hope”')).toBeTruthy();
    emit({ conversationId: CHAT.id, type: 'activity', activity: { id: 't1', tool: 'search_sermons', input: { query: 'hope' }, done: true, summary: { total: 2 } } });
    emit({ conversationId: CHAT.id, type: 'text', text: 'Yes: ', step: 1 });
    emit({ conversationId: CHAT.id, type: 'text', text: '[[sermon:1]].', step: 1 });
    await tick();
    expect(screen.queryByText('Let me look.')).toBeNull(); // the answer is the last step's
    // the stored answer's link, and the one being written
    await waitFor(() => expect(screen.getAllByRole('link', { name: /Called and Justified/ })).toHaveLength(2));
    await fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(api.chat.stop).toHaveBeenCalledWith(CHAT.id);
    emit({ conversationId: CHAT.id, type: 'done', turn: { ...live, status: 'done', answer: 'Yes: [[sermon:1]].', activity: [{ id: 't1', tool: 'search_sermons', input: { query: 'hope' }, done: true, summary: { total: 2 } }], usage: USAGE, finishedAt: '2026-12-09T11:00:20.000Z' } });
    await tick();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(screen.getAllByText('136,500 tokens · about $0.04')).toHaveLength(2);
    // The activity folds once the answer is in
    const toggles = screen.getAllByRole('button', { name: /Looked at the library/ });
    expect(toggles.every((t) => t.getAttribute('aria-expanded') === 'false')).toBe(true);
  });

  it('a turn that stopped, was refused or failed says so', async () => {
    api.chat.get.mockResolvedValueOnce({
      success: true,
      data: { ...structuredClone(CHAT), turns: [turn({ status: 'stopped', answer: 'Partial' }), turn({ status: 'error', answer: '', error: 'The API key was refused: check it in Settings › AI' })] },
    });
    await renderAsk(`#/ask?chat=${CHAT.id}`);
    expect(await screen.findByText('Stopped before the answer was finished.')).toBeTruthy();
    expect(screen.getByText('The API key was refused: check it in Settings › AI')).toBeTruthy();
  });

  it('another chat answering: no Stop here, asking waits, and it says why', async () => {
    await renderAsk(`#/ask?chat=${CHAT.id}`);
    await screen.findByText('Have I preached on grace?', { selector: '.question' });
    emit({ conversationId: 'cccc-3333', type: 'started', title: 'Elsewhere', turn: turn({ status: 'running' }) });
    await tick();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(screen.getByText(/Another chat is still being answered/)).toBeTruthy();
    const box = screen.getByRole('textbox', { name: 'Your question' });
    await fireEvent.input(box, { target: { value: 'More?' } });
    await fireEvent.keyDown(box, { key: 'Enter' });
    expect(api.chat.send).not.toHaveBeenCalled();
  });

  it('a turn still running that this window didn’t see start: in progress, Stop, read again until it ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const runningChat = { ...structuredClone(CHAT), turns: [turn({ status: 'running', answer: '' })] };
      api.chat.get.mockResolvedValueOnce({ success: true, data: runningChat });
      await renderAsk(`#/ask?chat=${CHAT.id}`);
      expect(await screen.findByText('Thinking…')).toBeTruthy();
      await fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
      expect(api.chat.stop).toHaveBeenCalledWith(CHAT.id);
      await vi.advanceTimersByTimeAsync(2100);
      await waitFor(() => expect(screen.queryByText('Thinking…')).toBeNull());
      expect(api.chat.get.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('New chat and the palette’s question put the cursor in the question box', async () => {
    await renderAsk(`#/ask?chat=${CHAT.id}`);
    await fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Your question' })));
    (document.activeElement as HTMLElement).blur();
    await goTo('#/ask?q=grief');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Your question' })));
  });

  it('a refused send says why and reads the settings again', async () => {
    api.chat.send.mockResolvedValueOnce({ success: false, error: 'Claude is turned off in Settings › AI', reason: 'claude-off' } as never);
    await renderAsk();
    const box = screen.getByRole('textbox', { name: 'Your question' });
    await fireEvent.input(box, { target: { value: 'Anything?' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(await screen.findByText('Claude is turned off in Settings › AI')).toBeTruthy();
    expect(api.getConfig).toHaveBeenCalled();
  });

  it('the disabled event reads the settings again (the shell then shows the off notice)', async () => {
    await renderAsk();
    emit({ conversationId: null, type: 'disabled', reason: 'no-key' });
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
  });

  it('#/ask?q= fills in the question and drops it from the address', async () => {
    await renderAsk('#/ask?q=grief');
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Your question' }) as HTMLTextAreaElement).value).toBe('grief'));
    await waitFor(() => expect(route.query.q).toBeUndefined());
    expect(api.chat.send).not.toHaveBeenCalled();
  });

  it('chats deleted elsewhere (Settings › AI) are gone when the view is shown again', async () => {
    await goTo(`#/ask?chat=${CHAT.id}`);
    const view = render(Ask, { active: true });
    const nav = await screen.findByRole('navigation', { name: 'Chats' });
    await within(nav).findByRole('link', { name: /Have I preached on grace\?/ });
    await view.rerender({ active: false });
    const [list, get] = [api.chat.list.getMockImplementation()!, api.chat.get.getMockImplementation()!];
    api.chat.list.mockImplementation(async () => ({ success: true, data: [] }));
    api.chat.get.mockImplementation(async () => ({ success: true, data: null }));
    try {
      await view.rerender({ active: true });
      await waitFor(() => expect(within(nav).queryByRole('link', { name: /Have I preached on grace\?/ })).toBeNull());
      await waitFor(() => expect(location.hash).toBe('#/ask'));
    } finally {
      api.chat.list.mockImplementation(list);
      api.chat.get.mockImplementation(get);
    }
  });

  it('follow-ups: buttons under the last finished answer, not in it; clicking one asks it in this chat', async () => {
    const chat = structuredClone(CHAT);
    chat.turns = [
      turn({ answer: 'Earlier.\n[[followup: Old suggestion?]]' }),
      turn({ question: 'And mercy?', answer: 'Yes: [[sermon:1]].\n\n[[followup: Which year?]]\n[[followup: Where was it preached?]]' }),
    ];
    api.chat.get.mockImplementationOnce(async () => ({ success: true, data: chat }));
    await renderAsk(`#/ask?chat=${CHAT.id}`);
    const list = await screen.findByRole('list', { name: 'Suggested follow-up questions' });
    expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual(['Which year?', 'Where was it preached?']);
    expect(screen.queryByText(/followup/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Old suggestion?' })).toBeNull();
    await fireEvent.click(within(list).getByRole('button', { name: 'Which year?' }));
    await waitFor(() => expect(api.chat.send).toHaveBeenCalledWith({ conversationId: CHAT.id, question: 'Which year?' }));
  });

  it('a cited sermon opens in a pane beside the chat, not in Sermons; Close and Escape close it', async () => {
    await renderAsk(`#/ask?chat=${CHAT.id}`);
    const transcript = screen.getByRole('region', { name: 'Conversation' });
    const link = await within(transcript).findByRole('link', { name: /Called and Justified/ });
    expect(link.getAttribute('href')).toBe(`#/ask?chat=${CHAT.id}&sermon=1`);
    await goTo(link.getAttribute('href')!);
    const pane = await screen.findByRole('complementary', { name: 'Sermon details' });
    expect(await within(pane).findByRole('heading', { name: 'Called and Justified' })).toBeTruthy();
    expect(route.name).toBe('ask');
    expect(link.getAttribute('aria-current')).toBe('true');
    // the chat stays: the question is still there beside the pane
    expect(within(transcript).getByText('Have I preached on grace?')).toBeTruthy();
    await fireEvent.click(within(pane).getByRole('button', { name: 'Close details' }));
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Sermon details' })).toBeNull());
    expect(route.query).toEqual({ chat: CHAT.id });
    await goTo(`#/ask?chat=${CHAT.id}&sermon=1`);
    await screen.findByRole('complementary', { name: 'Sermon details' });
    expect(runShortcut('escape')).toBe(true);
    await waitFor(() => expect(route.query).toEqual({ chat: CHAT.id }));
  });

  it('Copy answer and Export chat go through main', async () => {
    await renderAsk(`#/ask?chat=${CHAT.id}`);
    await fireEvent.click(await screen.findByRole('button', { name: 'Copy answer' }));
    await waitFor(() => expect(api.chat.copyAnswer).toHaveBeenCalledWith(CHAT.id, 0));
    await fireEvent.click(screen.getByRole('button', { name: 'Export chat' }));
    await waitFor(() => expect(api.chat.export).toHaveBeenCalledWith(CHAT.id));
  });

  it('stored chats: listed, opened, renamed and deleted (after asking)', async () => {
    await renderAsk();
    const nav = screen.getByRole('navigation', { name: 'Chats' });
    const link = within(nav).getByRole('link', { name: /Have I preached on grace\?/ });
    expect(link.getAttribute('href')).toBe(`#/ask?chat=${CHAT.id}`);
    await fireEvent.click(within(nav).getByRole('button', { name: 'Rename “Have I preached on grace?”' }));
    const title = await screen.findByRole('textbox', { name: 'Title' });
    await fireEvent.input(title, { target: { value: 'Grace' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.chat.rename).toHaveBeenCalledWith(CHAT.id, 'Grace'));
    await fireEvent.click(within(nav).getByRole('button', { name: 'Delete “Have I preached on grace?”' }));
    await waitFor(() => expect(dialogs.current).toBeTruthy());
    settleConfirm(true);
    await waitFor(() => expect(api.chat.delete).toHaveBeenCalledWith(CHAT.id));
  });
});
