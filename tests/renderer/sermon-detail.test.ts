// The detail pane against a fake main process: edit → save as overrides,
// revert, archive with Undo, dirty tracking, edits blocked while indexing.
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/svelte';
import SermonDetail from '../../src/Application/App/electron/src/renderer/lib/domain/SermonDetail.svelte';
import ToastRegion from '../../src/Application/App/electron/src/renderer/lib/components/ToastRegion.svelte';
import ConfirmHost from '../../src/Application/App/electron/src/renderer/lib/components/ConfirmHost.svelte';
import { indexer } from '../../src/Application/App/electron/src/renderer/lib/stores/indexer.svelte';
import { toasts, dismissToast } from '../../src/Application/App/electron/src/renderer/lib/stores/toasts.svelte';
import { app, invalidate } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import type { SermonDetail as Detail } from '../../src/Application/App/electron/src/renderer/lib/types';

function detail(overrides: Partial<Detail> = {}): Detail {
  return {
    id: 1,
    filename: 'hope.docx',
    filepath: 'Romans/hope.docx',
    absolutePath: '/lib/Romans/hope.docx',
    documentExists: true,
    title: 'Hope in Suffering',
    summary: 'Paul contrasts present suffering with future glory.',
    preachedDate: '2023-03-12',
    year: 2023,
    preachedLocation: 'OGBC',
    indexed: { title: 'Hope in Suffering', summary: 'Paul contrasts present suffering with future glory.', preachedDate: '2023-03-12', preachedYear: 2023, preachedLocation: 'OGBC' },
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
    topicTags: [
      { id: 1, name: 'Hope', groupId: 10, groupName: 'Christian Life' },
      { id: 2, name: 'Suffering', groupId: 10, groupName: 'Christian Life' },
    ],
    topicsEdited: false,
    rawTopics: ['Hope', 'Suffering'],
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
    listTopics: vi.fn(async () => ({
      success: true,
      data: {
        curated: true,
        appliedAt: null,
        topicCount: 3,
        pendingSuggestions: 0,
        ungrouped: [],
        groups: [
          {
            id: 10, name: 'Christian Life', slug: 'christian-life', description: null, count: 5,
            topics: [
              { id: 1, name: 'Hope', slug: 'hope', description: null, groupId: 10, groupName: 'Christian Life', count: 4, aliases: [] },
              { id: 2, name: 'Suffering', slug: 'suffering', description: null, groupId: 10, groupName: 'Christian Life', count: 3, aliases: [] },
              { id: 3, name: 'Prayer', slug: 'prayer', description: null, groupId: 10, groupName: 'Christian Life', count: 2, aliases: [] },
            ],
          },
        ],
      },
    })),
    setSermonTopics: vi.fn(async (_id: number, ids: number[]) => {
      const names: Record<number, string> = { 1: 'Hope', 2: 'Suffering', 3: 'Prayer' };
      const tags = ids.map((id) => ({ id, name: names[id], groupId: 10, groupName: 'Christian Life' }));
      current = detail({ ...current, topics: tags.map((t) => t.name), topicTags: tags, topicsEdited: true });
      return { success: true, data: current };
    }),
    deleteSermon: vi.fn(async () => ({ success: true, data: null })),
    revertSermonTopics: vi.fn(async () => {
      current = detail();
      return { success: true, data: current };
    }),
  },
  openDocument: vi.fn(async () => ({ success: true })),
  revealDocument: vi.fn(async () => ({ success: false, error: 'Document not found: x' })),
};

