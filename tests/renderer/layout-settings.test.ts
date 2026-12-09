// Settings › Library layout (docs/library-layout-plan.md Phase 6) against a
// fake main process: change the layout, review what it changes
// (layout:diff), apply it (the indexer's reapplyLayout); and the helpers
// behind the review and the detail pane's "where it came from" line.
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/svelte';
import LayoutSettings from '../../src/Application/App/electron/src/renderer/views/LayoutSettings.svelte';
import { app, invalidate } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { indexer } from '../../src/Application/App/electron/src/renderer/lib/stores/indexer.svelte';
import { describeProvenance, diffSummary, layoutKey } from '../../src/Application/App/electron/src/renderer/lib/layout';
import type { LayoutDiff, LayoutPreview, LayoutSuggestion, LibraryLayout } from '../../src/Application/App/electron/src/renderer/lib/types';

const MARKERS: LibraryLayout = { version: 1, mode: 'markers', levels: [], notSeries: [], seriesName: 'folder', filename: { date: null, title: false } };
const LYS: LibraryLayout = {
  version: 1, mode: 'levels', levels: ['location', 'year', 'series'], notSeries: [], seriesName: 'folder',
  filename: { date: 'YMD', title: true },
};

const SUGGESTION: LayoutSuggestion = {
  layout: LYS, confidence: { levels: ['high', 'high', 'low'], date: 'high' }, dateOrder: 'YMD', dateAmbiguous: null,
  dateExample: null, dateMatched: 10, documents: 10, examples: ['Grace Church/2019/Romans/2019-03-04 Romans 1.docx'],
};

function preview(layout: LibraryLayout): LayoutPreview {
  const field = { asked: true, matched: 10, unmatched: 0, unmatchedFiles: [] };
  return {
    layout, documents: 10, indexed: 10, notIndexed: 0, notIndexedFiles: [], rows: [],
    fields: { series: field, location: field, year: field, date: field, title: field, order: field },
    warnings: {}, series: [], seriesCount: 0,
  };
}

function diff(layout: LibraryLayout, extra: Partial<LayoutDiff> = {}): LayoutDiff {
  return {
    layout, sermons: 10, changed: 3,
    fields: { series: 2, order: 0, date: 1, location: 1, year: 0, title: 0 },
    seriesCreated: 1, seriesRenamed: 0, seriesRemoved: 0, notInLayout: 0,
    changes: [
      { id: 1, filepath: 'Grace Church/2019/Romans/2019-03-04 Romans 1.docx', fields: { series: { from: null, to: 'Romans', edited: false }, date: { from: null, to: '2019-03-04', edited: false } } },
      { id: 2, filepath: 'Grace Church/2019/Romans/2019-03-11 Romans 2.docx', fields: { series: { from: null, to: 'Romans', edited: false } } },
      { id: 3, filepath: 'Grace Church/2019/Easter.docx', fields: { location: { from: 'Annex', to: 'Grace Church', edited: true } } },
    ],
    series: { created: [{ folder: 'Grace Church/2019/Romans', name: 'Romans' }], renamed: [], removed: [] },
    notInLayoutFiles: [],
    ...extra,
  };
}

let sermons = 10;
const api = {
  getIndexerStatus: vi.fn(async () => ({ running: false, migrateOnly: false, topicStep: null })),
  startIndexer: vi.fn(async (_options: unknown) => ({ success: true })),
  getSubfolders: vi.fn(async () => []),
  updateLibraryMarkers: vi.fn(async () => ({ success: true })),
  v2: {
    getLayout: vi.fn(async () => ({ success: true, data: { layout: MARKERS, saved: true, error: null } })),
    suggestLayout: vi.fn(async () => ({ success: true, data: SUGGESTION })),
    previewLayout: vi.fn(async (_folder: string, layout: LibraryLayout) => ({ success: true, data: preview(layout) })),
    layoutDiff: vi.fn(async (layout: LibraryLayout) => ({ success: true, data: diff(layout, { sermons, changed: sermons ? 3 : 0 }) })),
    saveLayout: vi.fn(async (layout: LibraryLayout) => ({ success: true, data: layout })),
    overviewStats: vi.fn(async () => ({ success: true, data: { totals: { sermons } } })),
  },
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  sermons = 10;
  Object.assign(indexer, { running: false, status: 'idle', mode: 'normal', summary: null });
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  Object.assign(app, {
    ready: true, initError: null, databaseError: null, connected: true, info: { platform: 'darwin' },
    schema: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false },
    config: {
      sermonFolder: '/Users/me/Sermons', databaseLocation: '/Users/me/.sermon-index/sermon_index.db',
      hasApiKey: false, apiKeyHint: null, apiKeyStorage: 'keychain', apiKeyUnreadable: false,
      enableClaudeIntegration: false, setupComplete: true,
    },
  });
});

