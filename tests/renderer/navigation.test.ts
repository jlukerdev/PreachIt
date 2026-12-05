// Router guards (unsaved edits), per-view memory, page shortcut priority,
// toast hold reasons.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/svelte';
import {
  addNavigationGuard,
  hasUnsavedWork,
  navigate,
  route,
  startRouter,
  viewHref,
} from '../../src/Application/App/electron/src/renderer/lib/router.svelte';
import { onShortcut, runShortcut } from '../../src/Application/App/electron/src/renderer/lib/shortcuts';
import { dialogs, settleConfirm } from '../../src/Application/App/electron/src/renderer/lib/stores/dialogs.svelte';
import { holdToast, showToast, toasts, dismissToast } from '../../src/Application/App/electron/src/renderer/lib/stores/toasts.svelte';
import ToastRegion from '../../src/Application/App/electron/src/renderer/lib/components/ToastRegion.svelte';

const tick = () => new Promise((r) => setTimeout(r, 0));

async function answerConfirm(ok: boolean) {
  await waitFor(() => expect(dialogs.current).toBeTruthy());
  settleConfirm(ok);
}

describe('navigation guard', () => {
  beforeEach(async () => {
    startRouter('/overview');
    history.replaceState(null, '', '#/overview');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await tick();
  });

  it('asks before a navigation that would lose edits, and stays on No', async () => {
    let dirty = true;
    const off = addNavigationGuard((next) => dirty && (next === null || next.name === 'sermons'));
    await navigate('/settings');
    await tick();
    expect(route.name).toBe('settings');
    expect(dialogs.current).toBeNull();

    const pending = navigate('/sermons', { query: { id: 4 } });
    await answerConfirm(false);
    expect(await pending).toBe(false);
    expect(route.name).toBe('settings');

    const accepted = navigate('/sermons', { query: { id: 4 } });
    await answerConfirm(true);
    expect(await accepted).toBe(true);
    await tick();
    expect(route.name).toBe('sermons');
    expect(route.query.id).toBe('4');

    expect(hasUnsavedWork()).toBe(true);
    dirty = false;
    expect(hasUnsavedWork()).toBe(false);
    off();
  });

  it('guards links and Back too (hashchange), restoring the old hash on No', async () => {
    const off = addNavigationGuard((next) => next !== null && next.name === 'series');
    location.hash = '#/series/3';
    await answerConfirm(false);
    await tick();
    expect(location.hash).toBe('#/overview');
    expect(route.name).toBe('overview');
    location.hash = '#/series/3';
    await answerConfirm(true);
    await tick();
    expect(route.name).toBe('series');
    off();
  });

  it('remembers where each view was left', async () => {
    await navigate('/sermons', { query: { id: 9 } });
    await tick();
    await navigate('/settings');
    await tick();
    expect(viewHref('sermons', '/sermons')).toBe('#/sermons?id=9');
    // From the view itself, its link goes to its start
    await navigate('/sermons', { query: { id: 9 } });
    await tick();
    expect(viewHref('sermons', '/sermons')).toBe('#/sermons');
  });
});

describe('page shortcuts', () => {
  it('asks higher priority first, then the newest', () => {
    const calls: string[] = [];
    const offPane = onShortcut('escape', () => { calls.push('pane'); return false; }, { priority: 1 });
    const offView = onShortcut('escape', () => { calls.push('view'); });
    expect(runShortcut('escape')).toBe(true);
    expect(calls).toEqual(['pane', 'view']);
    offPane();
    offView();
    expect(runShortcut('escape')).toBe(false);
  });
});

describe('toasts', () => {
  beforeEach(() => {
    cleanup();
    for (const t of [...toasts]) dismissToast(t.id);
  });

  it('stays open while focused, even after the pointer leaves', () => {
    vi.useFakeTimers();
    const id = showToast('Saved', { timeout: 1000 });
    holdToast(id, true, 'focus');
    holdToast(id, true, 'hover');
    holdToast(id, false, 'hover');
    vi.advanceTimersByTime(5000);
    expect(toasts.some((t) => t.id === id)).toBe(true);
    holdToast(id, false, 'focus');
    vi.advanceTimersByTime(1001);
    expect(toasts.some((t) => t.id === id)).toBe(false);
    vi.useRealTimers();
  });

  it('hands focus back when its action button closes it', async () => {
    const origin = document.createElement('button');
    origin.textContent = 'Archive';
    document.body.appendChild(origin);
    origin.focus();
    const run = vi.fn();
    render(ToastRegion);
    showToast('Archived', { action: { label: 'Undo', run } });
    const undo = await screen.findByRole('button', { name: 'Undo' });
    undo.focus();
    await fireEvent.click(undo);
    expect(run).toHaveBeenCalled();
    expect(document.activeElement).toBe(origin);
    origin.remove();
  });
});
