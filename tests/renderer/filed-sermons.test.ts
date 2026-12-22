// Filed sermons of a managed library, against a fake main process: the list
// of extra files, the move dialog and renaming a series.
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/svelte';
import ExtraFiles from '../../src/Application/App/electron/src/renderer/lib/domain/ExtraFiles.svelte';
import MoveDialog from '../../src/Application/App/electron/src/renderer/lib/domain/MoveDialog.svelte';
import RenameSeriesDialog from '../../src/Application/App/electron/src/renderer/lib/domain/RenameSeriesDialog.svelte';
import SermonDetail from '../../src/Application/App/electron/src/renderer/lib/domain/SermonDetail.svelte';
import { app } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { indexer } from '../../src/Application/App/electron/src/renderer/lib/stores/indexer.svelte';
import { toasts } from '../../src/Application/App/electron/src/renderer/lib/stores/toasts.svelte';
import { formatSize } from '../../src/Application/App/electron/src/renderer/lib/format';
import type { ExtraFiles as Files, MoveRequest } from '../../src/Application/App/electron/src/renderer/lib/types';

const ok = <T,>(data: T) => ({ success: true, data });
const EPHESIANS = { id: 7, name: 'Ephesians', year: 2024, numbered: true, nextPart: 3 };
let files: Files;
let detail: Record<string, unknown>;
const api = {
  files: {
    ofSermon: vi.fn(async () => ok(files)),
    ofSeries: vi.fn(async () => ok(files)),
    open: vi.fn(async (): Promise<unknown> => ok(true)),
    reveal: vi.fn(async () => ok(null)),
    addToSermon: vi.fn(async (): Promise<unknown> => ok({ document: '2025/Hope/Hope.docx', added: 2 })),
    moveForm: vi.fn(async (): Promise<unknown> => ok({ document: '2025/Hope.docx', title: 'Hope', date: '2025-03-09', seriesId: null, extras: 1, series: [EPHESIANS] })),
    moveDestination: vi.fn(async (r: MoveRequest): Promise<unknown> => {
      const document = `${r.date.slice(0, 4)}/${r.title}.docx`;
      return ok({ from: '2025/Hope.docx', document, moves: document !== '2025/Hope.docx', extras: 1, renamed: false, numbered: !!r.part });
    }),
    moveSermon: vi.fn(async (r: MoveRequest): Promise<unknown> => ok({ document: `${r.date.slice(0, 4)}/${r.title}.docx` })),
    renameDestination: vi.fn(async (_id: number, name: string): Promise<unknown> =>
      ok({ from: '2024/Series/Ephesians', to: `2024/Series/${name}`, name, moves: name !== 'Ephesians', sermons: 2 })),
    renameSeries: vi.fn(async (_id: number, name: string) => ok({ name })),
  },
  v2: { sermonDetail: vi.fn(async () => ok(detail)), listTopics: vi.fn(async () => ok({ groups: [], ungrouped: [] })) },
};
const messages = () => toasts.map((t) => t.message);
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  toasts.length = 0;
  files = { available: true, canAdd: true, files: [{ name: 'pics/one.png', type: 'png', size: 1200 }, { name: 'Slides.pptx', type: 'pptx', size: null }] };
  detail = {
    id: 1, filename: 'Hope.docx', filepath: '2025/Hope.docx', documentExists: true, title: 'Hope', summary: '', preachedDate: '2026-01-04', year: 2026,
    preachedLocation: null, indexed: { preachedDate: null, preachedYear: 2025 }, editedFields: [], archived: false, analyzed: true, mainTexts: [], citations: [],
    topics: [], topicTags: [], rawTopics: [], applicationPoints: [], tone: [], series: null,
  };
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  indexer.running = false;
  Object.assign(app, { connected: true, info: { platform: 'darwin' }, library: { kind: 'managed', folder: '/lib', problem: null, inboxRecreated: false } });
});

describe('extra files', () => {
  it('lists them, and opens or shows one by its name', async () => {
    render(ExtraFiles, { of: 'sermon', id: 1 });
    await fireEvent.click(await screen.findByRole('button', { name: 'pics/one.png' }));
    expect(api.files.open).toHaveBeenCalledWith('sermon', 1, 'pics/one.png');
    screen.getByText('1 KB');
    await fireEvent.click(button(/: Slides.pptx/));
    expect(api.files.reveal).toHaveBeenCalledWith('sermon', 1, 'Slides.pptx');
    api.files.open.mockResolvedValueOnce({ success: false, error: 'That file isn’t there any more' });
    await fireEvent.click(button('Slides.pptx'));
    await waitFor(() => expect(messages()).toEqual(['Could not open the file: That file isn’t there any more']));
    expect(api.files.ofSermon).toHaveBeenCalledTimes(2);
  });

  it('adds files, unless none were chosen or the indexer runs', async () => {
    files = { available: true, canAdd: true, files: [] };
    render(ExtraFiles, { of: 'sermon', id: 1 });
    await fireEvent.click(await screen.findByRole('button', { name: 'Add files…' }));
    await waitFor(() => expect(messages()).toEqual(['Added 2 files to the sermon’s folder']));
    api.files.addToSermon.mockResolvedValueOnce(ok(null));
    await fireEvent.click(button('Add files…'));
    expect(messages()).toHaveLength(1);
    indexer.running = true;
    await waitFor(() => expect(button('Add files…').disabled).toBe(true));
  });

  it('says nothing for a series without any, or for another kind of library', async () => {
    files = { available: true, canAdd: false, files: [] };
    const { container, unmount } = render(ExtraFiles, { of: 'series', id: 7 });
    await waitFor(() => expect(api.files.ofSeries).toHaveBeenCalledWith(7));
    expect(container.querySelector('section')).toBeNull();
    unmount();
    app.library = { kind: 'old', folder: '/lib', problem: null, inboxRecreated: false };
    render(ExtraFiles, { of: 'sermon', id: 1 });
    expect(api.files.ofSermon).not.toHaveBeenCalled();
  });

  it('writes sizes short', () => {
    expect([1, 820, 1200, 34_000, 1_240_000, 25_000_000, 999_900, 0].map(formatSize)).toEqual(
      ['1 byte', '820 bytes', '1 KB', '34 KB', '1.2 MB', '25 MB', '1.0 MB', '0 bytes']);
    expect(formatSize(null)).toBe('');
  });
});

