// Indexing: only the everyday run is
// shown; the other modes sit under Advanced, which opens on its own when an
// advanced mode is the chosen one. Against a fake main process wrapped in
// ipcLike().
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/svelte';
import Indexing from '../../src/Application/App/electron/src/renderer/views/Indexing.svelte';
import { app } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { indexer, INDEX_MODES } from '../../src/Application/App/electron/src/renderer/lib/stores/indexer.svelte';
import type { AppConfig } from '../../src/Application/App/electron/src/renderer/lib/types';

const config = {
  hasApiKey: true, apiKeyHint: '1234', apiKeyStorage: 'keychain', apiKeyUnreadable: false,
  sermonFolder: '/Users/me/Sermons', databaseLocation: '/Users/me/.sermon-index/sermon_index.db',
  lastIndexTime: null, version: '1.0.0', enableClaudeIntegration: true, claudeModel: 'claude-haiku-4-5',
  theme: 'dark', setupComplete: true, enableChat: false, chatModel: 'claude-opus-5-5',
  examineModel: 'claude-haiku-5-5',
} as AppConfig;

const api = {
  startIndexer: vi.fn(async (_options: unknown) => ({ success: true })),
  getIndexerStatus: vi.fn(async () => ({ running: false, migrateOnly: false })),
};

const radio = (name: RegExp | string) => screen.queryByRole('radio', { name });
const advanced = () => screen.getByRole('button', { name: /Advanced/ });

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  Object.assign(app, {
    ready: true, initError: null, databaseError: null, connected: true,
    schema: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false },
    info: { platform: 'darwin', version: '2.5.1', schemaRequired: 9 }, config,
    library: { kind: 'old', folder: '/Users/me/Sermons', problem: null, inboxRecreated: false },
  });
  Object.assign(indexer, { running: false, status: 'idle', mode: 'normal', summary: null, failure: null, lines: [] });
});

describe('the run modes', () => {
  it('Normal is the only everyday mode; every other one is advanced', () => {
    expect(INDEX_MODES.filter((m) => !m.advanced).map((m) => m.value)).toEqual(['normal']);
    expect(INDEX_MODES.filter((m) => m.advanced).map((m) => m.value)).toEqual([
      'reindex', 'rebuild-search', 'reparse-scripture', 'reapply-layout', 'reanalyze-roles',
    ]);
  });
});

describe('Indexing', () => {
  it('shows Normal, with the advanced modes closed under Advanced', () => {
    render(Indexing);
    expect((radio(/^Normal/) as HTMLInputElement).checked).toBe(true);
    expect(advanced().getAttribute('aria-expanded')).toBe('false');
    expect(radio(/Full re-index/)).toBeNull();
    expect(radio(/Rebuild search/)).toBeNull();
  });

  it('opening Advanced shows the other modes; choosing one and starting runs it', async () => {
    render(Indexing);
    await fireEvent.click(advanced());
    const rebuild = radio(/Rebuild search/) as HTMLInputElement;
    expect(rebuild).toBeTruthy();
    expect(radio(/Re-analyze scripture roles/)).toBeTruthy();
    await fireEvent.click(rebuild);
    expect((radio(/^Normal/) as HTMLInputElement).checked).toBe(false);
    await fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(api.startIndexer).toHaveBeenCalled());
    expect(api.startIndexer.mock.calls[0][0]).toMatchObject({ rebuildSearch: true, enableClaudeIntegration: false });
  });

  it('closing Advanced with an advanced mode chosen says which one is chosen', async () => {
    render(Indexing);
    await fireEvent.click(advanced());
    await fireEvent.click(radio(/Re-parse scripture/) as HTMLInputElement);
    await fireEvent.click(advanced());
    expect(advanced().textContent).toMatch(/Re-parse scripture chosen/);
  });

  it('opens Advanced on its own when the last run was an advanced mode', () => {
    indexer.mode = 'reapply-layout';
    render(Indexing);
    expect(advanced().getAttribute('aria-expanded')).toBe('true');
    expect((radio(/Re-apply the library layout/) as HTMLInputElement).checked).toBe(true);
  });

  it('a managed library has no layout to re-apply, even when that was the last run', async () => {
    app.library = { kind: 'managed', folder: '/Users/me/Sermons', problem: null, inboxRecreated: false } as never;
    indexer.mode = 'reapply-layout';
    render(Indexing);
    await waitFor(() => expect((radio(/^Normal/) as HTMLInputElement).checked).toBe(true));
    if (advanced().getAttribute('aria-expanded') !== 'true') await fireEvent.click(advanced());
    expect(radio(/Full re-index/)).toBeTruthy();
    expect(radio(/Re-apply the library layout/)).toBeNull();
  });
});
