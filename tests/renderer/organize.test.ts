// Reorganizing an older library against a fake main process: what the review
// works out of a plan, each step of the page, and the ways into it.
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/svelte';
import Organize from '../../src/Application/App/electron/src/renderer/views/Organize.svelte';
import Welcome from '../../src/Application/App/electron/src/renderer/views/Welcome.svelte';
import LibraryBanner from '../../src/Application/App/electron/src/renderer/lib/shell/LibraryBanner.svelte';
import ConfirmHost from '../../src/Application/App/electron/src/renderer/lib/components/ConfirmHost.svelte';
import { app } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { indexer } from '../../src/Application/App/electron/src/renderer/lib/stores/indexer.svelte';
import { migration, initMigration } from '../../src/Application/App/electron/src/renderer/lib/stores/migration.svelte';
import { startRouter, route } from '../../src/Application/App/electron/src/renderer/lib/router.svelte';
import { fileGroups, keepOnly, planTree, typedYear, undated } from '../../src/Application/App/electron/src/renderer/lib/migration';
import type { MigrationPlan, MigrationStatus } from '../../src/Application/App/electron/src/renderer/lib/types';

const tick = () => new Promise((r) => setTimeout(r, 0));

function status(overrides: Partial<MigrationStatus> = {}): MigrationStatus {
  return {
    step: 'review', folder: '/old', indexed: true, layout: null, counts: { sermons: 5, toRead: 0, toAnalyze: 0 }, changed: null, finished: false,
    prepared: { read: 0, errors: 0, claude: false }, target: null, report: null, running: null, stopping: false,
    progress: null, failure: null, ...overrides,
  };
}

const sermon = (id: number, path: string, to: string, more = {}) => ({
  id, path, to, reason: 'year' as const, title: path.replace('.docx', ''), date: '2024-05-05', year: 2024, archived: false, series: null, renamed: false, ...more,
});
const other = (path: string, more = {}) => ({ path, size: 10, document: false, to: null, state: 'left' as const, with: null, suggestion: null, sameAs: null, ...more });

function plan(overrides: Partial<MigrationPlan> = {}): MigrationPlan {
  return {
    sermons: [
      sermon(1, 'Hope.docx', '2024/Hope/Hope.docx'),
      sermon(2, 'Lost.docx', 'Inbox/Lost.docx', { date: null, year: null, reason: 'noYear' }),
      sermon(3, 'Gone.docx', 'Inbox/Gone.docx', { date: null, year: null, reason: 'noYear' }),
      sermon(4, 'S/a.docx', '2024/Series/S/a.docx', { series: 'S', reason: 'series' }),
      sermon(5, 'T/b.docx', '2024/b.docx'),
    ],
    series: [
      { folder: 'S', name: 'S', year: 2024, sermons: 2, single: false, standalone: false, to: '2024/Series/S', renamed: false },
      { folder: 'T', name: 'T', year: 2024, sermons: 1, single: true, standalone: true, to: null, renamed: false },
    ],
    files: [
      other('Hope.pdf', { to: '2024/Hope/Hope.pdf', state: 'sermon', with: 'Hope.docx', reason: 'sameName' }),
      other('Prints/Lost.pdf', { suggestion: { to: 'sermon', sermon: 'Lost.docx' } }),
      other('Story.docx', { document: true }),
      other('notes.txt'),
    ],
    duplicates: [[
      { id: 1, path: 'Hope.docx', title: 'Hope', series: null, archived: false, left: false },
      { id: 5, path: 'T/b.docx', title: 'b', series: null, archived: false, left: false },
    ]],
    missing: [], leftSermons: [],
    totals: { sermons: 5, series: 1, inbox: 2, extras: 1, left: 3, files: 6, bytes: 2048, online: 0 },
    signature: 'sig', decisions: { sermons: {}, series: {}, files: {} }, unreadable: [], arriving: [],
    ...overrides,
  };
}

