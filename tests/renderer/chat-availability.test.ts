// Ask your library, Phase 1 (docs/ai-chat-plan.md): the chat shows only
// while it is available (turned on, Claude on, a readable API key): the
// sidebar item, ⌘7, the palette entries and #/ask; and Settings › AI, where
// Claude's switch is now "Enable Claude integration". Against a fake main
// process wrapped in ipcLike().
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/svelte';
import fixture from '../fixtures/chat_availability_cases.json';
import App from '../../src/Application/App/electron/src/renderer/App.svelte';
import Sidebar from '../../src/Application/App/electron/src/renderer/lib/shell/Sidebar.svelte';
import CommandPalette from '../../src/Application/App/electron/src/renderer/lib/shell/CommandPalette.svelte';
import Settings from '../../src/Application/App/electron/src/renderer/views/Settings.svelte';
import ConfirmHost from '../../src/Application/App/electron/src/renderer/lib/components/ConfirmHost.svelte';
import { chatOffMessage, chatStatus } from '../../src/Application/App/electron/src/renderer/lib/chat';
import { mainNav } from '../../src/Application/App/electron/src/renderer/lib/nav';
import { app } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { openPalette, palette } from '../../src/Application/App/electron/src/renderer/lib/stores/palette.svelte';
import { startRouter, route } from '../../src/Application/App/electron/src/renderer/lib/router.svelte';
import { dialogs, settleConfirm } from '../../src/Application/App/electron/src/renderer/lib/stores/dialogs.svelte';
import type { AppConfig } from '../../src/Application/App/electron/src/renderer/lib/types';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** publicConfig() as main gives it, for a config as main loads it */
function publicOf(config: Record<string, unknown>): Partial<AppConfig> {
  const { apiKey, apiKeyEncrypted, ...rest } = config;
  return { ...rest, hasApiKey: !!apiKey, apiKeyUnreadable: !apiKey && !!apiKeyEncrypted } as Partial<AppConfig>;
}

const ON = { enableChat: true, enableClaudeIntegration: true, hasApiKey: true, apiKeyUnreadable: false };

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    hasApiKey: true, apiKeyHint: '1234', apiKeyStorage: 'keychain', apiKeyUnreadable: false,
    sermonFolder: '/Users/me/Sermons', databaseLocation: '/Users/me/.sermon-index/sermon_index.db',
    lastIndexTime: null, version: '1.0.0', enableClaudeIntegration: true, claudeModel: 'claude-haiku-4-5',
    libraryFolders: [], theme: 'dark', setupComplete: true, enableChat: true, chatModel: 'claude-opus-5-5',
    examineModel: 'claude-haiku-5-5',
    ...overrides,
  };
}

