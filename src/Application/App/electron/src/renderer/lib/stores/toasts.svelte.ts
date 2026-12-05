// Toast notifications (replace every alert()). One region renders them
// (components/ToastRegion.svelte); announced politely, errors assertively.

export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface ToastAction {
  label: string;
  run: () => void | Promise<void>;
}

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  action?: ToastAction;
  /** ms before it closes by itself; 0 = stays until dismissed */
  timeout: number;
}

export const toasts: Toast[] = $state([]);
let nextId = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
// Why each toast is held open: hovered, focused, or both
const holds = new Map<number, Set<HoldReason>>();
// What had focus when each toast appeared, to go back to from its buttons
const origins = new Map<number, HTMLElement | null>();

export type HoldReason = 'hover' | 'focus';

export function dismissToast(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  holds.delete(id);
  origins.delete(id);
  const index = toasts.findIndex((t) => t.id === id);
  if (index >= 0) toasts.splice(index, 1);
}

/** Pause/resume auto-close; it resumes once neither hovered nor focused */
export function holdToast(id: number, hold: boolean, reason: HoldReason = 'hover') {
  const reasons = holds.get(id) ?? new Set<HoldReason>();
  if (hold) reasons.add(reason);
  else reasons.delete(reason);
  holds.set(id, reasons);
  clearTimeout(timers.get(id));
  timers.delete(id);
  const toast = toasts.find((t) => t.id === id);
  if (reasons.size === 0 && toast && toast.timeout > 0) {
    timers.set(id, setTimeout(() => dismissToast(id), toast.timeout));
  }
}

/**
 * Where focus goes when a focused toast closes: back to what had focus
 * when it appeared, else the visible view's heading
 */
export function toastFocusTarget(id: number): HTMLElement | null {
  const origin = origins.get(id);
  if (origin?.isConnected && !origin.hasAttribute('disabled')) return origin;
  const heading = document.querySelector<HTMLElement>('[data-view]:not([hidden]) h1');
  if (heading) heading.tabIndex = -1;
  return heading;
}

export function showToast(
  message: string,
  options: { kind?: ToastKind; action?: ToastAction; timeout?: number } = {},
): number {
  const kind = options.kind ?? 'info';
  const timeout = options.timeout ?? (options.action ? 8000 : kind === 'error' ? 0 : 4000);
  const id = nextId++;
  toasts.push({ id, kind, message, action: options.action, timeout });
  origins.set(id, typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null));
  // At most 4 on screen
  while (toasts.length > 4) dismissToast(toasts[0].id);
  holdToast(id, false);
  return id;
}

export const toast = {
  info: (message: string, action?: ToastAction) => showToast(message, { kind: 'info', action }),
  success: (message: string, action?: ToastAction) => showToast(message, { kind: 'success', action }),
  warning: (message: string) => showToast(message, { kind: 'warning', timeout: 6000 }),
  error: (message: string) => showToast(message, { kind: 'error' }),
};