const ok = (data: unknown) => ({ success: true, data });
let pushed: ((s: MigrationStatus | null) => void) | null = null;
const steps = {
  status: vi.fn(async (): Promise<unknown> => ok(null)),
  begin: vi.fn(async (_folder?: string): Promise<unknown> => ok(status({ step: 'prepare' }))),
  setLayout: vi.fn(async () => ok(status())),
  prepare: vi.fn(async (_claude: boolean) => ok(status())),
  plan: vi.fn(async (): Promise<unknown> => ok(plan())),
  decide: vi.fn(async (_changes: unknown): Promise<unknown> => ok(plan())),
  setTarget: vi.fn(async (_folder: string): Promise<unknown> => ok({ plan: plan(), space: 4096 })),
  copy: vi.fn(async (_signature?: string) => ok(status())),
  stop: vi.fn(async () => ok(status())),
  back: vi.fn(async () => ok(status())),
  refresh: vi.fn(async (_keep: boolean) => ok(status())),
  discard: vi.fn(async () => ok({ left: [] as string[] })),
  show: vi.fn(async () => ok(null)),
};
const api = {
  migration: steps,
  onMigrationChanged: (callback: typeof pushed) => { pushed = callback; return () => {}; },
  getConfig: vi.fn(async () => app.config),
  updateConfig: vi.fn(async (changes: object) => ok({ ...app.config, ...changes })),
  selectFolder: vi.fn(async () => '/new'),
  inspectLibraryFolder: vi.fn(async (folder: string): Promise<unknown> => ok({ kind: 'other', folder })),
  libraryStatus: vi.fn(async () => ok({ kind: 'managed', folder: '/new', problem: null, inboxRecreated: false })),
  database: {
    isConnected: vi.fn(async () => true),
    schemaStatus: vi.fn(async () => ok({ version: 9, required: 9, needsUpgrade: false, newerThanApp: false })),
    lastIndexed: vi.fn(async () => ok(null)),
  },
  v2: {},
};

async function goTo(hash: string) {
  startRouter('/overview');
  history.replaceState(null, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await tick();
}
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  app.config = { sermonFolder: '/old', databaseLocation: '/old/db', setupComplete: true, enableClaudeIntegration: false, hasApiKey: false } as never;
  app.connected = true;
  app.library = { kind: 'old', folder: '/old', problem: null, inboxRecreated: false } as never;
  indexer.running = false;
  migration.status = null;
  migration.starting = false;
  await goTo('#/organize');
});

describe('What the review works out', () => {
  it('shows the new folders, the Inbox first, with a sermon’s own folder in its name', () => {
    expect(planTree(plan()).map((f) => [f.folder, f.files.map((x) => x.name)])).toEqual([
      ['Inbox', ['Gone.docx', 'Lost.docx']],
      ['2024', ['b.docx', 'Hope/Hope.docx', 'Hope/Hope.pdf']],
      ['2024/Series/S', ['a.docx']],
    ]);
  });

  it('keeps listing a sermon the user gave a year, but not a dated one', () => {
    const given = plan({ decisions: { sermons: { 'Lost.docx': { year: 2019 }, 'Hope.docx': { year: 2019 } }, series: {}, files: {} } });
    given.sermons[1] = { ...given.sermons[1], reason: 'year', year: 2019, to: '2019/Lost.docx' };
    expect(undated(given).map((s) => [s.path, s.given])).toEqual([['Lost.docx', 2019], ['Gone.docx', null]]);
  });

  it('groups files, and leaves all duplicates but the one kept', () => {
    const groups = fileGroups(plan());
    expect([groups.suggested, groups.documents, groups.taken, groups.left].map((g) => g.map((f) => f.path))).toEqual([['Prints/Lost.pdf'], ['Story.docx'], ['Hope.pdf'], ['notes.txt']]);
    expect(keepOnly(plan().duplicates[0], 'Hope.docx')).toEqual({ sermons: { 'Hope.docx': { leave: false }, 'T/b.docx': { leave: true } } });
    expect(keepOnly(plan().duplicates[0], null)).toEqual({ sermons: { 'Hope.docx': { leave: false }, 'T/b.docx': { leave: false } } });
  });

  it('takes only a whole year', () => {
    expect(['2019', ' 2019 ', '19', '20190', '1700', '', 'abcd'].map(typedYear)).toEqual([2019, 2019, null, null, null, null, null]);
  });
});

