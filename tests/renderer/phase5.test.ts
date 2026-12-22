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
import LibraryBanner from '../../src/Application/App/electron/src/renderer/lib/shell/LibraryBanner.svelte';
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
    upcoming: [],
    planned: { sermons: 0, series: 0, locations: 0 },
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
  getSubfolders: vi.fn(async () => []),
  updateLibraryMarkers: vi.fn(async () => ({ success: true })),
  startIndexer: vi.fn(async () => ({ success: true })),
  listClaudeModels: vi.fn(async () => ({ success: true, models: [] })),
  libraryChanges: vi.fn(async () => ({
    success: true,
    data: { documents: 12, newCount: 2, changedCount: 1, missingCount: 0, newFiles: ['a.docx', 'b.docx'], changedFiles: ['c.docx'], missingFiles: [], checkedAt: '' },
  })),
  inspectLibraryFolder: vi.fn(async (folder: string): Promise<unknown> => ({ success: true, data: { kind: 'empty', folder } })),
  openLibrary: vi.fn(async (folder: string): Promise<unknown> => ({ success: true, data: { ...app.config, sermonFolder: folder } })),
  createLibrary: vi.fn(async (folder: string): Promise<unknown> => ({ success: true, data: { ...app.config, sermonFolder: folder } })),
  libraryStatus: vi.fn(async (): Promise<unknown> => ({ success: true, data: { kind: 'managed', folder: '/Users/me/Sermons', problem: null, inboxRecreated: false } })),
  database: {
    isConnected: vi.fn(async () => true),
    schemaStatus: vi.fn(async () => ({ success: true, data: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false } })),
    lastIndexed: vi.fn(async () => ({ success: true, data: null })),
  },
  v2: {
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
    library: null,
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

  it('lists what is planned, and links its counts to preached sermons only', async () => {
    overview = stats({
      upcoming: [{ ...row(8, '2027-01-03'), planned: true }], planned: { sermons: 9, series: 1, locations: 0 },
    } as Partial<OverviewStats>);
    render(Overview, { active: true });
    await screen.findByText('Upcoming');
    expect(screen.getByRole('link', { name: /Sermon 8.*Jan 3, 2027/ }).getAttribute('href')).toBe('#/sermons?id=8');
    expect(screen.getByRole('link', { name: 'All 9 planned' }).getAttribute('href')).toBe('#/sermons?when=planned');
    expect(screen.getByRole('link', { name: '2023: 7 sermons' }).getAttribute('href')).toBe('#/sermons?year=2023&when=preached');
    expect(screen.getByText('9 planned · 1 archived').closest('a')?.getAttribute('href')).toBe('#/sermons?when=preached');
  });

  it('has no Upcoming list, and plain links, with nothing planned', async () => {
    render(Overview, { active: true });
    await screen.findByText('Sermons per year');
    expect(screen.queryByText('Upcoming')).toBeNull();
    expect(screen.getByRole('link', { name: '2023: 7 sermons' }).getAttribute('href')).toBe('#/sermons?year=2023');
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
  const choose = async () => fireEvent.click(await screen.findByRole('button', { name: 'Choose folder…' }));

  beforeEach(async () => {
    Object.assign(app.config!, { setupComplete: false, sermonFolder: '' });
    await goTo('#/welcome');
    render(Welcome);
    render(ConfirmHost);
  });

  it('makes a library in an empty folder, once agreed, then asks about Claude', async () => {
    await choose();
    const ask = await screen.findByRole('alertdialog');
    expect(within(ask).getByText(/may not have finished syncing/)).toBeTruthy();
    expect(api.createLibrary).not.toHaveBeenCalled();
    await fireEvent.click(within(ask).getByRole('button', { name: 'Create library' }));
    await screen.findByRole('heading', { name: 'Your library is ready' });
    expect(api.createLibrary).toHaveBeenCalledWith('/Users/me/Sermons');
    expect(app.config!.sermonFolder).toBe('/Users/me/Sermons');

    // Claude needs a key; without Claude there is nothing more to choose
    await fireEvent.click(screen.getByRole('switch', { name: 'Analyze sermons with Claude' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Go to Overview' }) as HTMLButtonElement).disabled).toBe(true));
    await fireEvent.click(screen.getByRole('switch', { name: 'Analyze sermons with Claude' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Go to Overview' }) as HTMLButtonElement).disabled).toBe(false));
    await fireEvent.click(screen.getByRole('button', { name: 'Go to Overview' }));
    await waitFor(() => expect(api.updateConfig).toHaveBeenCalledWith({ setupComplete: true }));
    await waitFor(() => expect(route.name).toBe('overview'));
  });

  it('makes nothing when the user says no', async () => {
    await choose();
    await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    await tick();
    expect(api.createLibrary).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Where is your library?' })).toBeTruthy();
  });

  it('opens the library in the folder, with no question', async () => {
    api.inspectLibraryFolder.mockResolvedValueOnce({ success: true, data: { kind: 'library', folder: '/Users/me/Sermons', sermons: 250 } });
    await choose();
    await screen.findByRole('heading', { name: 'Your library is open' });
    expect(screen.getByText(/It has 250 sermons/)).toBeTruthy();
    expect(api.openLibrary).toHaveBeenCalledWith('/Users/me/Sermons');
    expect(api.createLibrary).not.toHaveBeenCalled();
  });

  it.each([
    ['old-library', /older structure/],
    ['other', /isn’t a Preach It library/],
    ['incomplete', /database isn’t here yet/],
    ['unusable', /can’t be opened/],
    ['inside', /inside another library/],
  ])('refuses a folder that is %s, and says why', async (kind, title) => {
    api.inspectLibraryFolder.mockResolvedValueOnce({ success: true, data: { kind, folder: '/x', parent: '/y', error: 'broken' } });
    await choose();
    await screen.findByText(title);
    expect(api.openLibrary).not.toHaveBeenCalled();
    expect(api.createLibrary).not.toHaveBeenCalled();
  });

  it('says why a library couldn’t be created, and can be tried again', async () => {
    api.createLibrary.mockResolvedValueOnce({ success: false, error: 'the disk is full' });
    await choose();
    await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Create library' }));
    await screen.findByText('The library couldn’t be created');
    expect(screen.getByText('the disk is full.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Choose folder…' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('LibraryState', () => {
  const show = () => render(LibraryState, { children: (() => {}) as never });
  const library = (overrides: object) => ({ kind: 'managed', folder: '/Users/me/Sermons', problem: null, inboxRecreated: false, ...overrides }) as never;

  it('no library leads to setup; an unreadable database offers Try again', async () => {
    app.connected = false;
    const { unmount } = show();
    expect(screen.getByRole('link', { name: 'Set up your library' }).getAttribute('href')).toBe('#/welcome');
    unmount();
    app.connected = true;
    app.schema = null;
    app.databaseError = 'database is locked';
    show();
    expect(screen.getByText(/database is locked/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('a missing folder or database is said to be missing, and not offered as a new setup', async () => {
    Object.assign(app, { connected: false, library: library({ problem: 'folder-missing' }) });
    show();
    expect(screen.getByText('Your library folder isn’t there')).toBeTruthy();
    expect(screen.queryByText('No library yet')).toBeNull();
    app.library = library({ problem: 'database-missing' });
    await screen.findByText('Your library’s database isn’t there');
    // It has arrived
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('Your library’s database isn’t there')).toBeNull());
    expect(app.connected).toBe(true);
  });

  it('a database that is there but can’t be opened isn’t taken for no library', () => {
    Object.assign(app, { connected: false, library: library({}) });
    show();
    expect(screen.getByText('Couldn’t read the library database')).toBeTruthy();
  });
});

describe('LibraryBanner', () => {
  const old = (problem: string | null) => ({ kind: 'old', folder: '/old', problem, inboxRecreated: false }) as never;

  it('says once what an older library lacks', async () => {
    localStorage.removeItem('preachit.oldLibraryNoticeDismissed');
    app.library = old(null);
    const { unmount } = render(LibraryBanner);
    expect(screen.getByText(/needs a library in the new structure/)).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/older structure/)).toBeNull();
    unmount();
    render(LibraryBanner);
    expect(screen.queryByText(/older structure/)).toBeNull();
    // A missing folder is said even so
    app.library = old('folder-missing');
    await screen.findByText('Your sermon folder isn’t there');
  });

  it('says nothing for a managed library', () => {
    app.library = { kind: 'managed', folder: '/new', problem: null, inboxRecreated: false } as never;
    render(LibraryBanner);
    expect(screen.queryByText(/older structure/)).toBeNull();
  });
});
