// Phase 5 against a fake main process: the Overview dashboard (per-year
// bars, coverage, index status), Settings › Locations (suggested merges,
// rename or merge), the write-only API key field, the first-run setup and
// the shared load-error states.
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/svelte';
import Overview from '../../src/Application/App/electron/src/renderer/views/Overview.svelte';
import LocationSettings from '../../src/Application/App/electron/src/renderer/views/LocationSettings.svelte';
import Welcome from '../../src/Application/App/electron/src/renderer/views/Welcome.svelte';
import LibraryState from '../../src/Application/App/electron/src/renderer/views/LibraryState.svelte';
import YearBars from '../../src/Application/App/electron/src/renderer/lib/domain/YearBars.svelte';
import ApiKeyField from '../../src/Application/App/electron/src/renderer/lib/domain/ApiKeyField.svelte';
import ConfirmHost from '../../src/Application/App/electron/src/renderer/lib/components/ConfirmHost.svelte';
import { app } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { indexer } from '../../src/Application/App/electron/src/renderer/lib/stores/indexer.svelte';
import { startRouter, route } from '../../src/Application/App/electron/src/renderer/lib/router.svelte';
import type { BookStat, LocationVocabulary, OverviewStats } from '../../src/Application/App/electron/src/renderer/lib/types';

const tick = () => new Promise((r) => setTimeout(r, 0));

const books: BookStat[] = Array.from({ length: 66 }, (_, i) => ({
  id: i + 1,
  name: i === 44 ? 'Romans' : `Book ${i + 1}`,
  testament: i < 39 ? 'OT' : 'NT',
  chapterCount: 10,
  sermonCount: i === 44 ? 12 : 0,
  mainCount: i === 44 ? 5 : 0,
}));

const row = (id: number, date: string) => ({
  id, title: `Sermon ${id}`, filename: `s${id}.docx`, preachedDate: date, year: Number(date.slice(0, 4)),
  preachedLocation: 'OGBC', seriesId: null, seriesName: null, seriesOrder: null, archived: false, edited: false,
  editedFields: [], mainTexts: ['Romans 8:28'], topics: [], bookIds: [45],
});

function stats(overrides: Partial<OverviewStats> = {}): OverviewStats {
  return {
    recent: [row(1, '2026-11-29')],
    thisWeek: [],
    perYear: [{ year: 2021, count: 3 }, { year: 2023, count: 7 }],
    undated: 2,
    bookCoverage: books,
    totals: { sermons: 10, archived: 1, series: 2, locations: 3, booksPreached: 1, booksWithMainText: 1 },
    lastIndexed: '2026-12-01T10:00:00',
    ...overrides,
  } as OverviewStats;
}

function vocabulary(): LocationVocabulary {
  return {
    locations: [
      { id: null, name: 'OGBC', count: 220, archivedCount: 4, variants: [], aliases: [] },
      { id: null, name: 'Oak Grove Baptist Church', count: 11, archivedCount: 0, variants: [], aliases: [] },
      { id: 3, name: 'WBC', count: 12, archivedCount: 0, variants: [{ name: 'W.B.C.', count: 1 }], aliases: ['W.B.C.'] },
    ],
    suggestions: [{ into: 'OGBC', names: ['Oak Grove Baptist Church'], key: 'oak grove baptist church|ogbc' }],
  };
}

const MARKERS = { version: 1, mode: 'markers', levels: [], notSeries: [], seriesName: 'folder', filename: { date: null, title: false } };
const SUGGESTION = {
  layout: MARKERS, confidence: { levels: [], date: null }, dateOrder: null, dateAmbiguous: null, dateExample: null,
  dateMatched: 0, documents: 12, examples: ['Romans/Part 1.docx'],
};
const FIELD = { asked: false, matched: 0, unmatched: 0, unmatchedFiles: [] };
const PREVIEW = {
  layout: MARKERS, documents: 12, indexed: 9, notIndexed: 3, notIndexedFiles: ['Loose/a.docx'], rows: [],
  fields: { series: FIELD, location: FIELD, year: FIELD, date: FIELD, title: FIELD, order: FIELD },
  warnings: {}, series: [], seriesCount: 1,
};