describe('The review', () => {
  beforeEach(async () => {
    migration.status = status();
    render(Organize);
    await screen.findByText(/5 sermons, 1 series, 1 other file/);
  });

  it('gives several sermons a year at once', async () => {
    await fireEvent.click(button('Select all'));
    expect(button('Set year').disabled).toBe(true);
    await fireEvent.input(screen.getByLabelText('Year for the selected sermons'), { target: { value: '2019' } });
    await fireEvent.click(button('Set year'));
    expect(steps.decide).toHaveBeenCalledWith({ sermons: { 'Lost.docx': { year: 2019 }, 'Gone.docx': { year: 2019 } } });
  });

  it('renames a series, changes its year, and keeps one of a single sermon', async () => {
    await fireEvent.change(screen.getByLabelText('Name of the series in S'), { target: { value: ' Psalms ' } });
    expect(steps.decide).toHaveBeenLastCalledWith({ series: { S: { name: 'Psalms' } } });
    const year = screen.getByLabelText(/Year S started/);
    await fireEvent.change(year, { target: { value: '20' } });
    expect(steps.decide).toHaveBeenCalledTimes(1);
    await screen.findByText('Four digits');
    await fireEvent.change(year, { target: { value: '2023' } });
    expect(steps.decide).toHaveBeenLastCalledWith({ series: { S: { year: 2023 } } });
    await fireEvent.click(screen.getAllByRole('checkbox', { name: 'Keep as a series' })[0]);
    expect(steps.decide).toHaveBeenLastCalledWith({ series: { T: { standalone: false } } });
  });

  it('keeps one of two identical sermons', async () => {
    await fireEvent.click(screen.getByRole('radio', { name: /Keep only T\/b\.docx/ }));
    expect(steps.decide).toHaveBeenCalledWith({ sermons: { 'Hope.docx': { leave: true }, 'T/b.docx': { leave: false } } });
  });

  it('accepts suggestions, and puts a document in the Inbox', async () => {
    await fireEvent.click(button('Accept all 1'));
    expect(steps.decide).toHaveBeenLastCalledWith({ files: { 'Prints/Lost.pdf': { to: 'sermon', sermon: 'Lost.docx' } } });
    await fireEvent.click(button('Put Story.docx in the Inbox'));
    expect(steps.decide).toHaveBeenLastCalledWith({ files: { 'Story.docx': { to: 'inbox' } } });
  });

  it('puts any other file in the Inbox, or all that would stay behind', async () => {
    await fireEvent.click(button(/^Staying in the old library/));
    await fireEvent.click(button('Put notes.txt in the Inbox'));
    expect(steps.decide).toHaveBeenLastCalledWith({ files: { 'notes.txt': { to: 'inbox' } } });
    cleanup();
    steps.plan.mockResolvedValueOnce(ok(plan({ files: [other('notes.txt'), other('scan.pdf')] })));
    render(Organize);
    await fireEvent.click(await screen.findByRole('button', { name: /^Staying in the old library/ }));
    await fireEvent.click(button('Put all 2 in the Inbox'));
    expect(steps.decide).toHaveBeenLastCalledWith({ files: { 'notes.txt': { to: 'inbox' }, 'scan.pdf': { to: 'inbox' } } });
  });

  it('copies the plan shown, once there is a folder for it', async () => {
    expect(button('Copy 6 files').disabled).toBe(true);
    await fireEvent.click(button('Choose folder…'));
    expect(steps.setTarget).toHaveBeenCalledWith('/new');
    migration.status = status({ target: '/new' });
    await screen.findByText(/2 KB will be copied; 4 KB is free there/);
    await waitFor(() => expect(button('Copy 6 files').disabled).toBe(false));
    await fireEvent.click(button('Copy 6 files'));
    expect(steps.copy).toHaveBeenCalledWith('sig');
  });

  it('says why a decision wasn’t taken, and keeps the plan', async () => {
    steps.decide.mockResolvedValueOnce({ success: false, error: 'no' });
    await fireEvent.click(button('Accept all 1'));
    await tick();
    expect(screen.getByText(/5 sermons, 1 series/)).toBeTruthy();
  });

  it('reads the plan again when a copy was refused', async () => {
    expect(steps.plan).toHaveBeenCalledTimes(1);
    migration.status = status({ failure: 'The library changed since you looked at the plan' });
    await screen.findByText(/changed since you looked/);
    await waitFor(() => expect(steps.plan).toHaveBeenCalledTimes(2));
  });
});

