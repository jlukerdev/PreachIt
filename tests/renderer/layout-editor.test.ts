// The layout editor and its preview (LayoutEditor, LayoutPreview) where they are
// used, the first step of reorganizing a folder that was never indexed, against
// a fake main process: pre-filled from layout:suggest.
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/svelte';
import Organize from '../../src/Application/App/electron/src/renderer/views/Organize.svelte';
import { app } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { migration } from '../../src/Application/App/electron/src/renderer/lib/stores/migration.svelte';
import { indexer } from '../../src/Application/App/electron/src/renderer/lib/stores/indexer.svelte';
import { applyPreset, describeSources, presetOf, previewSummary, setRole } from '../../src/Application/App/electron/src/renderer/lib/layout';
import type { LayoutPreview, LayoutSuggestion, LibraryLayout } from '../../src/Application/App/electron/src/renderer/lib/types';

const LYS: LibraryLayout = {
  version: 1, mode: 'levels', levels: ['location', 'year', 'series'], notSeries: [], seriesName: 'folder',
  filename: { date: 'YMD', title: true },
};
const EXAMPLE = 'Grace Church/2019/Romans/2019-03-04 Romans 1.docx';

function suggestion(extra: Partial<LayoutSuggestion> = {}): LayoutSuggestion {
  return {
    layout: LYS, confidence: { levels: ['high', 'high', 'low'], date: 'high' }, dateOrder: 'YMD', dateAmbiguous: null,
    dateExample: null, dateMatched: 10, documents: 12, examples: [EXAMPLE, 'Hope Chapel/2020/Advent/2020-12-06 Peace.docx'],
    ...extra,
  };
}

const FIELD = { asked: true, matched: 10, unmatched: 2, unmatchedFiles: ['Grace Church/2019/Easter.docx', 'Welcome.docx'] };
function preview(layout: LibraryLayout): LayoutPreview {
  return {
    layout, documents: 12, indexed: 12, notIndexed: 0, notIndexedFiles: [],
    rows: [{ relative: EXAMPLE, series: 'Romans', seriesFolder: 'Grace Church/2019/Romans', location: 'Grace Church', year: 2019, date: '2019-03-04', title: 'Romans 1', order: null, warnings: [] }],
    fields: { series: FIELD, location: FIELD, year: FIELD, date: FIELD, title: FIELD, order: { ...FIELD, asked: true } },
    warnings: {},
    series: [
      { folder: 'Grace Church/2019/Misc', name: 'Misc', documents: 2, excluded: layout.notSeries.includes('Grace Church/2019/Misc') },
      { folder: 'Grace Church/2019/Romans', name: 'Romans', documents: 3, excluded: false },
    ],
    seriesCount: 2,
  };
}

let suggested = suggestion();
const api = {
  v2: {
    suggestLayout: vi.fn(async () => ({ success: true, data: suggested })),
    previewLayout: vi.fn(async (_folder: string, layout: LibraryLayout) => ({ success: true, data: preview(layout) })),
  },
};

const lastPreviewed = () => api.v2.previewLayout.mock.calls.at(-1)?.[1] as LibraryLayout | undefined;

async function openEditor() {
  render(Organize);
  await screen.findByRole('radio', { name: /Location › Year › Series/ });
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  suggested = suggestion();
  migration.status = {
    step: 'layout', folder: '/Users/me/Sermons', indexed: false, layout: null, counts: null, prepared: null, target: null,
    report: null, changed: null, finished: false, running: null, stopping: false, progress: null, failure: null,
  };
  Object.assign(indexer, { running: false, status: 'idle' });
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  Object.assign(app, {
    ready: true, initError: null, databaseError: null, connected: true, schema: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false }, info: { platform: 'darwin' },
    config: {
      sermonFolder: '/Users/me/Sermons', databaseLocation: '/Users/me/.sermon-index/sermon_index.db',
      hasApiKey: false, apiKeyHint: null, apiKeyStorage: 'keychain', apiKeyUnreadable: false,
      enableClaudeIntegration: false, setupComplete: false,
    },
  });
});

