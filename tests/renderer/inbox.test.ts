// The Inbox page against a fake main process: the list and what is wrong
// with an entry, the form with its suggestions and destination, filing with
// Undo, and the run that reads what was filed.
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/svelte';
import Inbox from '../../src/Application/App/electron/src/renderer/views/Inbox.svelte';
import Sidebar from '../../src/Application/App/electron/src/renderer/lib/shell/Sidebar.svelte';
import { app, invalidate } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { inbox, READ_AFTER_MS, refreshInbox } from '../../src/Application/App/electron/src/renderer/lib/stores/inbox.svelte';
import { indexer, initIndexer } from '../../src/Application/App/electron/src/renderer/lib/stores/indexer.svelte';
import { holdToast, toasts } from '../../src/Application/App/electron/src/renderer/lib/stores/toasts.svelte';
import { mainNav } from '../../src/Application/App/electron/src/renderer/lib/nav';
import type { InboxEntry, InboxRequest, InboxSuggestion } from '../../src/Application/App/electron/src/renderer/lib/types';

const entry = (name: string, more: Partial<InboxEntry> = {}): InboxEntry => ({
  id: `Inbox/${name}`, name, folder: false, documents: [name], sermon: name, files: [name], problem: null, ...more,
});
const suggestion = (more: Partial<InboxSuggestion> = {}): InboxSuggestion => ({
  document: 'Grace.docx', known: false, archived: false, editedFrom: null, title: 'Grace', date: '2025-03-09', location: 'OGBC', seriesId: null,
  series: [{ id: 7, name: 'Ephesians', year: 2024, numbered: true, nextPart: 6 }, { id: 8, name: 'Easter', year: 2025, numbered: false, nextPart: null }], ...more,
});

let entries: InboxEntry[] = [];
let aside = false;
let suggested = suggestion();
let complete: (data: unknown) => void = () => {};
let output: (chunk: string) => void = () => {};
const ok = <T,>(data: T) => ({ success: true, data });
const api = {
  getIndexerStatus: vi.fn(async () => ({ running: false, migrateOnly: false })),
  onIndexerOutput: vi.fn((callback: typeof output) => { output = callback; return () => {}; }),
  onIndexerError: vi.fn(() => () => {}),
  onIndexerComplete: vi.fn((callback: typeof complete) => { complete = callback; return () => {}; }),
  startIndexer: vi.fn(async (_options: Record<string, unknown>) => ({ success: true })),
  libraryStatus: vi.fn(async () => ok(app.library)),
  database: {
    isConnected: vi.fn(async () => true),
    schemaStatus: vi.fn(async () => ok({ version: 9, required: 9, needsUpgrade: false, newerThanApp: false })),
    lastIndexed: vi.fn(async () => ok(null)),
  },
  template: { choose: vi.fn(async (): Promise<unknown> => ok({ ...app.config, sermonTemplate: '/me/Sermon.dotx' })) },
  inbox: {
    start: vi.fn(async (title: string): Promise<unknown> => {
      entries = [...entries, entry(`${title}.docx`)];
      return ok({ name: `${title}.docx`, problem: null });
    }),
    list: vi.fn(async () => ok({ available: true, entries, aside })),
    suggest: vi.fn(async (_id: string, document: string) => ok({ ...suggested, document })),
    destination: vi.fn(async (r: InboxRequest): Promise<unknown> => ok({ document: `2025/${r.title}.docx`, extras: 0, renamed: false, numbered: !!r.part })),
    file: vi.fn(async (r: InboxRequest): Promise<unknown> => {
      entries = entries.filter((e) => e.id !== r.id);
      return ok({ undoId: 'u1', sermonId: 4, title: r.title, document: `2025/${r.title}.docx` });
    }),
    aside: vi.fn(async (id: string): Promise<unknown> => {
      entries = entries.filter((e) => e.id !== id);
      aside = true;
      return ok({ undoId: 'a1', name: id.slice(6) });
    }),
    undo: vi.fn(async () => ok(null)),
    show: vi.fn(async () => ok(null)),
  },
  v2: {
    // (where the filed sermon is by now)
    sermonDetail: vi.fn(async (): Promise<unknown> => ok({ filepath: '2025/Grace.docx' })),
    listLocations: vi.fn(async () => ok([{ name: 'OGBC', count: 3, lastPreached: null }])),
  },
};

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  entries = [entry('Grace.docx')];
  aside = false;
  suggested = suggestion();
  toasts.length = 0;
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  Object.assign(app, {
    ready: true, initError: null, databaseError: null, connected: true, info: { platform: 'darwin' },
    schema: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false },
    library: { kind: 'managed', folder: '/lib', problem: null, inboxRecreated: false },
    config: { sermonFolder: '/lib', databaseLocation: '/lib/sermon_index.db', enableClaudeIntegration: true, hasApiKey: true },
  });
  Object.assign(indexer, { running: false, status: 'idle', summary: null, mode: 'normal' });
  Object.assign(inbox, { entries: [], loaded: false, error: null, filing: false, waiting: [], waitingIn: null });
  await initIndexer();
});
afterEach(() => vi.useRealTimers());