let overview = stats();
const api = {
  getConfig: vi.fn(),
  updateConfig: vi.fn(async (changes: Record<string, unknown>) => {
    const next = { ...app.config, ...changes } as Record<string, unknown>;
    if ('apiKey' in changes) {
      next.hasApiKey = !!changes.apiKey;
      next.apiKeyHint = changes.apiKey ? String(changes.apiKey).slice(-4) : null;
      delete next.apiKey;
    }
    return { success: true, data: next };
  }),
  selectFolder: vi.fn(async () => '/Users/me/Sermons'),
  selectFile: vi.fn(async () => null),
  chooseNewDatabase: vi.fn(async () => null),
  getSubfolders: vi.fn(async () => []),
  updateLibraryMarkers: vi.fn(async () => ({ success: true })),
  startIndexer: vi.fn(async () => ({ success: true })),
  storeLibraryLayout: vi.fn(async (layout: unknown) => ({ success: true, data: { saved: true, layout } })),
  listClaudeModels: vi.fn(async () => ({ success: true, models: [] })),
  libraryChanges: vi.fn(async () => ({
    success: true,
    data: { documents: 12, newCount: 2, changedCount: 1, missingCount: 0, newFiles: ['a.docx', 'b.docx'], changedFiles: ['c.docx'], missingFiles: [], checkedAt: '' },
  })),
  inspectSermonFolder: vi.fn(async () => ({
    success: true,
    data: { exists: true, documents: 12, indexable: 9, folders: 3, seriesFolders: 1, databaseFile: '/Users/me/Sermons/sermon_index.db' },
  })),
  inspectDatabase: vi.fn(async (file: string) => ({
    success: true,
    data: file === '/Users/me/Sermons/sermon_index.db'
      ? { exists: true, valid: true, schemaVersion: 7, sermons: 250, needsUpgrade: false, newerThanApp: false }
      : { exists: false, valid: false },
  })),
  v2: {
    suggestLayout: vi.fn(async () => ({ success: true, data: SUGGESTION })),
    getLayout: vi.fn(async () => ({ success: true, data: { layout: MARKERS, saved: false, error: null } })),
    previewLayout: vi.fn(async () => ({ success: true, data: PREVIEW })),
    overviewStats: vi.fn(async () => ({ success: true, data: overview })),
    locationVocabulary: vi.fn(async () => ({ success: true, data: vocabulary() })),
    mergeLocations: vi.fn(async (_names: string[], into: string) => ({ success: true, data: { into } })),
    separateLocation: vi.fn(async () => ({ success: true, data: null })),
    dismissLocationSuggestion: vi.fn(async () => ({ success: true, data: null })),
  },
};

