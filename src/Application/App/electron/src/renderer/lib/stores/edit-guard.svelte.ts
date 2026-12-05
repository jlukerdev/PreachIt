// Unsaved sermon edits. A detail pane reports `dirty` (bindable) to the view
// that shows it; before that view replaces or closes the pane it asks
// confirmDiscard(dirty).

import { confirm } from './dialogs.svelte';

/** true when there is nothing to lose, or the user agrees to discard it */
export async function confirmDiscard(dirty: boolean): Promise<boolean> {
  if (!dirty) return true;
  return confirm({
    title: 'Discard your changes?',
    message: 'The sermon you are editing has unsaved changes.',
    confirmLabel: 'Discard',
    cancelLabel: 'Keep editing',
    danger: true,
  });
}
