// Settings: three tabs in the address
// (#/settings/general, /library, /ai), the library's own pages under the
// Library tab, and the links into each tab. Against a fake main process
// wrapped in ipcLike().
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/svelte';
import Settings from '../../src/Application/App/electron/src/renderer/views/Settings.svelte';
import LibraryState from '../../src/Application/App/electron/src/renderer/views/LibraryState.svelte';
import { app } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { route, startRouter } from '../../src/Application/App/electron/src/renderer/lib/router.svelte';
import { dialogs, settleConfirm } from '../../src/Application/App/electron/src/renderer/lib/stores/dialogs.svelte';
import { settingsPage } from '../../src/Application/App/electron/src/renderer/lib/settings-tabs';
import type { AppConfig } from '../../src/Application/App/electron/src/renderer/lib/types';

const tick = () => new Promise((r) => setTimeout(r, 0));

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    hasApiKey: true, apiKeyHint: '1234', apiKeyStorage: 'keychain', apiKeyUnreadable: false,
    sermonFolder: '/Users/me/Sermons', databaseLocation: '/Users/me/.sermon-index/sermon_index.db',
    lastIndexTime: null, version: '1.0.0', enableClaudeIntegration: true, claudeModel: 'claude-haiku-4-5',
    sermonTemplate: '', theme: 'dark', setupComplete: true, enableChat: false, chatModel: 'claude-opus-5-5',
    examineModel: 'claude-haiku-5-5',
    ...overrides,
  };
}

const api = {
  updateConfig: vi.fn(async (changes: Record<string, unknown>) => ({ success: true, data: { ...app.config, ...changes } })),
  listClaudeModels: vi.fn(async () => ({ success: true, models: [{ id: 'claude-haiku-4-5', displayName: 'Claude Haiku 4.5' }] })),
  getPromptTemplate: vi.fn(async () => 'Analyze {text}'),
  getDefaultPromptTemplate: vi.fn(async () => 'Analyze {text}'),
  savePromptTemplate: vi.fn(async (_text: string) => true),
  selectFolder: vi.fn(async () => '/Users/me/Other'),
  inspectLibraryFolder: vi.fn(async (folder: string): Promise<unknown> => ({ success: true, data: { kind: 'library', folder, sermons: 3 } })),
  openLibrary: vi.fn(async (folder: string) => ({ success: true, data: { ...app.config, sermonFolder: folder, databaseLocation: `${folder}/sermon_index.db` } })),
  libraryStatus: vi.fn(async () => ({ success: true, data: { kind: 'managed', folder: '/Users/me/Other', problem: null, inboxRecreated: false } })),
  database: {
    isConnected: vi.fn(async () => true),
    schemaStatus: vi.fn(async () => ({ success: true, data: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false } })),
    lastIndexed: vi.fn(async () => ({ success: true, data: null })),
  },
  template: {
    choose: vi.fn(async (): Promise<unknown> => ({ success: true, data: { ...app.config, sermonTemplate: '/Users/me/Sermon.dotx' } })),
    clear: vi.fn(async () => ({ success: true, data: { ...app.config, sermonTemplate: '' } })),
    show: vi.fn(async () => ({ success: true, data: null })),
  },
  libraryBackups: vi.fn(async (): Promise<unknown> => ({ success: true, data: { available: false, backups: [] } })),
  restoreBackup: vi.fn(async (_id: string): Promise<unknown> => ({ success: true, data: { problems: [] } })),
  getIndexerStatus: vi.fn(async () => ({ running: false, migrateOnly: false })),
  chat: { count: vi.fn(async () => ({ success: true, data: 0 })) },
  v2: {
    getLayout: vi.fn(async () => ({
      success: true,
      data: { layout: { version: 1, mode: 'markers', levels: [], notSeries: [], seriesName: 'folder', filename: { date: null, title: false } }, saved: true, error: null },
    })),
    listTopics: vi.fn(async () => ({ success: true, data: { curated: true, topicCount: 12, groups: [{ id: 1, name: 'Faith', topics: [] }, { id: 2, name: 'Hope', topics: [] }], ungrouped: [], pendingSuggestions: 3 } })),
    locationVocabulary: vi.fn(async () => ({ success: true, data: { locations: [{ id: 1 }, { id: 2 }], suggestions: [] } })),
  },
};