async function goTo(hash: string) {
  startRouter('/overview');
  history.replaceState(null, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await tick();
}

beforeEach(() => {
  cleanup();
  overview = stats();
  indexer.running = false;
  indexer.status = 'idle';
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  Object.assign(app, {
    ready: true,
    initError: null,
    databaseError: null,
    connected: true,
    schema: { version: 7, required: 7, needsUpgrade: false, newerThanApp: false },
    info: { platform: 'darwin' },
    lastIndexed: '2026-12-01T10:00:00',
    config: {
      sermonFolder: '/Users/me/Sermons', databaseLocation: '/Users/me/.sermon-index/sermon_index.db',
      hasApiKey: false, apiKeyHint: null, apiKeyStorage: 'keychain', apiKeyUnreadable: false,
      enableClaudeIntegration: false, setupComplete: true,
    },
  });
  vi.clearAllMocks();
});

describe('YearBars', () => {
  it('shows every year from first to last, each a link named with its count', () => {
    render(YearBars, { years: [{ year: 2021, count: 3 }, { year: 2023, count: 7 }], hrefFor: (y: number) => `#/sermons?year=${y}` });
    const links = screen.getAllByRole('link');
    expect(links.map((l) => l.getAttribute('aria-label'))).toEqual(['2021: 3 sermons', '2022: 0 sermons', '2023: 7 sermons']);
    expect(links[2].getAttribute('href')).toBe('#/sermons?year=2023');
  });

  it('shows only the years with sermons when a stray date would spread it over centuries', () => {
    render(YearBars, { years: [{ year: 224, count: 1 }, { year: 2021, count: 3 }, { year: 2023, count: 7 }], hrefFor: (y: number) => `#/sermons?year=${y}` });
    expect(screen.getAllByRole('link')).toHaveLength(3);
  });
});

describe('Overview', () => {
  it('shows the dashboard: totals, per-year bars, coverage and what changed in the folder', async () => {
    render(Overview, { active: true });
    await screen.findByText('Sermons per year');
    expect(screen.getByRole('link', { name: '2022: 0 sermons' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Romans: 12 sermons' }).getAttribute('href')).toBe('#/scriptures/45');
    expect(screen.getByText(/2 sermons without a date/)).toBeTruthy();
    await screen.findByText(/2 new documents, 1 changed document since the last run/);
    expect(screen.getByRole('button', { name: 'Index now' })).toBeTruthy();
  });

  it('says what a managed library holds that is not indexed, with nothing to index', async () => {
    api.libraryChanges.mockResolvedValueOnce({
      success: true,
      data: {
        documents: 12, newCount: 0, changedCount: 0, missingCount: 0, newFiles: [], changedFiles: [], missingFiles: [], checkedAt: '',
        needsChoiceCount: 1, needsChoiceFolders: ['2025/Two'], outsideCount: 2, outsideFiles: ['a.docx', 'b.docx'],
      },
    } as never);
    render(Overview, { active: true });
    await screen.findByText('Needs sorting out: 1 folder where it isn’t clear which document is the sermon, 2 documents outside the library’s folders.');
    expect(screen.queryByText(/Up to date/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Index now' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Which documents' }));
    expect(screen.getByText('2025/Two')).toBeTruthy();
    expect(screen.getByText(/Give the sermon the same name as its folder/)).toBeTruthy();
  });

  it('an empty library points to indexing', async () => {
    overview = stats({ totals: { sermons: 0, archived: 0, series: 0, locations: 0, booksPreached: 0, booksWithMainText: 0 }, perYear: [], recent: [] });
    render(Overview, { active: true });
    await screen.findByText('Your library is empty');
    expect(screen.getByRole('link', { name: 'Go to Indexing' })).toBeTruthy();
  });

  it('a failed load offers Try again', async () => {
    api.v2.overviewStats.mockResolvedValueOnce({ success: false, error: 'disk on fire' } as never);
    render(Overview, { active: true });
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/disk on fire/)).toBeTruthy();
    await fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await screen.findByText('Sermons per year');
  });
});

describe('Settings › Locations', () => {
  it('merges a suggested set and renames through the dialog', async () => {
    render(LocationSettings, { active: true });
    render(ConfirmHost);
    await screen.findByText('Suggested merges');
    await fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    expect(api.v2.mergeLocations).toHaveBeenCalledWith(['Oak Grove Baptist Church'], 'OGBC');

    await fireEvent.click(screen.getAllByRole('button', { name: 'Rename or merge…' })[2]);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('W.B.C.')).toBeTruthy();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Separate' }));
    expect(api.v2.separateLocation).toHaveBeenCalledWith('W.B.C.');
  });

  it('typing another location’s alias merges into that location, after asking', async () => {
    render(LocationSettings, { active: true });
    render(ConfirmHost);
    await screen.findByText('Suggested merges');
    await fireEvent.click(screen.getAllByRole('button', { name: 'Rename or merge…' })[1]);
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByRole('combobox');
    await fireEvent.input(name, { target: { value: 'w.b.c.' } });
    await fireEvent.blur(name);
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }));
    const ask = await screen.findByRole('alertdialog');
    expect(within(ask).getByText(/already another way of writing WBC/)).toBeTruthy();
    await fireEvent.click(within(ask).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(api.v2.mergeLocations).toHaveBeenCalledWith(['Oak Grove Baptist Church'], 'WBC'));
  });

  it('dismisses a suggestion', async () => {
    render(LocationSettings, { active: true });
    await fireEvent.click(await screen.findByRole('button', { name: 'Not the same place' }));
    expect(api.v2.dismissLocationSuggestion).toHaveBeenCalledWith(['OGBC', 'Oak Grove Baptist Church']);
  });
});

