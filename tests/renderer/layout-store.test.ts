// Storing the library layout at first-run setup (docs/library-layout-plan.md
// 4.3): an open database takes it at once; otherwise the indexer creates the
// database and stores it, and storeLibraryLayout waits for that run.
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  indexer,
  initIndexer,
  storeLibraryLayout,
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
let output: ((chunk: string) => void) | null = null;

const api = {
  storeLibraryLayout: vi.fn(async (layout: LibraryLayout) => ({ success: true, data: { saved: true, layout } }) as unknown),
  onIndexerOutput: vi.fn((callback: (chunk: string) => void) => {
    output = callback;
    return () => {};
  }),
  onIndexerError: vi.fn(() => () => {}),
  onIndexerComplete: vi.fn((callback: (data: IndexerComplete) => void) => {
    complete = callback;
    return () => {};
  }),
  getIndexerStatus: vi.fn(async () => ({ running: false, migrateOnly: false, topicStep: null })),
  database: {
    isConnected: vi.fn(async () => true),
    schemaStatus: vi.fn(async () => ({ success: true, data: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false } })),
    lastIndexed: vi.fn(async () => ({ success: true, data: null })),
  },
};

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  api.storeLibraryLayout.mockClear();
  Object.assign(indexer, { running: false, upgrading: false, status: 'idle' });
  await initIndexer();
});

describe('storeLibraryLayout', () => {
  it('an open database takes the layout at once: no run', async () => {
    // A $state-like proxy must not reach the bridge (ipcLike clones arguments)
    await storeLibraryLayout(new Proxy(LAYOUT, {}));
    expect(api.storeLibraryLayout).toHaveBeenCalledWith(LAYOUT);
    expect(indexer.running).toBe(false);
    expect(indexer.status).toBe('idle');
  });

  it('with no database yet it waits for the indexer to create it', async () => {
    api.storeLibraryLayout.mockResolvedValueOnce({ success: true, data: { started: true } });
    let settled = false;
    const stored = storeLibraryLayout(LAYOUT).then(() => {
      settled = true;
    });
    await flush();
    expect(indexer.running).toBe(true);
    expect(settled).toBe(false);
    complete!({ code: 0, signal: null, migrateOnly: true });
    await stored;
    expect(indexer.running).toBe(false);
    expect(indexer.status).toBe('idle');
  });

  it('a run that fails rejects with the indexer\'s reason', async () => {
    api.storeLibraryLayout.mockResolvedValueOnce({ success: true, data: { started: true } });
    const stored = storeLibraryLayout(LAYOUT);
    await flush();
    output!('{"type": "log", "level": "error", "payload": "This library already has sermons, indexed under another layout"}\n');
    complete!({ code: 1, signal: null, migrateOnly: true });
    await expect(stored).rejects.toThrow(/already has sermons/);
    expect(indexer.running).toBe(false);
  });

  it('a refusal from main rejects and leaves the indexer idle', async () => {
    api.storeLibraryLayout.mockResolvedValueOnce({ success: false, error: 'Choose where the library database goes first' });
    await expect(storeLibraryLayout(LAYOUT)).rejects.toThrow(/Choose where/);
    expect(indexer.running).toBe(false);
    expect(indexer.status).toBe('idle');
  });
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
