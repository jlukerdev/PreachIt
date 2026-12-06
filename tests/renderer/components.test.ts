// Component behaviour: keyboard paths, ARIA state, safe snippet rendering.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/svelte';
import { tick } from 'svelte';
import TableHarness from './harness/TableHarness.svelte';
import Combobox from '../../src/Application/App/electron/src/renderer/lib/components/Combobox.svelte';
import Switch from '../../src/Application/App/electron/src/renderer/lib/components/Switch.svelte';
import SegmentedControl from '../../src/Application/App/electron/src/renderer/lib/components/SegmentedControl.svelte';
import Highlight from '../../src/Application/App/electron/src/renderer/lib/components/Highlight.svelte';
import ToastRegion from '../../src/Application/App/electron/src/renderer/lib/components/ToastRegion.svelte';
import ConfirmHost from '../../src/Application/App/electron/src/renderer/lib/components/ConfirmHost.svelte';
import KitchenSink from '../../src/Application/App/electron/src/renderer/views/KitchenSink.svelte';
import { toasts, showToast, dismissToast } from '../../src/Application/App/electron/src/renderer/lib/stores/toasts.svelte';
import { confirm } from '../../src/Application/App/electron/src/renderer/lib/stores/dialogs.svelte';

beforeEach(() => {
  cleanup();
  for (const t of [...toasts]) dismissToast(t.id);
});

describe('DataTable', () => {
  it('moves the selection with the keyboard and activates with Enter', async () => {
    const onselect = vi.fn();
    const onactivate = vi.fn();
    const onsort = vi.fn();
    render(TableHarness, { onselect, onactivate, onsort });
    const grid = screen.getByRole('grid', { name: 'Rows' });
    await fireEvent.keyDown(grid, { key: 'ArrowDown' });
    expect(onselect).toHaveBeenLastCalledWith(1, 'keyboard');
    await fireEvent.keyDown(grid, { key: 'ArrowDown' });
    await fireEvent.keyDown(grid, { key: 'End' });
    expect(onselect).toHaveBeenLastCalledWith(3, 'keyboard');
    await fireEvent.keyDown(grid, { key: 'ArrowDown' });
    expect(onselect).toHaveBeenLastCalledWith(3, 'keyboard');
    expect(grid.getAttribute('aria-activedescendant')).toMatch(/row-3$/);
    await fireEvent.keyDown(grid, { key: 'Enter' });
    expect(onactivate).toHaveBeenCalledWith(3);
    await fireEvent.click(screen.getByText('One'));
    expect(onselect).toHaveBeenLastCalledWith(1, 'click');
    expect(screen.getByText('One').closest('tr')?.getAttribute('aria-selected')).toBe('true');
  });

  it('sorts from the header, toggling direction', async () => {
    const onsort = vi.fn();
    render(TableHarness, { onselect: vi.fn(), onactivate: vi.fn(), onsort });
    expect(screen.getByRole('columnheader', { name: /Title/ }).getAttribute('aria-sort')).toBe('ascending');
    await fireEvent.click(screen.getByRole('button', { name: /Title/ }));
    expect(onsort).toHaveBeenCalledWith('title', 'desc');
  });
});

