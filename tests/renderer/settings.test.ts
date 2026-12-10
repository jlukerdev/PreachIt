// Settings (2.5.1, docs/v-next-plan.md Phase 1): three tabs in the address
// (#/settings/general, /library, /ai), the library's own pages under the
// Library tab, and the links into each tab. Against a fake main process
// wrapped in ipcLike().
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/svelte';
import Settings from '../../src/Application/App/electron/src/renderer/views/Settings.svelte';
import { app } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { route, startRouter } from '../../src/Application/App/electron/src/renderer/lib/router.svelte';
import { settingsPage } from '../../src/Application/App/electron/src/renderer/lib/settings-tabs';
import type { AppConfig } from '../../src/Application/App/electron/src/renderer/lib/types';

const tick = () => new Promise((r) => setTimeout(r, 0));

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    hasApiKey: true, apiKeyHint: '1234', apiKeyStorage: 'keychain', apiKeyUnreadable: false,
    sermonFolder: '/Users/me/Sermons', databaseLocation: '/Users/me/.sermon-index/sermon_index.db',
    lastIndexTime: null, version: '1.0.0', enableClaudeIntegration: true, claudeModel: 'claude-haiku-4-5',
    libraryFolders: [], theme: 'dark', setupComplete: true, enableChat: false, chatModel: 'claude-opus-5-5',
    examineModel: 'claude-haiku-5-5',
    ...overrides,
  };
}

const api = {
  updateConfig: vi.fn(async (changes: Record<string, unknown>) => ({ success: true, data: { ...app.config, ...changes } })),
  listClaudeModels: vi.fn(async () => ({ success: true, models: [{ id: 'claude-haiku-4-5', displayName: 'Claude Haiku 4.5' }] })),
  getPromptTemplate: vi.fn(async () => 'Analyze {text}'),
  getDefaultPromptTemplate: vi.fn(async () => 'Analyze {text}'),
  getSubfolders: vi.fn(async () => []),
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
    expect(settingsPage('layout')).toEqual({ kind: 'subpage', name: 'layout' });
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

  it('Library holds the folder and database, and summarises layout, topics and locations with links to their pages', async () => {
    await goTo('#/settings/library');
    render(Settings, { active: true });
    expect(screen.getByRole('textbox', { name: 'Sermon folder' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Database file' })).toBeTruthy();
    expect(await screen.findByText(/12 topics in 2 groups/)).toBeTruthy();
    expect(screen.getByText('3 to review')).toBeTruthy();
    expect(await screen.findByText(/2 locations/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Manage topics' }).getAttribute('href')).toBe('#/settings/topics');
    expect(screen.getByRole('link', { name: 'Manage locations' }).getAttribute('href')).toBe('#/settings/locations');
    expect((await screen.findByRole('link', { name: 'Series folders and layout' })).getAttribute('href')).toBe('#/settings/layout');
  });
});
