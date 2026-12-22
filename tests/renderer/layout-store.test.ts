// Re-applying the library layout through the indexer store, against a fake main process.
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  indexer,
  initIndexer,
} from '../../src/Application/App/electron/src/renderer/lib/stores/indexer.svelte';
import type { IndexerComplete, LibraryLayout } from '../../src/Application/App/electron/src/renderer/lib/types';

const LAYOUT: LibraryLayout = {
  version: 1,
  mode: 'levels',
  levels: ['year', 'series'],
  notSeries: [],
  seriesName: 'folder',
  filename: { date: 'YMD', title: true },
};

let complete: ((data: IndexerComplete) => void) | null = null;

const api = {
  onIndexerOutput: vi.fn(() => () => {}),
  onIndexerError: vi.fn(() => () => {}),
  onIndexerComplete: vi.fn((callback: (data: IndexerComplete) => void) => {
    complete = callback;
    return () => {};
  }),
  getIndexerStatus: vi.fn(async () => ({ running: false, migrateOnly: false, topicStep: null })),
  libraryStatus: vi.fn(async () => ({ success: true, data: { kind: 'old', folder: '/S', problem: null, inboxRecreated: false } })),
  database: {
    isConnected: vi.fn(async () => true),
    schemaStatus: vi.fn(async () => ({ success: true, data: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false } })),
    lastIndexed: vi.fn(async () => ({ success: true, data: null })),
  },
};

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  Object.assign(indexer, { running: false, upgrading: false, status: 'idle' });
  await initIndexer();
});

describe('startIndexing: re-applying the layout', () => {
  it('confirmed (the caller showed the changes): sends the layout as a plain copy, never Claude, even with no API key', async () => {
    const { startIndexing } = await import('../../src/Application/App/electron/src/renderer/lib/stores/indexer.svelte');
    const { app } = await import('../../src/Application/App/electron/src/renderer/lib/stores/app.svelte');
    const startIndexer = vi.fn(async (_options: unknown) => ({ success: true }));
    (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike({ ...api, startIndexer });
    Object.assign(app, {
      config: { sermonFolder: '/S', databaseLocation: '/S/sermon_index.db', enableClaudeIntegration: true, hasApiKey: false },
      schema: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false },
    });
    expect(await startIndexing('reapply-layout', { libraryLayout: new Proxy(LAYOUT, {}), confirmed: true })).toBe(true);
    expect(startIndexer).toHaveBeenCalledWith(expect.objectContaining({
      reapplyLayout: true, libraryLayout: LAYOUT, enableClaudeIntegration: false,
    }));
    complete!({ code: 0, signal: null, migrateOnly: false });
    await flush();
    expect(indexer.running).toBe(false);
  });
});
