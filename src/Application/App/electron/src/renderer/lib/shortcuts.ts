// Page-level keyboard shortcuts. The app's keydown handler (App.svelte)
// owns global keys (⌘K, ⌘ digits, ⌘[ ⌘], ⌘/); actions that depend on the page
// (focus its filter, open its sermon, close its pane) are routed here to
// whichever handler the active view registered. Handlers with a higher
// priority are asked first (a detail pane's Esc before its view's), then the
// newest; a handler returns false to pass the key on.

export type ShortcutAction = 'focus-filter' | 'open-document' | 'escape' | 'focus-search';

type Handler = () => boolean | void;

type Entry = { action: ShortcutAction; handler: Handler; priority: number };
const handlers: Entry[] = [];

/** Register a handler; returns the function that removes it ($effect cleanup) */
export function onShortcut(action: ShortcutAction, handler: Handler, options: { priority?: number } = {}): () => void {
  const entry: Entry = { action, handler, priority: options.priority ?? 0 };
  handlers.push(entry);
  return () => {
    const index = handlers.indexOf(entry);
    if (index >= 0) handlers.splice(index, 1);
  };
}

/** Run the newest handler for `action` that takes it; true if one did */
export function runShortcut(action: ShortcutAction): boolean {
  const candidates = handlers
    .map((entry, order) => ({ entry, order }))
    .filter(({ entry }) => entry.action === action)
    .sort((a, b) => b.entry.priority - a.entry.priority || b.order - a.order);
  for (const { entry } of candidates) {
    if (entry.handler() !== false) return true;
  }
  return false;
}

/** Whether the event's target is a text field (keys like Esc belong to it) */
export function inTextField(event: Event): boolean {
  const target = event.target as HTMLElement | null;
  if (!target) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color'].includes(target.type);
  }
  return false;
}