beforeEach(() => {
  cleanup();
  for (const t of [...toasts]) dismissToast(t.id);
  current = detail();
  indexer.running = false;
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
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
    expect(screen.getByRole('link', { name: 'Hope' }).getAttribute('href')).toBe('#/topics?t=Hope&sermon=1');
  });

  it('shows the year, with a hint, when a sermon has no exact date', async () => {
    current = detail({
      preachedDate: null, year: 2019,
      indexed: { title: 'Hope in Suffering', summary: 'S', preachedDate: null, preachedYear: 2019, preachedLocation: 'OGBC' },
    });
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    expect(screen.getByText('2019 (no exact date)')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByText('Leave empty for 2019, no exact date')).toBeTruthy();
  });

  it('says quietly where the date, location and title came from, leaving out an edited value', async () => {
    current = detail({ preachedSource: { date: 'filename', location: 'folder', year: 'filename', title: 'document' } });
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    expect(screen.getByText('Date from the file name · location from the folder · title from the document')).toBeTruthy();
    cleanup();
    current = detail({ preachedSource: { date: 'filename', location: 'folder', year: 'filename', title: 'document' }, edited: true, editedFields: ['title', 'preached_date'] });
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    expect(screen.getByText('Location from the folder')).toBeTruthy();
    // Indexed before folder layouts: nothing to say
    cleanup();
    current = detail({ preachedSource: null });
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    expect(screen.queryByText(/from the file name|from the folder|from the document/)).toBeNull();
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

  it('chooses topics: remove one, save by id, revert', async () => {
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit topics' }));
    await waitFor(() => expect(api.v2.listTopics).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Save topics' }).hasAttribute('disabled')).toBe(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Remove Hope' }));
    expect(screen.getByRole('button', { name: 'Save topics' }).hasAttribute('disabled')).toBe(false);
    await fireEvent.click(screen.getByRole('button', { name: 'Save topics' }));
    await waitFor(() => expect(api.v2.setSermonTopics).toHaveBeenCalledWith(1, [2]));
    // Saved: the chips show the new choice, marked as edited, with Revert
    expect(await screen.findByRole('link', { name: 'Suffering' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Hope' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
    await waitFor(() => expect(api.v2.revertSermonTopics).toHaveBeenCalledWith(1));
    expect(await screen.findByRole('link', { name: 'Hope' })).toBeTruthy();
  });

  it('refuses to save no topics at all', async () => {
    render(ToastRegion);
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit topics' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove Hope' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove Suffering' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Save topics' }));
    expect(await screen.findByText(/Choose at least one topic/)).toBeTruthy();
    expect(api.v2.setSermonTopics).not.toHaveBeenCalled();
  });

  it('drops a topic choice when applying a vocabulary hands its ids to other topics', async () => {
    render(ToastRegion);
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit topics' }));
    await waitFor(() => expect(api.v2.listTopics).toHaveBeenCalled());
    await fireEvent.click(screen.getByRole('button', { name: 'Remove Hope' }));
    // Apply: id 2 is now "Grief"
    const renumbered = structuredClone((await api.v2.listTopics()).data);
    renumbered.groups[0].topics[1].name = 'Grief';
    api.v2.listTopics.mockResolvedValue({ success: true, data: renumbered });
    invalidate();
    expect(await screen.findByText(/topic list changed under your edit/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save topics' })).toBeNull();
    expect(api.v2.setSermonTopics).not.toHaveBeenCalled();
    api.v2.listTopics.mockReset();
  });

  it('deletes after confirming, and says an existing document would come back', async () => {
    render(ConfirmHost);
    const onclose = vi.fn();
    mount({ onclose });
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/next indexing run adds it back/)).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.v2.deleteSermon).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.v2.deleteSermon).toHaveBeenCalledWith(1));
    await waitFor(() => expect(onclose).toHaveBeenCalled());
  });

  it('says how the document writes a merged location', async () => {
    current = detail({ preachedLocationWritten: 'Oak Grove Baptist Church' });
    mount();
    await screen.findByRole('heading', { name: 'Hope in Suffering' });
    await fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByText(/Written “Oak Grove Baptist Church”, shown under OGBC/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'merged locations' }).getAttribute('href')).toBe('#/settings/locations');
  });

  it('flags a missing document', async () => {
    current = detail({ documentExists: false });
    render(ConfirmHost);
    mount();
    expect(await screen.findByText('The document is missing')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/no longer in the sermon folder/)).toBeTruthy();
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
