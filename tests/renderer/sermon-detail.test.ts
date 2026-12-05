// The detail pane against a fake main process: edit → save as overrides,
// revert, archive with Undo, dirty tracking, edits blocked while indexing.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/svelte';
import SermonDetail from '../../src/Application/App/electron/src/renderer/lib/domain/SermonDetail.svelte';
import ToastRegion from '../../src/Application/App/electron/src/renderer/lib/components/ToastRegion.svelte';
import { indexer } from '../../src/Application/App/electron/src/renderer/lib/stores/indexer.svelte';
import { toasts, dismissToast } from '../../src/Application/App/electron/src/renderer/lib/stores/toasts.svelte';
import { app } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import type { SermonDetail as Detail } from '../../src/Application/App/electron/src/renderer/lib/types';

function detail(overrides: Partial<Detail> = {}): Detail {
  return {
    id: 1,
    filename: 'hope.docx',
    filepath: 'Romans/hope.docx',
    absolutePath: '/lib/Romans/hope.docx',
    title: 'Hope in Suffering',
    summary: 'Paul contrasts present suffering with future glory.',
    preachedDate: '2023-03-12',
    year: 2023,
    preachedLocation: 'OGBC',
    indexed: { title: 'Hope in Suffering', summary: 'Paul contrasts present suffering with future glory.', preachedDate: '2023-03-12', preachedLocation: 'OGBC' },
    edited: false,
    editedFields: [],
    archived: false,
    indexedAt: '2026-01-01T00:00:00Z',
    lastModified: null,
    mainTexts: [{ ordinal: 1, reference: 'Romans 8:18-30', raw: 'Romans 8:18-30', role: 'main', context: 'The main passage.', parsed: true, refs: [] }],
    citations: [
      { ordinal: 1, reference: 'Romans 8:18-30', raw: 'Romans 8:18-30', role: 'main', context: 'The main passage.', parsed: true, refs: [] },
      { ordinal: 2, reference: 'John 16:33', raw: 'John 16:33', role: 'supporting', context: 'Trouble in the world.', parsed: true, refs: [] },
    ],
    topics: ['Hope', 'Suffering'],
    themes: ['Hope'],
    categories: ['Suffering'],
    applicationPoints: [{ point: 'Wait with patience', description: 'Glory is coming.' }],
    tone: [],
    series: null,
    ...overrides,
  } as Detail;
}

let current: Detail;
const api = {
  v2: {
    sermonDetail: vi.fn(async () => ({ success: true, data: current })),
    updateSermon: vi.fn(async (_id: number, changes: Record<string, string>) => {
      current = detail({ ...current, title: changes.title ?? current.title, edited: true, editedFields: ['title'] });
      return { success: true, data: current };
    }),
    revertSermonField: vi.fn(async () => {
      current = detail();
      return { success: true, data: current };
    }),
    setArchived: vi.fn(async (_id: number, archived: boolean) => {
      current = detail({ ...current, archived });
      return { success: true, data: current };
    }),
    listLocations: vi.fn(async () => ({ success: true, data: [{ name: 'OGBC', count: 200, lastPreached: null }] })),
  },
  openDocument: vi.fn(async () => ({ success: true })),
  revealDocument: vi.fn(async () => ({ success: false, error: 'Document not found: x' })),
};

beforeEach(() => {
  cleanup();
  for (const t of [...toasts]) dismissToast(t.id);
  current = detail();
  indexer.running = false;
  (window as unknown as { electronAPI: unknown }).electronAPI = api;
  vi.clearAllMocks();
});

const mount = (props: Record<string, unknown> = {}) =>
  render(SermonDetail, { sermonId: 1, active: true, onclose: vi.fn(), onopen: vi.fn(), ...props });

describe('SermonDetail', () => {
  it('shows the sermon, main text, points and other scripture', async () => {
    mount();
    expect(await screen.findByRole('heading', { name: 'Hope in Suffering' })).toBeTruthy();
    // A citation opens its passage in Scriptures, keeping this sermon in the pane
    expect(screen.getByRole('link', { name: 'Romans 8:18-30' }).getAttribute('href')).toBe(
      '#/scriptures/passage?q=Romans+8%3A18-30&sermon=1',
    );
    expect(screen.getByText('Wait with patience')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Other scripture/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('link', { name: 'Hope' }).getAttribute('href')).toBe('#/sermons?topic=Hope');
  });

  it('edits the title as an override, tracks dirty, and reverts', async () => {
    const component = mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const title = screen.getByLabelText('Title') as HTMLInputElement;
    expect(title.value).toBe('Hope in Suffering');
    await fireEvent.input(title, { target: { value: 'Hope Rises' } });
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false);
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.v2.updateSermon).toHaveBeenCalledWith(1, { title: 'Hope Rises' }));
    expect(await screen.findByRole('heading', { name: 'Hope Rises' })).toBeTruthy();
    expect(screen.getByText('Edited')).toBeTruthy();
    expect(component).toBeTruthy();

    await fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
    await waitFor(() => expect(api.v2.revertSermonField).toHaveBeenCalledWith(1, 'title'));
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Hope in Suffering');
  });

  it('only sends the fields that changed, and clears a date', async () => {
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await fireEvent.input(screen.getByLabelText('Preached on'), { target: { value: '' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.v2.updateSermon).toHaveBeenCalledWith(1, { preachedDate: '' }));
  });

  it('archives with an Undo toast', async () => {
    render(ToastRegion);
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    await fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(api.v2.setArchived).toHaveBeenCalledWith(1, true));
    expect(await screen.findByText('Archived', { selector: '.badge' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(api.v2.setArchived).toHaveBeenLastCalledWith(1, false));
  });

  it('drops a draft when the id now belongs to another document (full re-index)', async () => {
    render(ToastRegion);
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await fireEvent.input(screen.getByLabelText('Title'), { target: { value: 'Draft title' } });
    current = detail({ filepath: 'Psalms/other.docx', title: 'Another Sermon' });
    app.dataVersion++;
    expect(await screen.findByRole('heading', { name: 'Another Sermon' })).toBeTruthy();
    expect(screen.queryByLabelText('Title')).toBeNull();
    expect(await screen.findByText(/The library changed under your edit/)).toBeTruthy();
    expect(api.v2.updateSermon).not.toHaveBeenCalled();
  });

  it('keeps a draft through a refresh of the same document', async () => {
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    await fireEvent.input(screen.getByLabelText('Title'), { target: { value: 'Draft title' } });
    app.dataVersion++;
    await waitFor(() => expect(api.v2.sermonDetail).toHaveBeenCalledTimes(2));
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Draft title');
  });

  it('blocks edits and archiving while the indexer runs', async () => {
    indexer.running = true;
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    expect(screen.getByRole('button', { name: 'Edit' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Archive' }).hasAttribute('disabled')).toBe(true);
  });

  it('reports a document that cannot be shown', async () => {
    render(ToastRegion);
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    await fireEvent.click(screen.getByRole('button', { name: /Reveal|Show in/ }));
    expect(await screen.findByText(/Could not show the document: Document not found/)).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Open document' }));
    expect(api.openDocument).toHaveBeenCalledWith(1);
  });
});