async function chooseLys() {
  render(LayoutSettings, { active: true });
  // The stored layout is the starting point
  expect((await screen.findByRole('radio', { name: /I mark series folders myself/ }) as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByRole('button', { name: 'Review changes' })).toBeNull();
  await fireEvent.click(screen.getByRole('radio', { name: /Location › Year › Series/ }));
  return screen.findByRole('button', { name: 'Review changes' });
}

describe('Settings › Library layout', () => {
  it('reviews a changed layout, then applies it with the indexer', async () => {
    await fireEvent.click(await chooseLys());
    await waitFor(() => expect(api.v2.layoutDiff).toHaveBeenCalledWith(expect.objectContaining({ mode: 'levels', levels: ['location', 'year', 'series'] })));
    expect(await screen.findByText('3 sermons of 10 change.')).toBeTruthy();
    expect(screen.getByText('Series: 2 sermons move, 1 new series')).toBeTruthy();
    expect(screen.getByText('Date: 1 gain a date')).toBeTruthy();
    expect(screen.getByText(/No Claude calls and no documents read\. Your edits are kept/)).toBeTruthy();
    // The list of changes, an edit that still shows marked
    await fireEvent.click(screen.getByRole('button', { name: /Show the sermons that change/ }));
    expect(screen.getByText(/Location: Annex → Grace Church/)).toBeTruthy();
    expect(screen.getByText('(your edit still shows)')).toBeTruthy();

    await fireEvent.click(screen.getByRole('button', { name: 'Apply to 10 sermons' }));
    await waitFor(() => expect(api.startIndexer).toHaveBeenCalledWith(expect.objectContaining({
      reapplyLayout: true, libraryLayout: expect.objectContaining({ levels: ['location', 'year', 'series'] }),
    })));
    expect(indexer.mode).toBe('reapply-layout');
  });

  it('one button reviews, then applies, so keyboard focus stays on it', async () => {
    const button = await chooseLys();
    button.focus();
    await fireEvent.click(button);
    await screen.findByText('3 sermons of 10 change.');
    expect(screen.getByRole('button', { name: 'Apply to 10 sermons' })).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole('status').textContent).toMatch(/3 sermons of 10 change/);
  });

  it('a review is of the database as it was: a change to it asks again', async () => {
    await fireEvent.click(await chooseLys());
    await screen.findByRole('button', { name: 'Apply to 10 sermons' });
    sermons = 0;
    invalidate();
    expect(await screen.findByRole('button', { name: 'Review changes' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    expect(await screen.findByRole('button', { name: 'Save layout' })).toBeTruthy();
  });

  it('a review is for the layout it was made from: another change asks again', async () => {
    await fireEvent.click(await chooseLys());
    await screen.findByRole('button', { name: 'Apply to 10 sermons' });
    await fireEvent.click(screen.getByRole('radio', { name: /^Year › Series/ }));
    expect(await screen.findByRole('button', { name: 'Review changes' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Apply to 10 sermons' })).toBeNull();
    // Discard goes back to the stored layout
    await fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Review changes' })).toBeNull());
    expect((screen.getByRole('radio', { name: /I mark series folders myself/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('a library with no sermons just saves the layout', async () => {
    sermons = 0;
    await fireEvent.click(await chooseLys());
    expect(await screen.findByText(/The library has no sermons yet/)).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Save layout' }));
    await waitFor(() => expect(api.v2.saveLayout).toHaveBeenCalledWith(expect.objectContaining({ levels: ['location', 'year', 'series'] })));
    expect(api.startIndexer).not.toHaveBeenCalled();
  });

  it('series folders ticked for markers mode are written before the review', async () => {
    api.v2.getLayout.mockResolvedValue({ success: true, data: { layout: LYS, saved: true, error: null } });
    api.getSubfolders.mockResolvedValue([
      { name: 'Romans', path: '/Users/me/Sermons/Romans', relativePath: 'Romans', depth: 0, isLibrary: false },
    ] as never);
    try {
      render(LayoutSettings, { active: true });
      await fireEvent.click(await screen.findByRole('radio', { name: /I mark series folders myself/ }));
      await fireEvent.click(await screen.findByRole('checkbox', { name: /Romans/ }));
      expect(await screen.findByText(/Apply the series folders you ticked first/)).toBeTruthy();
      expect((screen.getByRole('button', { name: 'Review changes' }) as HTMLButtonElement).disabled).toBe(true);
      const previews = api.v2.previewLayout.mock.calls.length;
      await fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(api.updateLibraryMarkers).toHaveBeenCalled());
      await waitFor(() => expect((screen.getByRole('button', { name: 'Review changes' }) as HTMLButtonElement).disabled).toBe(false));
      // The preview reads the folders again
      await waitFor(() => expect(api.v2.previewLayout.mock.calls.length).toBeGreaterThan(previews));
    } finally {
      api.v2.getLayout.mockResolvedValue({ success: true, data: { layout: MARKERS, saved: true, error: null } });
      api.getSubfolders.mockResolvedValue([] as never);
    }
  });

  it('says why the changes couldn’t be worked out', async () => {
    api.v2.layoutDiff.mockResolvedValueOnce({ success: false, error: 'the sermon folder is not available' } as never);
    await fireEvent.click(await chooseLys());
    expect(await screen.findByText(/The sermon folder is not available/)).toBeTruthy();
  });
});

describe('layout helpers for review and the detail pane', () => {
  it('the diff in short parts; totals only when the list was cut short', () => {
    expect(diffSummary(diff(LYS))).toEqual(['Series: 2 sermons move, 1 new series', 'Location: 1 change', 'Date: 1 gain a date']);
    const cut = diff(LYS, { changed: 600 });
    expect(diffSummary(cut)).toEqual(['Series: 2 sermons move, 1 new series', 'Location: 1 change', 'Date: 1 change']);
    const lose = diff(LYS, {
      changed: 1, fields: { series: 0, order: 0, date: 1, location: 0, year: 0, title: 0 }, seriesCreated: 0,
      changes: [{ id: 1, filepath: 'a.docx', fields: { date: { from: '2019-01-01', to: null, edited: false } } }],
    });
    expect(diffSummary(lose)).toEqual(['Date: 1 lose their date']);
  });

  it('where a value came from, leaving out what the user edited', () => {
    const source = { date: 'filename', location: 'folder', year: 'filename', title: 'document' } as const;
    const values = { preachedDate: '2019-03-04', year: 2019, preachedLocation: 'Grace Church' };
    expect(describeProvenance(source, values, [])).toBe('Date from the file name · location from the folder · title from the document');
    expect(describeProvenance(source, values, ['preached_date', 'title'])).toBe('Location from the folder');
    // A year with no date says where the year came from
    expect(describeProvenance({ ...source, date: null, year: 'folder' }, { ...values, preachedDate: null }, [])).toMatch(/^Year from the folder/);
    expect(describeProvenance(null, values, [])).toBeNull();
  });

  it('layouts compare by value, whatever their key order', () => {
    const reordered = { filename: { title: true, date: 'YMD' }, seriesName: 'folder', notSeries: [], levels: ['location', 'year', 'series'], mode: 'levels', version: 1 } as LibraryLayout;
    expect(layoutKey(reordered)).toBe(layoutKey(LYS));
    expect(layoutKey({ ...LYS, notSeries: ['A'] })).not.toBe(layoutKey(LYS));
    expect(layoutKey(null)).toBeNull();
  });
});