describe('ApiKeyField', () => {
  it('saves a typed key and then shows only its last four characters', async () => {
    render(ApiKeyField);
    const input = screen.getByLabelText('Anthropic API key') as HTMLInputElement;
    expect(input.type).toBe('password');
    await fireEvent.input(input, { target: { value: ' sk-ant-abcd1234 ' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(api.updateConfig).toHaveBeenCalledWith({ apiKey: 'sk-ant-abcd1234' });
    await screen.findByText('…1234');
    expect(screen.queryByDisplayValue(/sk-ant/)).toBeNull();
    expect(screen.getByText(/macOS Keychain/)).toBeTruthy();
  });
});

describe('First-run setup', () => {
  it('finds the database in the sermon folder, saves it, then goes through series to indexing', async () => {
    Object.assign(app.config!, { setupComplete: false, sermonFolder: '' });
    render(Welcome);
    await fireEvent.click(screen.getByRole('button', { name: 'Choose…' }));
    expect(api.updateConfig).toHaveBeenCalledWith({ sermonFolder: '/Users/me/Sermons' });
    await screen.findByText(/Found 12 Word documents in 4 folders/);
    const found = screen.getByRole('radio', { name: /Use the library database already in this folder/ }) as HTMLInputElement;
    expect(found.checked).toBe(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(api.updateConfig).toHaveBeenCalledWith({ databaseLocation: '/Users/me/Sermons/sermon_index.db' }));
    await screen.findByRole('heading', { name: 'How is your library organized?' });
    // The library already has sermons: its stored layout is kept (no save), its series folders can still be marked
    await screen.findByText(/already has 250 sermons, indexed as/);
    await fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await screen.findByRole('heading', { name: 'Index your sermons' });
    expect(api.storeLibraryLayout).not.toHaveBeenCalled();
    expect(screen.getByText(/9 documents will be indexed/)).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Start indexing' }));
    await waitFor(() => expect(api.startIndexer).toHaveBeenCalled());
    const options = api.startIndexer.mock.calls[0][0] as Record<string, unknown>;
    expect(options).not.toHaveProperty('anthropicApiKey');
    // The run finishes: on to the Overview, setup done
    Object.assign(indexer, { running: false, status: 'complete' });
    await fireEvent.click(await screen.findByRole('button', { name: 'Go to Overview' }));
    await waitFor(() => expect(api.updateConfig).toHaveBeenCalledWith({ setupComplete: true }));
  });

  it('won’t use a database in the folder made by a newer version', async () => {
    api.inspectDatabase.mockResolvedValueOnce({
      success: true,
      data: { exists: true, valid: true, schemaVersion: 9, sermons: 10, needsUpgrade: false, newerThanApp: true },
    } as never);
    Object.assign(app.config!, { setupComplete: false });
    render(Welcome);
    await screen.findByText('The library database in this folder can’t be used');
    expect(screen.queryByRole('radio', { name: /already in this folder/ })).toBeNull();
    expect(screen.queryByRole('radio', { name: /In the sermon folder/ })).toBeNull();
    expect((screen.getByRole('radio', { name: /On this computer only/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('writes ticked series folders on Next instead of dropping them', async () => {
    api.getSubfolders.mockResolvedValueOnce([
      { name: 'Romans', path: '/Users/me/Sermons/Romans', relativePath: 'Romans', depth: 0, isLibrary: false },
    ] as never);
    Object.assign(app.config!, { setupComplete: false });
    render(Welcome);
    await screen.findByText(/Found 12 Word documents/);
    await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('heading', { name: 'How is your library organized?' });
    await fireEvent.click(await screen.findByRole('checkbox', { name: /Romans/ }));
    await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(api.updateLibraryMarkers).toHaveBeenCalledWith({ toAdd: ['/Users/me/Sermons/Romans'], toRemove: [] }));
    await screen.findByRole('heading', { name: 'Index your sermons' });
  });

  it('Skip for now marks setup done and opens the Overview', async () => {
    Object.assign(app.config!, { setupComplete: false });
    await goTo('#/welcome');
    render(Welcome);
    await screen.findByText(/Found 12 Word documents/);
    await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByRole('heading', { name: 'How is your library organized?' });
    await screen.findByText(/already has 250 sermons/);
    await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Skip for now' }));
    await waitFor(() => expect(api.updateConfig).toHaveBeenCalledWith({ setupComplete: true }));
    await waitFor(() => expect(route.name).toBe('overview'));
  });
});

describe('LibraryState', () => {
  it('no database leads to setup; an unreadable one offers Try again', async () => {
    app.connected = false;
    const { unmount } = render(LibraryState, { children: (() => {}) as never });
    expect(screen.getByRole('link', { name: 'Set up your library' }).getAttribute('href')).toBe('#/welcome');
    unmount();
    app.connected = true;
    app.schema = null;
    app.databaseError = 'database is locked';
    render(LibraryState, { children: (() => {}) as never });
    expect(screen.getByText(/database is locked/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