describe('The other steps', () => {
  it('says how many documents there are before Claude is used, and asks for a key', async () => {
    migration.status = status({ step: 'prepare', indexed: false, counts: { sermons: 0, toRead: 12, toAnalyze: 12 } });
    render(Organize);
    await screen.findByText(/12 documents are new or changed/);
    expect(screen.getByText(/12 API calls, billed/)).toBeTruthy();
    await fireEvent.click(screen.getByRole('switch', { name: 'Analyze them with Claude' }));
    await waitFor(() => expect(button('Analyze 12 documents').disabled).toBe(true));
    await fireEvent.click(screen.getByRole('switch', { name: 'Analyze them with Claude' }));
    await fireEvent.click(button('Read 12 documents'));
    expect(steps.prepare).toHaveBeenCalledWith(false);
  });

  it('keeps Claude on when a key is saved here', async () => {
    api.updateConfig.mockImplementationOnce(async () => ok({ ...app.config, hasApiKey: true, apiKeyHint: '1234' }));
    migration.status = status({ step: 'prepare', counts: { sermons: 4, toRead: 0, toAnalyze: 4 } });
    render(Organize);
    await screen.findByText(/4 sermons haven’t been analyzed/);
    expect(button('Continue').disabled).toBe(false);
    await fireEvent.click(screen.getByRole('switch', { name: 'Analyze them with Claude' }));
    await fireEvent.input(await screen.findByPlaceholderText(/sk-ant/), { target: { value: 'sk-ant-abcd1234' } });
    await fireEvent.click(button('Save'));
    await waitFor(() => expect(button('Analyze 4 documents').disabled).toBe(false));
    await fireEvent.click(button('Analyze 4 documents'));
    await waitFor(() => expect(steps.prepare).toHaveBeenCalledWith(true));
  });

  it('asks what to do when the old library changed after Claude read it', async () => {
    migration.status = status({ target: '/new', changed: 3, failure: 'Your library was changed since it was read' });
    render(Organize);
    await screen.findByText(/3 documents that Claude analyzed here/);
    await waitFor(() => expect(button('Copy 6 files').disabled).toBe(true));
    await fireEvent.click(button('Go on without them'));
    expect(steps.refresh).toHaveBeenLastCalledWith(true);
    await fireEvent.click(screen.getAllByRole('button', { name: 'Read again' })[0]);
    await waitFor(() => expect(steps.refresh).toHaveBeenLastCalledWith(false));
  });

  it('only opens a new library that is finished', async () => {
    migration.status = status({ step: 'copy', target: '/new', finished: true, failure: 'locked' });
    render(Organize);
    await screen.findByRole('button', { name: 'Open the new library' });
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });

  it('never asks for Claude when there is nothing to read', async () => {
    Object.assign(app.config!, { enableClaudeIntegration: true, hasApiKey: true });
    migration.status = status({ step: 'prepare' });
    render(Organize);
    await screen.findByText(/All 5 sermons in your library are up to date/);
    expect(screen.queryByRole('switch')).toBeNull();
    await fireEvent.click(button('Continue'));
    expect(steps.prepare).toHaveBeenCalledWith(false);
  });

  it('shows how far the copy is, and can stop it and go on', async () => {
    migration.status = status({ step: 'copy', target: '/new', running: 'copy', progress: { phase: 'copy', done: 3, total: 6, file: 'Hope.docx' } });
    render(Organize);
    await screen.findByText('3 of 6: Hope.docx');
    await fireEvent.click(button('Stop'));
    expect(steps.stop).toHaveBeenCalled();
    migration.status = status({ step: 'copy', target: '/new', failure: 'Stopped' });
    await fireEvent.click(await screen.findByRole('button', { name: 'Go on copying' }));
    expect(steps.copy).toHaveBeenCalledWith(undefined);
  });

  it('waits for the indexer', async () => {
    indexer.running = true;
    migration.status = status({ step: 'prepare' });
    render(Organize);
    expect(((await screen.findByRole('button', { name: 'Continue' })) as HTMLButtonElement).disabled).toBe(true);
  });

  it('gives up only when the user agrees', async () => {
    migration.status = status({ step: 'prepare' });
    render(Organize);
    render(ConfirmHost);
    await fireEvent.click(button('Cancel…'));
    await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    await tick();
    expect(steps.discard).not.toHaveBeenCalled();
    await fireEvent.click(button('Cancel…'));
    await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Stop reorganizing' }));
    await waitFor(() => expect(route.name).toBe('overview'));
    expect(steps.discard).toHaveBeenCalled();
  });

  it('ends by saying where both libraries are, and what stayed behind', async () => {
    migration.status = status({ step: 'done', report: {
      totals: plan().totals, source: '/old', target: '/new', leftFiles: ['notes.txt'],
      leftSermons: [{ id: 9, path: 'Twice.docx', title: 'Twice', reason: 'duplicate' }], unreadable: [], arriving: [],
    } });
    render(Organize);
    await screen.findByRole('heading', { name: 'Your new library is open' });
    for (const text of ['/new', '/old', /Twice\.docx/, 'identical to another']) expect(screen.getByText(text)).toBeTruthy();
    await fireEvent.click(button('Go to Overview'));
    await waitFor(() => expect(route.name).toBe('overview'));
  });
});

describe('Ways in', () => {
  it('setup offers to copy a folder of sermons, and doesn’t open it', async () => {
    render(Welcome);
    await fireEvent.click(button('Choose folder…'));
    await fireEvent.click(await screen.findByRole('button', { name: 'Copy into a new library…' }));
    expect(steps.begin).toHaveBeenCalledWith('/new');
    await waitFor(() => expect(route.name).toBe('organize'));
    expect(migration.status?.step).toBe('prepare');
  });

  it('the banner of an older library starts it, then leads back to it', async () => {
    render(LibraryBanner);
    await fireEvent.click(button('Reorganize library…'));
    await waitFor(() => expect(migration.status?.step).toBe('prepare'));
    expect(steps.begin).toHaveBeenCalledWith(undefined);
    await screen.findByText('This library is being reorganized');
    expect(screen.getByRole('link', { name: 'Continue' }).getAttribute('href')).toBe('#/organize');
  });

  it('follows the main process, and opens the new library when it is done', async () => {
    await initMigration();
    pushed!(status({ step: 'copy' }));
    expect(migration.status?.step).toBe('copy');
    expect(api.getConfig).not.toHaveBeenCalled();
    pushed!(status({ step: 'done' }));
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
  });
});