describe('moving a sermon', () => {
  const save = (name = 'Move') => within(screen.getByRole('dialog')).getByRole('button', { name }) as HTMLButtonElement;

  it('shows both paths, and moves when told', async () => {
    render(MoveDialog, { open: true, sermonId: 1 });
    await screen.findByText(/stays where it is/);
    expect(save('Save').disabled).toBe(true);
    await fireEvent.input(screen.getByLabelText('Date'), { target: { value: '2026-01-04' } });
    await screen.findByText('2026/Hope.docx');
    screen.getByText('2025/Hope.docx');
    screen.getByText('1 other file goes with it.');
    await fireEvent.click(save());
    await waitFor(() => expect(messages()).toEqual(['Moved to 2026/Hope.docx']));
    expect(api.files.moveSermon).toHaveBeenCalledWith({ id: 1, title: 'Hope', date: '2026-01-04', series: null, part: null });
  });

  it('puts it in a series with its next part', async () => {
    render(MoveDialog, { open: true, sermonId: 1 });
    await fireEvent.click(await screen.findByRole('radio', { name: 'Existing series' }));
    await screen.findByText('Choose the series.');
    await fireEvent.click(screen.getByRole('combobox', { name: 'Series' }));
    await fireEvent.click(await screen.findByRole('option', { name: /Ephesians/ }));
    await waitFor(() => expect(api.files.moveDestination.mock.lastCall?.[0]).toMatchObject({ series: { id: 7 }, part: 3 }));
    screen.getByText(/goes in 2024/);
  });

  it('a refusal is shown and stays open', async () => {
    api.files.moveSermon.mockResolvedValueOnce({ success: false, error: '“Hope.docx” is open' });
    render(MoveDialog, { open: true, sermonId: 1 });
    await fireEvent.input(await screen.findByLabelText('Title'), { target: { value: 'Joy' } });
    await waitFor(() => expect(save().disabled).toBe(false));
    await fireEvent.click(save());
    await waitFor(() => expect(messages()).toEqual(['Could not move it: “Hope.docx” is open']));
    expect(screen.getByRole('dialog').hasAttribute('open')).toBe(true);
  });

  it('waits for a topic choice that isn’t saved', async () => {
    render(SermonDetail, { sermonId: 1, active: true, onclose: () => {}, onopen: () => {} });
    await screen.findByRole('button', { name: 'Add files…' });
    await fireEvent.click(button('Edit topics'));
    await waitFor(() => expect([button('Move or rename…').disabled, button('Add files…').disabled]).toEqual([true, true]));
  });

  it('is offered for a standalone sermon dated in another year than its folder', async () => {
    const show = () => render(SermonDetail, { sermonId: 1, active: true, onclose: () => {}, onopen: () => {} });
    const first = show();
    await screen.findByText('Dated 2026, but filed under 2025');
    await fireEvent.click(button('Move…'));
    await waitFor(() => expect(api.files.moveForm).toHaveBeenCalledWith(1));
    first.unmount();
    detail = { ...detail, filepath: '2025/Series/A/Hope.docx', series: { id: 7, name: 'A', position: 1, count: 1, prev: null, next: null, sermons: [] } };
    const second = show();
    await screen.findByRole('button', { name: 'Move or rename…' });
    expect(screen.queryByText(/but filed under/)).toBeNull();
    second.unmount();
    detail = { ...detail, filepath: 'Inbox/Hope.docx', series: null };
    show();
    await screen.findByRole('heading', { name: 'Hope' });
    expect(screen.queryByRole('button', { name: 'Move or rename…' })).toBeNull();
  });
});

it('renaming a series shows its folder’s paths first', async () => {
  render(RenameSeriesDialog, { open: true, seriesId: 7, folder: '2024/Series/Ephesians' });
  const rename = button('Rename');
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ephesians');
  await waitFor(() => expect(api.files.renameDestination).toHaveBeenCalled());
  expect(rename.disabled).toBe(true);
  await fireEvent.input(screen.getByLabelText('Name'), { target: { value: 'Who We Are' } });
  await screen.findByText('2024/Series/Who We Are');
  screen.getByText('2 sermons move with it, and keep their details.');
  await fireEvent.click(rename);
  await waitFor(() => expect(messages()).toEqual(['The series is now called “Who We Are”']));
});