async function open(name = 'Grace.docx') {
  render(Inbox, { active: true });
  await fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}`) }));
}
const fileButton = () => screen.getByRole('button', { name: 'File sermon' }) as HTMLButtonElement;
const lastAsked = () => api.inbox.destination.mock.lastCall?.[0];

describe('the list', () => {
  it('says what is wrong with an entry, and opens only those that can be filed', async () => {
    entries = [
      entry('Notes.pdf', { documents: [], sermon: null, problem: 'not-a-sermon' }),
      entry('Pictures', { folder: true, documents: [], sermon: null, files: ['a.png'], problem: 'no-document' }),
      entry('Cloud.docx', { problem: 'syncing' }),
      entry('Open.docx', { problem: 'open' }),
      entry('Grace', { folder: true, files: ['Grace.docx', 'Slides.pptx'] }),
    ];
    render(Inbox, { active: true });
    await screen.findByText(/Not a sermon document/);
    screen.getByText(/no sermon document in this folder/);
    screen.getByText(/finished syncing/);
    screen.getByText('With 1 other file');
    expect(screen.queryByRole('button', { name: /^(Notes|Pictures|Cloud)/ })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: /^Open.docx/ }));
    await waitFor(() => expect(fileButton().disabled).toBe(true));
    screen.getByText('Close the document in Word first.');
  });

  it('what isn’t a sermon is set aside, with Undo, and nothing is read', async () => {
    entries = [
      entry('Notes.pdf', { documents: [], sermon: null, problem: 'not-a-sermon' }),
      entry('Cloud.docx', { problem: 'syncing' }), entry('Open.docx', { problem: 'open' }), entry('Grace.docx'),
    ];
    render(Inbox, { active: true });
    await fireEvent.click(await screen.findByRole('button', { name: 'Set aside Notes.pdf' }));
    await waitFor(() => expect(screen.queryByText('Notes.pdf')).toBeNull());
    expect(api.inbox.aside).toHaveBeenCalledWith('Inbox/Notes.pdf');
    expect(screen.queryByRole('button', { name: 'Set aside Cloud.docx' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Set aside Open.docx' }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(toasts.map((t) => [t.message, t.action?.label])).toEqual([['Set aside “Notes.pdf”', 'Undo']]));
    await fireEvent.click(screen.getByRole('button', { name: 'Open Set Aside folder' }));
    expect(api.inbox.show).toHaveBeenCalledWith('aside');
    await toasts[0].action!.run();
    expect(api.inbox.undo).toHaveBeenCalledWith('a1');
    expect(toasts.at(-1)?.message).toBe('“Notes.pdf” is back in the Inbox');
    expect(api.startIndexer).not.toHaveBeenCalled();
  });

  it('one that can’t be set aside stays, and says why', async () => {
    api.inbox.aside.mockResolvedValueOnce({ success: false, error: 'It is a sermon in your library' });
    render(Inbox, { active: true });
    await fireEvent.click(await screen.findByRole('button', { name: 'Set aside Grace.docx' }));
    await waitFor(() => expect(toasts.at(-1)?.message).toBe('It is a sermon in your library'));
    screen.getByText('Grace.docx');
  });

  it('an empty inbox says what to put in it, and an older library that it has none', async () => {
    entries = [];
    const { unmount } = render(Inbox, { active: true });
    await screen.findByText('Nothing to file');
    unmount();
    app.library = { kind: 'old', folder: '/lib', problem: null, inboxRecreated: false };
    render(Inbox, { active: true });
    await screen.findByText('This library has no Inbox');
    expect(api.inbox.list).toHaveBeenCalledTimes(1);
  });

  it('the sidebar counts what waits, in a managed library only', async () => {
    entries = [entry('a.docx'), entry('b.docx')];
    await refreshInbox();
    render(Sidebar);
    expect(screen.getByRole('link', { name: /Inbox\s*2 waiting/ }).getAttribute('href')).toBe('#/inbox');
    expect(mainNav(app.config, app.library).slice(0, 2).map((n) => n.name)).toEqual(['inbox', 'overview']);
    expect(mainNav(app.config, app.library).map((n) => n.shortcut).slice(0, 2)).toEqual(['1', '2']);
    expect(mainNav(app.config, { ...app.library!, kind: 'old' }).map((n) => n.name)).not.toContain('inbox');
  });
});

describe('the form', () => {
  it('is filled in with the suggestions and shows where the sermon goes', async () => {
    await open();
    await screen.findByText('2025/Grace.docx');
    expect(api.inbox.suggest).toHaveBeenCalledWith('Inbox/Grace.docx', 'Grace.docx');
    expect(lastAsked()).toEqual({ id: 'Inbox/Grace.docx', document: 'Grace.docx', title: 'Grace', date: '2025-03-09', location: 'OGBC', series: null, part: null });
    await fireEvent.input(screen.getByLabelText('Title'), { target: { value: 'Mercy' } });
    await screen.findByText('2025/Mercy.docx');
  });

  it('says which sermon an edited document is taken for', async () => {
    suggested = suggestion({ known: true, editedFrom: { title: 'Old Grace', document: '2024/Old Grace.docx' } });
    await open();
    await screen.findByText(/mostly that of “Old Grace”, whose document \(2024\/Old Grace.docx\) is gone/);
  });

  it('needs a date, and shows why a place is refused', async () => {
    suggested = suggestion({ date: null });
    await open();
    await screen.findByText(/Enter the date/);
    expect(fileButton().disabled).toBe(true);
    expect(api.inbox.destination).not.toHaveBeenCalled();
    api.inbox.destination.mockResolvedValueOnce({ success: false, error: '2025 already has a series called Hope' });
    await fireEvent.input(screen.getByLabelText('Date'), { target: { value: '2025-03-09' } });
    await screen.findByText('2025 already has a series called Hope');
    expect(fileButton().disabled).toBe(true);
  });

  it('an existing series: its next part, and the year it stays in', async () => {
    suggested = suggestion({ seriesId: 7 });
    await open();
    await waitFor(() => expect(lastAsked()).toMatchObject({ series: { id: 7 }, part: 6 }));
    screen.getByText(/stays in the year it started, so this goes in 2024/);
    await fireEvent.input(screen.getByLabelText('Part number'), { target: { value: '' } });
    await waitFor(() => expect(lastAsked()).toMatchObject({ series: { id: 7 }, part: null }));
  });

  it('takes up a changed next part when the library changes, and keeps what was typed', async () => {
    suggested = suggestion({ seriesId: 7 });
    await open();
    await fireEvent.input(await screen.findByLabelText('Title'), { target: { value: 'Typed' } });
    suggested = suggestion({ title: 'Other', series: [{ id: 7, name: 'Ephesians', year: 2024, numbered: true, nextPart: 7 }] });
    invalidate();
    await waitFor(() => expect(lastAsked()).toMatchObject({ title: 'Typed', series: { id: 7 }, part: 7 }));
  });

  it('a new series needs its name', async () => {
    await open();
    await fireEvent.click(await screen.findByRole('radio', { name: 'New series' }));
    await screen.findByText('Name the new series.');
    await fireEvent.input(screen.getByLabelText('Name of the series'), { target: { value: 'Hope' } });
    await waitFor(() => expect(lastAsked()).toMatchObject({ series: { name: 'Hope' }, part: null }));
  });

  it('of several documents the user picks the sermon', async () => {
    entries = [entry('Two', { folder: true, documents: ['x.docx', 'y.docx'], sermon: null, files: ['x.docx', 'y.docx'] })];
    await open('Two');
    await screen.findByText(/Choose the sermon first/);
    expect(api.inbox.suggest).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('radio', { name: 'y.docx' }));
    await waitFor(() => expect(lastAsked()).toMatchObject({ id: 'Inbox/Two', document: 'y.docx' }));
    await screen.findByText(/1 other file in the folder goes with it: x.docx/);
  });

  it('keeps what was typed when another entry is opened in between', async () => {
    entries = [entry('Grace.docx'), entry('Hope.docx')];
    await open();
    await fireEvent.input(await screen.findByLabelText('Title'), { target: { value: 'Typed' } });
    await fireEvent.click(screen.getByRole('button', { name: /^Hope.docx/ }));
    await fireEvent.click(screen.getByRole('button', { name: /^Grace.docx/ }));
    expect((screen.getAllByLabelText('Title')[0] as HTMLInputElement).value).toBe('Typed');
  });
});

describe('filing', () => {
  async function file() {
    await open();
    await screen.findByText('2025/Grace.docx');
    vi.useFakeTimers();
    await fireEvent.click(fileButton());
    await vi.advanceTimersByTimeAsync(0);
  }

  it('files, leaves the list, and reads just that sermon a little later', async () => {
    await file();
    expect(inbox.entries).toEqual([]);
    expect(toasts.map((t) => [t.message, t.action?.label])).toEqual([['Filed “Grace” in 2025. Indexing starts in a few seconds.', 'Undo']]);
    expect(api.startIndexer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS);
    expect(api.startIndexer).toHaveBeenCalledTimes(1);
    expect(api.startIndexer.mock.lastCall?.[0]).toMatchObject({ onlyDocuments: ['2025/Grace.docx'], enableClaudeIntegration: true });
    output('{"type":"summary","payload":"","data":{"mode":"only","new":0,"updated":0,"errors":1,"empty":0}}\n');
    complete({ code: 0, signal: null, migrateOnly: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(toasts.at(-1)?.message).toMatch(/1 filed sermon couldn’t be analyzed/);
  });

  it('says that indexing starts by itself, before filing, while it waits and while it runs', async () => {
    await open();
    await screen.findByText('Indexing starts automatically after filing, and Claude analyzes the sermon.');
    await screen.findByText('2025/Grace.docx');
    vi.useFakeTimers();
    await fireEvent.click(fileButton());
    await vi.advanceTimersByTimeAsync(0);
    screen.getByText('1 filed sermon waiting to be indexed');
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS);
    screen.getByText('Indexing 1 filed sermon…');
    complete({ code: 0, signal: null, migrateOnly: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.queryByText(/filed sermon/)).toBeNull();
  });

  it('says nothing is waiting in another library opened meanwhile, where it isn’t read', async () => {
    await file();
    screen.getByText('1 filed sermon waiting to be indexed');
    app.library = { ...app.library!, folder: '/other' };
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.queryByText(/waiting to be indexed/)).toBeNull();
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS);
    expect(api.startIndexer).not.toHaveBeenCalled();
  });

  it('promises no analysis without Claude, or of a sermon it has already', async () => {
    suggested = suggestion({ known: true });
    await open();
    await screen.findByText('Indexing starts automatically after filing.');
    cleanup();
    suggested = suggestion();
    app.config = { ...app.config!, hasApiKey: false };
    await open();
    await screen.findByText('Indexing starts automatically after filing.');
  });

  it('without an API key it is read without Claude, not refused', async () => {
    app.config = { ...app.config!, hasApiKey: false };
    await file();
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS);
    expect(api.startIndexer.mock.lastCall?.[0]).toMatchObject({ onlyDocuments: ['2025/Grace.docx'], enableClaudeIntegration: false });
  });

  it('reads it where it is by then, and not one deleted since', async () => {
    await file();
    api.v2.sermonDetail.mockResolvedValueOnce(ok({ filepath: '2026/Moved.docx' }));
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS);
    expect(api.startIndexer.mock.lastCall?.[0]).toMatchObject({ onlyDocuments: ['2026/Moved.docx'] });
  });

  it('Undo takes it back, and nothing is read', async () => {
    await file();
    await toasts[0].action!.run();
    expect(api.inbox.undo).toHaveBeenCalledWith('u1');
    expect(toasts.at(-1)?.message).toBe('“Grace” is back in the Inbox');
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS * 2);
    expect(api.startIndexer).not.toHaveBeenCalled();
  });

  it('nothing is read while Undo is still offered', async () => {
    await file();
    holdToast(toasts[0].id, true);
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS * 2);
    expect(api.startIndexer).not.toHaveBeenCalled();
    holdToast(toasts[0].id, false);
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS);
    expect(api.startIndexer).toHaveBeenCalledTimes(1);
  });

  it('nothing is read while a setting aside can be undone', async () => {
    entries = [entry('Grace.docx'), entry('Notes.pdf', { documents: [], sermon: null, problem: 'not-a-sermon' })];
    await file();
    await fireEvent.click(screen.getByRole('button', { name: 'Set aside Notes.pdf' }));
    await vi.advanceTimersByTimeAsync(0);
    holdToast(toasts.at(-1)!.id, true);
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS * 2);
    expect(api.startIndexer).not.toHaveBeenCalled();
    holdToast(toasts.at(-1)!.id, false);
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS);
    expect(api.startIndexer).toHaveBeenCalledTimes(1);
  });

  it('the focus goes on to the next entry once the filed one has left', async () => {
    entries = [entry('Grace.docx'), entry('Hope.docx'), entry('Mercy.docx')];
    await open();
    await screen.findByText('2025/Grace.docx');
    fileButton().focus();
    await fireEvent.click(fileButton());
    await waitFor(() => expect(document.activeElement?.textContent).toContain('Hope.docx'));
    expect(screen.queryByRole('button', { name: /^Grace.docx/ })).toBeNull();
  });

  it('waits for a run that is already going', async () => {
    await file();
    indexer.running = true;
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS);
    expect(api.startIndexer).not.toHaveBeenCalled();
    indexer.running = false;
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS);
    expect(api.startIndexer).toHaveBeenCalledTimes(1);
  });

  it('a refusal stays on the form', async () => {
    api.inbox.file.mockResolvedValueOnce({ success: false, error: 'Preach It is moving files' });
    await file();
    expect(toasts.map((t) => t.message)).toEqual(['Could not file it: Preach It is moving files']);
    expect(inbox.entries).toHaveLength(1);
    expect(fileButton().disabled).toBe(false);
  });
});

describe('starting a new sermon', () => {
  const create = () => screen.getByRole('button', { name: 'Create and open' }) as HTMLButtonElement;
  async function begin() {
    render(Inbox, { active: true });
    await fireEvent.click(await screen.findByRole('button', { name: 'New Sermon' }));
    await fireEvent.input(await screen.findByLabelText('Sermon name'), { target: { value: ' Hope ' } });
  }

  it('asks for a template the first time, then makes the document', async () => {
    await begin();
    expect(create().disabled).toBe(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Choose template…' }));
    await screen.findByText('Sermon.dotx');
    await fireEvent.click(create());
    await screen.findByRole('button', { name: /^Hope.docx/ });
    expect(api.inbox.start).toHaveBeenCalledWith('Hope');
    await waitFor(() => expect(screen.queryByLabelText('Sermon name')).toBeNull());
    expect(toasts.at(-1)?.message).toMatch(/“Hope.docx” is in the Inbox/);
    expect(api.startIndexer).not.toHaveBeenCalled();
  });

  it('stays open with what went wrong, so another template can be chosen', async () => {
    app.config!.sermonTemplate = '/me/Gone.docx';
    api.inbox.start.mockResolvedValueOnce({ success: false, error: 'The template “Gone.docx” isn’t where it was.' });
    await begin();
    await fireEvent.click(create());
    await screen.findByText(/isn’t where it was/);
    await fireEvent.click(screen.getByRole('button', { name: 'Change…' }));
    await waitFor(() => expect(screen.queryByText(/isn’t where it was/)).toBeNull());
    expect((screen.getByLabelText('Sermon name') as HTMLInputElement).value).toBe(' Hope ');
  });

  it('says when the document is made but can’t be opened, and waits for the indexer', async () => {
    app.config!.sermonTemplate = '/me/Sermon.docx';
    indexer.running = true;
    await begin();
    expect(create().disabled).toBe(true);
    indexer.running = false;
    api.inbox.start.mockResolvedValueOnce(ok({ name: 'Hope.docx', problem: 'no application' }));
    await waitFor(() => expect(create().disabled).toBe(false));
    await fireEvent.click(create());
    await waitFor(() => expect(toasts.at(-1)?.message).toMatch(/couldn’t be opened: no application/));
  });

  it('closed before the document is made: a failure is still told, and another opening is left alone', async () => {
    app.config!.sermonTemplate = '/me/Sermon.docx';
    const answers: Array<(value: unknown) => void> = [];
    api.inbox.start.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    await begin();
    await fireEvent.click(create());
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    answers[0]({ success: false, error: 'can’t be read' });
    await waitFor(() => expect(toasts.at(-1)?.message).toMatch(/Could not start the sermon: can’t be read/));

    const reopen = async () => {
      await fireEvent.click(screen.getByRole('button', { name: 'New Sermon' }));
      await fireEvent.input(await screen.findByLabelText('Sermon name'), { target: { value: 'Joy' } });
    };
    await reopen();
    await fireEvent.click(create());
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await reopen();
    answers[1](ok({ name: 'Joy.docx', problem: null }));
    await waitFor(() => expect(toasts.at(-1)?.message).toMatch(/“Joy.docx” is in the Inbox/));
    await waitFor(() => expect(create().disabled).toBe(false));
    expect((screen.getByLabelText('Sermon name') as HTMLInputElement).value).toBe('Joy');
  });
});