describe('the layout editor', () => {
  it('is pre-filled from the suggestion, shows a real example path, and marks an uncertain choice', async () => {
    await openEditor();
    expect((await screen.findByRole('radio', { name: /Location › Year › Series/ }) as HTMLInputElement).checked).toBe(true);
    const roles = screen.getAllByRole('combobox', { name: /Role of the folder/ }) as HTMLSelectElement[];
    expect(roles.map((s) => s.value)).toEqual(['location', 'year', 'series']);
    expect(screen.getByText('2019-03-04 Romans 1.docx')).toBeTruthy();
    // The series level was a guess
    expect(screen.getAllByText('Check')).toHaveLength(1);
    await waitFor(() => expect(lastPreviewed()?.levels).toEqual(['location', 'year', 'series']));
    expect(await screen.findByText(/12 documents of 12 will be indexed, in 2 series/)).toBeTruthy();
    // Another example
    await fireEvent.click(screen.getByRole('button', { name: 'Show another example' }));
    expect(screen.getByText('2020-12-06 Peace.docx')).toBeTruthy();
  });

  it('a preset sets the levels, and the preview follows', async () => {
    await openEditor();
    await fireEvent.click(await screen.findByRole('radio', { name: /^Year › Series/ }));
    await waitFor(() => expect(lastPreviewed()?.levels).toEqual(['year', 'series']));
  });

  it('changing a folder’s role re-runs the preview, and the preset becomes Custom', async () => {
    await openEditor();
    await waitFor(() => expect(api.v2.previewLayout).toHaveBeenCalled());
    const calls = api.v2.previewLayout.mock.calls.length;
    const [location] = screen.getAllByRole('combobox', { name: /Role of the folder/ }) as HTMLSelectElement[];
    location.selectedIndex = 3; // Group (not used)
    await fireEvent.change(location);
    await waitFor(() => expect(api.v2.previewLayout.mock.calls.length).toBeGreaterThan(calls));
    expect(lastPreviewed()?.levels).toEqual(['group', 'year', 'series']);
    expect((screen.getByRole('radio', { name: /Custom/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('asks about the date order only when the names read both ways; Continue waits for the answer', async () => {
    await openEditor();
    expect(screen.queryByText('How are dates written in your file names?')).toBeNull();
    cleanup();

    suggested = suggestion({
      layout: { ...LYS, filename: { date: 'MDY', title: true } }, dateOrder: 'MDY', dateAmbiguous: ['MDY', 'DMY'],
      confidence: { levels: ['high', 'high', 'high'], date: 'low' },
      dateExample: { name: '03-04-2019 Romans 1', MDY: { month: 3, day: 4, year: 2019 }, DMY: { month: 4, day: 3, year: 2019 } },
    });
    await openEditor();
    await screen.findByText('How are dates written in your file names?');
    expect(screen.getByText(/Is “03-04-2019 Romans 1” from/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.v2.previewLayout).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('radio', { name: /Day first \(3 April 2019\)/ }));
    await waitFor(() => expect(lastPreviewed()?.filename.date).toBe('DMY'));
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('choosing the date order in the menu answers the question', async () => {
    suggested = suggestion({
      layout: { ...LYS, filename: { date: 'MDY', title: true } }, dateOrder: 'MDY', dateAmbiguous: ['MDY', 'DMY'],
      confidence: { levels: ['high', 'high', 'high'], date: 'low' },
      dateExample: { name: '03-04-2019 Romans 1', MDY: { month: 3, day: 4, year: 2019 }, DMY: { month: 4, day: 3, year: 2019 } },
    });
    await openEditor();
    await screen.findByText('How are dates written in your file names?');
    const menu = screen.getByRole('combobox', { name: 'Date in the file names' }) as HTMLSelectElement;
    menu.selectedIndex = [...menu.options].findIndex((o) => o.value === 'DMY');
    await fireEvent.change(menu);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByRole('radio', { name: /Day first/ }).getAttribute('aria-checked')).toBe('true');
    // No date in the name: no question
    menu.selectedIndex = 0;
    await fireEvent.change(menu);
    await waitFor(() => expect(screen.queryByText('How are dates written in your file names?')).toBeNull());
  });

  it('two folders unticked quickly are both notSeries (the preview lags behind)', async () => {
    await openEditor();
    await fireEvent.click(await screen.findByRole('button', { name: /Folders at the series level that aren’t series/ }));
    await fireEvent.click(await screen.findByRole('checkbox', { name: /Grace Church\/2019\/Misc/ }));
    await fireEvent.click(screen.getByRole('checkbox', { name: /Grace Church\/2019\/Romans/ }));
    await waitFor(() => expect(lastPreviewed()?.notSeries).toEqual(['Grace Church/2019/Misc', 'Grace Church/2019/Romans']));
  });

  it('series folders are offered as marked only when some are, and can’t be marked here', async () => {
    await openEditor();
    expect(screen.queryByRole('radio', { name: /Series folders are marked already/ })).toBeNull();
    cleanup();
    suggested = suggestion({ layout: { ...LYS, mode: 'markers' } });
    await openEditor();
    expect((screen.getByRole('radio', { name: /Series folders are marked already/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole('checkbox')).toBeNull();
    // Still offered after another is tried
    await fireEvent.click(screen.getByRole('radio', { name: /^Year › Series/ }));
    expect(screen.getByRole('radio', { name: /Series folders are marked already/ })).toBeTruthy();
  });

  it('unticking a series-level folder makes it notSeries', async () => {
    await openEditor();
    await fireEvent.click(await screen.findByRole('button', { name: /Folders at the series level that aren’t series/ }));
    await fireEvent.click(await screen.findByRole('checkbox', { name: /Grace Church\/2019\/Misc/ }));
    await waitFor(() => expect(lastPreviewed()?.notSeries).toEqual(['Grace Church/2019/Misc']));
  });

});

describe('layout helpers', () => {
  it('presets and roles', () => {
    expect(presetOf(LYS)).toBe('lys');
    expect(presetOf({ ...LYS, levels: ['year', 'series', 'group'] })).toBe('ys');
    expect(presetOf({ ...LYS, mode: 'markers' })).toBe('markers');
    expect(applyPreset({ ...LYS, seriesName: 'folderWithLocation' }, 'ys')).toMatchObject({ levels: ['year', 'series'], seriesName: 'folder' });
    // A role one level can have moves; trailing groups are dropped
    expect(setRole(LYS, 2, 'year').levels).toEqual(['location', 'group', 'year']);
    expect(setRole(LYS, 2, 'group').levels).toEqual(['location', 'year']);
    expect(setRole(LYS, 3, 'series').levels).toEqual(['location', 'year', 'group', 'series']);
    expect(presetOf(setRole(LYS, 0, 'group'))).toBe('custom');
  });

  it('what comes from where, Claude on and off', () => {
    expect(describeSources(LYS, true)).toEqual([
      'Series, places and years from your folders; dates and titles from the file names.',
      'Claude reads each document for a summary, topics, scripture and application points; where your folders or file names give a value, theirs is used.',
    ]);
    const managed: LibraryLayout = { ...LYS, mode: 'managed', levels: [], filename: { date: null, title: false } };
    expect(describeSources(managed, true)[0]).toBe('Series and years from your folders.');
    const markers: LibraryLayout = { ...LYS, mode: 'markers', levels: [], filename: { date: null, title: false } };
    expect(describeSources(markers, false)[1]).toBe(
      'With Claude off, the full text is indexed for search, and sermons have no date and place unless the folders or names give one; titles show the file name. Summaries and topics come once Claude is on.',
    );
  });

  it('the preview in a line or two', () => {
    const p = preview(LYS);
    expect(previewSummary(p)).toEqual([
      '12 documents of 12 will be indexed, in 2 series.',
      '10 of 12 get a date from their name; 2 will use the document (or stay undated with Claude off).',
      '2 documents are not in a location folder.',
    ]);
  });
});