const api = {
  getConfig: vi.fn(async () => app.config),
  getAppInfo: vi.fn(async () => ({ version: '2.5.0', platform: 'darwin', isPackaged: false, isDev: true, homeDir: '/Users/me', schemaRequired: 9 })),
  updateConfig: vi.fn(async (changes: Record<string, unknown>) => ({ success: true, data: { ...app.config, ...changes } })),
  listClaudeModels: vi.fn(async () => ({ success: true, models: [{ id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' }, { id: 'claude-haiku-4-5', displayName: 'Claude Haiku 4.5' }] })),
  getPromptTemplate: vi.fn(async () => 'Analyze {text}'),
  getDefaultPromptTemplate: vi.fn(async () => 'Analyze {text}'),
  getSubfolders: vi.fn(async () => []),
  getIndexerStatus: vi.fn(async () => ({ running: false, migrateOnly: false })),
  onIndexerOutput: vi.fn(() => () => {}),
  onIndexerError: vi.fn(() => () => {}),
  onIndexerComplete: vi.fn(() => () => {}),
  onDatabaseChanged: vi.fn(() => () => {}),
  onNavigateHistory: vi.fn(() => () => {}),
  onChatEvent: vi.fn(() => () => {}),
  database: {
    isConnected: vi.fn(async () => false),
    schemaStatus: vi.fn(async () => ({ success: true, data: null })),
    lastIndexed: vi.fn(async () => ({ success: true, data: null })),
  },
  chat: {
    list: vi.fn(async () => ({ success: true, data: [{ id: 'a', title: 'Grief', createdAt: '', updatedAt: '', model: null, turnCount: 1 }] })),
    count: vi.fn(async () => ({ success: true, data: 1 })),
    deleteAll: vi.fn(async () => ({ success: true, data: 1 })),
  },
  v2: {
    search: vi.fn(async () => ({ success: true, data: { query: { text: 'grief' }, passage: null, text: { hits: [], total: 0 }, entities: { topics: [], series: [] } } })),
  },
};

/** The shell, once its start-up (initApp: config, database status) is done */
async function renderApp() {
  render(App);
  await waitFor(() => expect(api.database.isConnected).toHaveBeenCalled());
  await tick();
}

async function goTo(hash: string) {
  startRouter('/overview');
  history.replaceState(null, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await tick();
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  // No library open, unless a test opens one
  api.database.isConnected.mockResolvedValue(false);
  api.database.schemaStatus.mockResolvedValue({ success: true, data: null });
  palette.open = false;
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  Object.assign(app, {
    ready: true, initError: null, databaseError: null, connected: false, schema: null,
    info: { platform: 'darwin', version: '2.5.0', schemaRequired: 9 }, config: config(),
  });
});

describe('the availability rule (lib/chat.ts) agrees with main over the shared cases', () => {
  for (const c of fixture.cases) {
    it(c.name, () => {
      const status = chatStatus(publicOf(c.config));
      expect([status.available, status.reason]).toEqual([c.expect.available, c.expect.reason]);
      expect(status.keyUnreadable).toBe(!!(c.expect as { keyUnreadable?: boolean }).keyUnreadable);
    });
  }

  it('each reason says what to fix, naming Settings › AI or the key', () => {
    expect(chatOffMessage('off')).toBe('Turn on Ask your library in Settings › AI');
    expect(chatOffMessage('claude-off')).toBe('Claude is turned off in Settings › AI');
    expect(chatOffMessage('no-key')).toBe('Add an API key in Settings › AI');
    expect(chatOffMessage('no-key', true)).toBe('The saved API key can’t be read here: enter it again');
  });
});

describe('where the chat shows', () => {
  const FAILING: Array<[string, Partial<AppConfig>]> = [
    ['the chat is off', { enableChat: false }],
    ['Claude is off', { enableClaudeIntegration: false }],
    ['there is no API key', { hasApiKey: false }],
    ['the key can’t be read', { hasApiKey: false, apiKeyUnreadable: true }],
  ];

  it('mainNav adds Ask (⌘7) only when available', () => {
    expect(mainNav(config()).map((n) => n.name)).toContain('ask');
    expect(mainNav(config()).find((n) => n.name === 'ask')?.shortcut).toBe('7');
    // Under Overview in the sidebar; the other pages keep their digits
    expect(mainNav(config()).map((n) => `${n.name}:${n.shortcut}`)).toEqual(['overview:1', 'ask:7', 'search:2', 'scriptures:3', 'topics:4', 'sermons:5', 'series:6']);
    for (const [, overrides] of FAILING) expect(mainNav(config(overrides)).map((n) => n.name)).not.toContain('ask');
  });

  for (const [name, overrides] of FAILING) {
    it(`no sidebar item when ${name}`, () => {
      app.config = config(overrides);
      render(Sidebar);
      expect(screen.queryByRole('link', { name: /Ask/ })).toBeNull();
      expect(screen.getByRole('link', { name: /Series/ })).toBeTruthy();
    });
  }

  it('the sidebar item appears when everything holds, and goes when Claude is switched off', async () => {
    render(Sidebar);
    expect(screen.getByRole('link', { name: /Ask/ }).getAttribute('href')).toBe('#/ask');
    app.config = config({ enableClaudeIntegration: false });
    await tick();
    expect(screen.queryByRole('link', { name: /Ask/ })).toBeNull();
  });

  it('⌘7 goes to Ask only while it is available', async () => {
    await goTo('#/overview');
    app.config = config({ enableClaudeIntegration: false });
    await renderApp();
    await fireEvent.keyDown(window, { key: '7', ctrlKey: true });
    await tick();
    expect(route.name).toBe('overview');
    app.config = config();
    await tick();
    await fireEvent.keyDown(window, { key: '7', ctrlKey: true });
    await waitFor(() => expect(route.name).toBe('ask'));
  });

  it('#/ask shows why the chat is off, with the way to Settings › AI', async () => {
    await goTo('#/ask');
    app.config = config({ hasApiKey: false, apiKeyUnreadable: true });
    await renderApp();
    expect(await screen.findByText('The chat is off')).toBeTruthy();
    expect(screen.getByText(/The saved API key can’t be read here: enter it again/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Settings' }).getAttribute('href')).toBe('#/settings?section=ai');
  });

  it('the Ask view is unmounted (and the notice shown) when Claude is turned off', async () => {
    // A library is open, so the chat itself shows
    api.database.isConnected.mockResolvedValue(true);
    api.database.schemaStatus.mockResolvedValue({ success: true, data: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false } } as never);
    await goTo('#/ask');
    await renderApp();
    expect(await screen.findByText('Ask questions about your sermons in plain words.')).toBeTruthy();
    expect(screen.queryByText('The chat is off')).toBeNull();
    app.config = config({ enableClaudeIntegration: false });
    await tick();
    expect(screen.queryByText('Ask questions about your sermons in plain words.')).toBeNull();
    expect(screen.getByText(/Claude is turned off in Settings › AI/)).toBeTruthy();
  });

  it('the palette offers Ask only while it is available, with the question filled in', async () => {
    await goTo('#/overview');
    app.config = config({ enableChat: false });
    render(CommandPalette);
    openPalette();
    await tick();
    expect(screen.queryByRole('option', { name: /Ask your library/ })).toBeNull();
    app.config = config();
    await tick();
    expect(screen.getByRole('option', { name: /Ask your library/ })).toBeTruthy();
    const box = screen.getByRole('combobox', { name: 'Search sermons' });
    await fireEvent.input(box, { target: { value: 'grief' } });
    const ask = await screen.findByRole('option', { name: /Ask about “grief”/ });
    await fireEvent.click(ask);
    await waitFor(() => expect(location.hash).toBe('#/ask?q=grief'));
    expect(palette.open).toBe(false);
  });
});

describe('Settings › AI', () => {
  const switchNamed = (name: string) => screen.getByRole('switch', { name });

  it('Claude’s switch is “Enable Claude integration”, its model the indexing model', async () => {
    render(Settings, { active: true });
    expect(switchNamed('Enable Claude integration')).toBeTruthy();
    expect(screen.queryByText('Use Claude when indexing')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Indexing model' })).toBeTruthy();
  });

  it('Ask your library is disabled, saying why, while Claude is off or there is no readable key', async () => {
    app.config = config({ enableChat: false, enableClaudeIntegration: false });
    render(Settings, { active: true });
    const ask = switchNamed('Ask your library');
    expect((ask as HTMLButtonElement).disabled).toBe(true);
    expect(ask.getAttribute('aria-describedby') && document.getElementById(ask.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Claude is turned off in Settings › AI',
    );
    app.config = config({ enableChat: false, hasApiKey: false });
    await tick();
    expect(document.getElementById(ask.getAttribute('aria-describedby')!)?.textContent).toBe('Add an API key in Settings › AI');
    expect(screen.queryByRole('combobox', { name: 'Chat model' })).toBeNull();
  });

  it('turning it on saves enableChat and shows the chat model, with the privacy note', async () => {
    app.config = config({ enableChat: false });
    render(Settings, { active: true });
    const ask = switchNamed('Ask your library');
    expect((ask as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('combobox', { name: 'Chat model' })).toBeNull();
    await fireEvent.click(ask);
    expect(api.updateConfig).toHaveBeenCalledWith({ enableChat: true });
    const model = await screen.findByRole('combobox', { name: 'Chat model' });
    expect((model as HTMLSelectElement).value).toBe('claude-opus-5-5');
    expect(screen.getByText(/is sent to Anthropic/)).toBeTruthy();
    await fireEvent.change(model, { target: { selectedIndex: 1 } });
    expect(api.updateConfig).toHaveBeenLastCalledWith({ chatModel: 'claude-haiku-4-5' });
  });

  it('the model for checking many sermons: shown only with the chat on, saved, and a saved model missing from the list kept', async () => {
    app.config = config({ enableChat: false });
    render(Settings, { active: true });
    expect(screen.queryByRole('combobox', { name: 'Model for checking many sermons' })).toBeNull();
    app.config = config();
    const select = (await screen.findByRole('combobox', { name: 'Model for checking many sermons' })) as HTMLSelectElement;
    // claude-haiku-5-5 isn't in the loaded list: still shown, and chosen
    await waitFor(() => expect([...select.options].map((o) => o.value)).toContain('claude-haiku-5-5'));
    expect(select.value).toBe('claude-haiku-5-5');
    expect(screen.getByText(/A smaller model keeps deep questions cheap/)).toBeTruthy();
    await fireEvent.change(select, { target: { value: 'claude-opus-5-5' } });
    expect(api.updateConfig).toHaveBeenLastCalledWith({ examineModel: 'claude-opus-5-5' });
  });

  it('Delete all chats asks first', async () => {
    render(Settings, { active: true });
    render(ConfirmHost);
    const button = await screen.findByRole('button', { name: 'Delete all chats' });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    await fireEvent.click(button);
    await waitFor(() => expect(dialogs.current).toBeTruthy());
    settleConfirm(true);
    await waitFor(() => expect(api.chat.deleteAll).toHaveBeenCalled());
  });

  it('a chat left on can still be turned off after Claude is turned off', async () => {
    app.config = config({ enableClaudeIntegration: false });
    render(Settings, { active: true });
    const ask = switchNamed('Ask your library');
    expect(ask.getAttribute('aria-checked')).toBe('true');
    expect((ask as HTMLButtonElement).disabled).toBe(false);
    await fireEvent.click(ask);
    expect(api.updateConfig).toHaveBeenCalledWith({ enableChat: false });
  });

  it('#/settings?section=ai scrolls to the AI card once, then drops the query', async () => {
    await goTo('#/settings?section=ai');
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    render(Settings, { active: true });
    await waitFor(() => expect(location.hash).toBe('#/settings'));
    expect(scrolled.mock.contexts).toContain(document.getElementById('ai'));
    scrolled.mockClear();
    app.config = config({ theme: 'light' });
    await tick();
    expect(scrolled).not.toHaveBeenCalled();
    scrolled.mockRestore();
  });
});