async function goTo(hash: string) {
  startRouter('/overview');
  history.replaceState(null, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await tick();
}

const tab = (name: string) => screen.getByRole('tab', { name });

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  Object.assign(app, {
    ready: true, initError: null, databaseError: null, connected: true,
    library: { kind: 'old', folder: '/Users/me/Sermons', problem: null, inboxRecreated: false },
    schema: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false },
    info: { platform: 'darwin', version: '2.5.1', schemaRequired: 9 }, config: config(),
  });
});

describe('settingsPage', () => {
  it('reads the tab or the subpage from the address', () => {
    expect(settingsPage(undefined)).toEqual({ kind: 'tab', name: 'general' });
    expect(settingsPage('library')).toEqual({ kind: 'tab', name: 'library' });
    expect(settingsPage('ai')).toEqual({ kind: 'tab', name: 'ai' });
    expect(settingsPage('topics')).toEqual({ kind: 'subpage', name: 'topics' });
    expect(settingsPage('locations')).toEqual({ kind: 'subpage', name: 'locations' });
    expect(settingsPage('nonsense')).toEqual({ kind: 'tab', name: 'general' });
  });
});

describe('Settings tabs', () => {
  it('#/settings is General: theme, shortcuts and about, nothing of the other tabs', async () => {
    await goTo('#/settings');
    render(Settings, { active: true });
    expect(tab('General').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show shortcuts' })).toBeTruthy();
    expect(screen.getByText('2.5.1')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Enable Claude integration' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Sermon folder' })).toBeNull();
    // Nothing of the other tabs is loaded until it is shown
    expect(api.listClaudeModels).not.toHaveBeenCalled();
    expect(api.v2.listTopics).not.toHaveBeenCalled();
  });

  it('choosing a tab puts it in the address, and the address chooses the tab', async () => {
    await goTo('#/settings');
    render(Settings, { active: true });
    await fireEvent.click(tab('AI'));
    await waitFor(() => expect(location.hash).toBe('#/settings/ai'));
    expect(await screen.findByRole('switch', { name: 'Enable Claude integration' })).toBeTruthy();
    await waitFor(() => expect(api.listClaudeModels).toHaveBeenCalled());

    history.replaceState(null, '', '#/settings/library');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await tick();
    expect(route.params[0]).toBe('library');
    expect(tab('Library').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Sermon folder' })).toBeTruthy();
  });

  it('Library holds an older library’s folder and database, and summarises topics and locations with links to their pages', async () => {
    await goTo('#/settings/library');
    render(Settings, { active: true });
    expect(screen.getByRole('textbox', { name: 'Sermon folder' })).toBeTruthy();
    expect(screen.getByText('Its database is /Users/me/.sermon-index/sermon_index.db.')).toBeTruthy();
    expect(await screen.findByText(/12 topics in 2 groups/)).toBeTruthy();
    expect(screen.getByText('3 to review')).toBeTruthy();
    expect(await screen.findByText(/2 locations/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Manage topics' }).getAttribute('href')).toBe('#/settings/topics');
    expect(screen.getByRole('link', { name: 'Manage locations' }).getAttribute('href')).toBe('#/settings/locations');
    expect(screen.queryByRole('link', { name: /layout/i })).toBeNull();
  });

  it('an older library’s moved documents are found again without touching its database', async () => {
    await goTo('#/settings/library');
    render(Settings, { active: true });
    await fireEvent.click(screen.getByRole('button', { name: 'Choose…' }));
    await waitFor(() => expect(api.updateConfig).toHaveBeenCalledWith({ sermonFolder: '/Users/me/Other' }));
    expect(api.openLibrary).not.toHaveBeenCalled();
  });

  it('another library is opened by its folder alone; a managed one has no layout or database to set', async () => {
    await goTo('#/settings/library');
    render(Settings, { active: true });
    await fireEvent.click(screen.getByRole('button', { name: 'Open or create…' }));
    await waitFor(() => expect(api.openLibrary).toHaveBeenCalledWith('/Users/me/Other'));
    const folder = (await screen.findByRole('textbox', { name: 'Library folder' })) as HTMLInputElement;
    expect(folder.value).toBe('/Users/me/Other');
    expect(screen.queryByText(/Its database is/)).toBeNull();
    expect(screen.queryByRole('link', { name: /layout/i })).toBeNull();
    expect(api.updateConfig).not.toHaveBeenCalled();
  });

  it('arrow keys move through the tabs without adding history; a click adds it', async () => {
    await goTo('#/settings');
    render(Settings, { active: true });
    const before = history.length;
    await fireEvent.keyDown(tab('General'), { key: 'ArrowRight' });
    await waitFor(() => expect(location.hash).toBe('#/settings/library'));
    await fireEvent.keyDown(tab('Library'), { key: 'ArrowRight' });
    await waitFor(() => expect(location.hash).toBe('#/settings/ai'));
    expect(history.length).toBe(before);
    await fireEvent.click(tab('General'));
    await waitFor(() => expect(location.hash).toBe('#/settings/general'));
    expect(history.length).toBe(before + 1);
  });

  it('an edited prompt is saved when the AI tab is left, even without a blur, and only once', async () => {
    await goTo('#/settings/ai');
    render(Settings, { active: true });
    const box = (await screen.findByRole('textbox', { name: /Prompt template/ })) as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe('Analyze {text}'));
    await fireEvent.input(box, { target: { value: 'Analyze this sermon: {text}' } });
    await fireEvent.blur(box);
    await fireEvent.click(tab('Library'));
    await waitFor(() => expect(location.hash).toBe('#/settings/library'));
    await tick();
    expect(api.savePromptTemplate).toHaveBeenCalledTimes(1);
    expect(api.savePromptTemplate).toHaveBeenCalledWith('Analyze this sermon: {text}');

    // No blur at all: leaving still saves
    await fireEvent.click(tab('AI'));
    const again = (await screen.findByRole('textbox', { name: /Prompt template/ })) as HTMLTextAreaElement;
    await fireEvent.input(again, { target: { value: 'Read {text}' } });
    await fireEvent.click(tab('General'));
    await waitFor(() => expect(api.savePromptTemplate).toHaveBeenLastCalledWith('Read {text}'));
  });
});

describe('ways into Settings', () => {
  it('the library screens’ Open Settings goes to the Library tab', async () => {
    Object.assign(app, { connected: false, schema: null, library: null });
    await goTo('#/sermons');
    render(LibraryState, { children: (() => {}) as never });
    expect(screen.getByRole('link', { name: 'Open Settings' }).getAttribute('href')).toBe('#/settings/library');
  });
});

describe('Library backups', () => {
  const backups = [
    { id: 'b2', createdAt: '2026-01-06T15:00:00.000Z', reason: 'reindex', size: 10 },
    { id: 'b1', createdAt: '2026-01-05T15:00:00.000Z', reason: 'daily', size: 10 },
  ];

  it('are not shown for a library whose files the app does not manage', async () => {
    await goTo('#/settings/library');
    render(Settings, { active: true });
    await waitFor(() => expect(api.libraryBackups).toHaveBeenCalled());
    await tick();
    expect(screen.queryByRole('heading', { name: 'Backups' })).toBeNull();
  });

  it('restores the chosen one, once confirmed', async () => {
    api.libraryBackups.mockResolvedValue({ success: true, data: { available: true, backups } });
    await goTo('#/settings/library');
    render(Settings, { active: true });
    const select = (await screen.findByRole('combobox', { name: 'Backup' })) as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual([
      expect.stringMatching(/before a full re-index$/), expect.stringMatching(/daily$/)]);
    await fireEvent.change(select, { target: { value: 'b1' } });

    await fireEvent.click(screen.getByRole('button', { name: 'Restore…' }));
    expect(dialogs.current?.danger).toBe(true);
    settleConfirm(false);
    await tick();
    expect(api.restoreBackup).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Restore…' }));
    settleConfirm(true);
    await waitFor(() => expect(api.restoreBackup).toHaveBeenCalledWith('b1'));
    api.libraryBackups.mockResolvedValue({ success: true, data: { available: false, backups: [] } });
  });
});

describe('the template for new sermons', () => {
  it('is chosen, shown and cleared, in a managed library only', async () => {
    await goTo('#/settings/library');
    render(Settings, { active: true });
    expect(screen.queryByLabelText('Template')).toBeNull();
    app.library = { kind: 'managed', folder: '/lib', problem: null, inboxRecreated: false };
    const field = (await screen.findByLabelText('Template')) as HTMLInputElement;
    expect(field.value).toBe('');
    const choose = screen.getAllByRole('button', { name: 'Choose…' }).at(-1)!;
    api.template.choose.mockResolvedValueOnce({ success: true, data: null }); // cancelled
    await fireEvent.click(choose);
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    await fireEvent.click(choose);
    await waitFor(() => expect(field.value).toBe('/Users/me/Sermon.dotx'));
    await fireEvent.click(screen.getByRole('button', { name: 'Reveal in Finder' }));
    expect(api.template.show).toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(field.value).toBe(''));
  });
});
