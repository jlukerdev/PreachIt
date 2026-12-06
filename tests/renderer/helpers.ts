// Paths shared by the renderer tests.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const APP = path.join(REPO, 'src/Application/App/electron');
export const RENDERER = path.join(APP, 'src/renderer');

/**
 * Wraps a stubbed `window.electronAPI` so each call structured-clones its
 * arguments the way Electron's IPC does: a $state proxy passed to the bridge
 * throws "could not be cloned" here as it does in the app. The stub's own
 * functions (and their vi.fn records) are called with the clones.
 */
export function ipcLike<T extends object>(api: T): T {
  const wrap = (value: unknown): unknown => {
    if (typeof value === 'function') {
      return (...args: unknown[]) => (value as (...a: unknown[]) => unknown)(...args.map((a) => (typeof a === 'function' ? a : structuredClone(a))));
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wrap(v)]));
    }
    return value;
  };
  return wrap(api) as T;
}
