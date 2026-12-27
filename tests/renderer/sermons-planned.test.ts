// The Sermons table's Preached / Planned menu.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import Sermons from '../../src/Application/App/electron/src/renderer/views/Sermons.svelte';
import { app } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { startRouter } from '../../src/Application/App/electron/src/renderer/lib/router.svelte';
import { ipcLike } from './helpers';

const row = (id: number, date: string, planned: boolean) => ({
  id, title: `Sermon ${id}`, filename: `s${id}.docx`, preachedDate: date, year: Number(date.slice(0, 4)), preachedLocation: null,
  seriesId: null, seriesName: null, seriesOrder: null, archived: false, planned, edited: true, editedFields: [],
  mainTexts: [], topics: [], bookIds: [],
});
let rows = [row(1, '2024-01-07', false), row(2, '2099-01-04', true)];
const ok = (data: unknown) => ({ success: true, data });

beforeEach(() => {
  cleanup();
  rows = [row(1, '2024-01-07', false), row(2, '2099-01-04', true)];
  const api = { v2: { listSermons: vi.fn(async () => ok(rows)), scriptureBooks: vi.fn(async () => ok([])) } };
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  Object.assign(app, {
    ready: true, initError: null, databaseError: null, library: null, connected: true, info: { platform: 'darwin' },
    schema: { version: 9, required: 9, needsUpgrade: false, newerThanApp: false },
    config: { sermonFolder: '/s', databaseLocation: '/s/x.db', setupComplete: true },
  });
  startRouter('/overview');
});

async function open(hash: string) {
  history.replaceState(null, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  render(Sermons, { active: true });
}

describe('the Preached / Planned menu', () => {
  it('takes a link’s choice, and the rows carry no Planned or Edited label', async () => {
    await open('#/sermons?when=planned');
    expect(await screen.findByText('Sermon 2')).toBeTruthy();
    expect(screen.queryByText('Sermon 1')).toBeNull();
    const cells = screen.getByText('Sermon 2').closest('tr, [role="row"]')!;
    expect(cells.textContent).not.toMatch(/Planned|Edited/);
    expect((screen.getByLabelText('Preached or planned') as HTMLSelectElement).value).toBe('planned');
  });

  it('keeps the chosen year in view when it has no sermons left', async () => {
    await open('#/sermons?year=2099');
    await screen.findByText('Sermon 2');
    await fireEvent.change(screen.getByLabelText('Preached or planned'), { target: { value: 'preached' } });
    const year = screen.getByLabelText('Year') as HTMLSelectElement;
    expect([year.value, year.selectedOptions[0].textContent?.trim()]).toEqual(['2099', '2099 (0)']);
    await fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(await screen.findByText('Sermon 1')).toBeTruthy();
  });

  it('isn’t there when nothing is planned', async () => {
    rows = [row(1, '2024-01-07', false)];
    await open('#/sermons');
    await screen.findByText('Sermon 1');
    expect(screen.queryByLabelText('Preached or planned')).toBeNull();
  });
});