describe('Combobox', () => {
  const options = [
    { value: 'OGBC', label: 'OGBC', count: 224 },
    { value: 'Oak Grove Baptist Church', label: 'Oak Grove Baptist Church', count: 9 },
    { value: 'Camp', label: 'Camp', count: 2 },
  ];

  it('filters as you type and picks with Enter', async () => {
    const onchange = vi.fn();
    render(Combobox, { label: 'Location', options, onchange });
    const input = screen.getByRole('combobox', { name: 'Location' });
    await fireEvent.input(input, { target: { value: 'oak' } });
    expect(screen.getAllByRole('option').map((o) => o.textContent?.trim())).toEqual(['Oak Grove Baptist Church 9']);
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(onchange).toHaveBeenCalledWith('Oak Grove Baptist Church');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('keeps typed text as a custom value when allowed', async () => {
    const onchange = vi.fn();
    render(Combobox, { label: 'Location', options, allowCustom: true, onchange });
    const input = screen.getByRole('combobox');
    await fireEvent.input(input, { target: { value: 'Youth Camp' } });
    expect(screen.getByRole('option', { name: /Use “Youth Camp”/ })).toBeTruthy();
    await fireEvent.blur(input);
    expect(onchange).toHaveBeenCalledWith('Youth Camp');
  });

  it('Enter keeps typed custom text over a partial match, and the arrows still choose one', async () => {
    const onchange = vi.fn();
    render(Combobox, { label: 'Location', options, allowCustom: true, onchange });
    const input = screen.getByRole('combobox');
    await fireEvent.input(input, { target: { value: 'Oak Grove' } });
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(onchange).toHaveBeenLastCalledWith('Oak Grove');
    await fireEvent.input(input, { target: { value: 'Oak Grove' } });
    await fireEvent.keyDown(input, { key: 'ArrowUp' });
    await fireEvent.keyDown(input, { key: 'Enter' });
    expect(onchange).toHaveBeenLastCalledWith('Oak Grove Baptist Church');
  });

  it('Esc closes the list without leaving the field', async () => {
    render(Combobox, { label: 'Location', options });
    const input = screen.getByRole('combobox');
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input.getAttribute('aria-expanded')).toBe('true');
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    await tick();
    expect(event.defaultPrevented).toBe(true);
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('inputs', () => {
  it('Switch is a labelled switch with aria-checked', async () => {
    const onchange = vi.fn();
    render(Switch, { label: 'Archived', onchange });
    const sw = screen.getByRole('switch', { name: 'Archived' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(onchange).toHaveBeenCalledWith(true);
  });

  it('SegmentedControl moves with arrow keys (radiogroup)', async () => {
    const onchange = vi.fn();
    render(SegmentedControl, {
      label: 'Theme',
      value: 'dark',
      options: [
        { value: 'dark', label: 'Dark' },
        { value: 'light', label: 'Light' },
        { value: 'system', label: 'System' },
      ],
      onchange,
    });
    const dark = screen.getByRole('radio', { name: 'Dark' });
    expect(dark.getAttribute('tabindex')).toBe('0');
    expect(screen.getByRole('radio', { name: 'Light' }).getAttribute('tabindex')).toBe('-1');
    await fireEvent.keyDown(dark, { key: 'ArrowLeft' });
    expect(onchange).toHaveBeenCalledWith('system');
  });
});

describe('Highlight', () => {
  it('renders marks as elements and everything else as text', () => {
    const { container } = render(Highlight, {
      html: 'the &lt;img src=x onerror=alert(1)&gt; <mark>suffering</mark> <img src=x>',
    });
    expect(container.querySelectorAll('mark')).toHaveLength(1);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('the <img src=x onerror=alert(1)> suffering <img src=x>');
  });
});

describe('feedback', () => {
  it('toasts announce, run their action and dismiss', async () => {
    render(ToastRegion);
    const undo = vi.fn();
    showToast('Archived “Hope”', { action: { label: 'Undo', run: undo } });
    showToast('It broke', { kind: 'error' });
    await tick();
    expect(screen.getByRole('status').textContent).toContain('Archived “Hope”');
    expect(screen.getByRole('alert').textContent).toContain('It broke');
    await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(undo).toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).not.toContain('Archived');
  });

  it('confirm() resolves from the dialog buttons and from Esc', async () => {
    render(ConfirmHost);
    const yes = confirm({ title: 'Archive?', message: 'Hidden from lists.', confirmLabel: 'Archive' });
    await tick();
    const dialog = screen.getByRole('alertdialog', { name: 'Archive?' });
    expect(dialog.hasAttribute('open')).toBe(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await expect(yes).resolves.toBe(true);

    const no = confirm({ title: 'Reset?', message: 'Sure?' });
    await tick();
    (screen.getByRole('alertdialog') as HTMLDialogElement).close();
    await expect(no).resolves.toBe(false);
  });
});

describe('kitchen sink', () => {
  it('renders every component in both themes', () => {
    const { container } = render(KitchenSink);
    expect(container.querySelector('[data-theme="dark"]')).toBeTruthy();
    expect(container.querySelector('[data-theme="light"]')).toBeTruthy();
    expect(container.querySelectorAll('[role="grid"]')).toHaveLength(2);
  });
});
