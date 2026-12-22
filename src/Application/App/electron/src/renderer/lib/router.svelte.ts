// Hash router with real browser history: every view change is a history
// entry, so Back/Forward (⌘[ ⌘], mouse buttons, swipes) work everywhere.
// Routes look like #/sermons?id=12 or #/series/4?sermon=31.

import { confirmDiscard } from './stores/edit-guard.svelte';

export interface Route {
  /** first path segment: 'sermons', 'series', … ('' for the root) */
  name: string;
  /** remaining path segments (#/series/4 → ['4']) */
  params: string[];
  query: Record<string, string>;
  /** the full hash path, '/series/4' */
  path: string;
}

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, '') || '/';
  const [pathPart, queryPart = ''] = raw.split('?');
  const segments = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  const query: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(queryPart)) query[key] = value;
  return {
    name: segments[0] ?? '',
    params: segments.slice(1),
    query,
    path: '/' + segments.map(encodeURIComponent).join('/'),
  };
}

export function href(path: string, query: Record<string, string | number | null | undefined> = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== null && value !== undefined && value !== '') params.set(key, String(value));
  }
  const qs = params.toString();
  return `#${path}${qs ? `?${qs}` : ''}`;
}

export const route: Route = $state(parseHash(typeof location === 'undefined' ? '' : location.hash));

/** The last hash seen for each view, so going back to a view restores it */
const lastHash: Record<string, string> = $state({});

function sync() {
  Object.assign(route, parseHash(location.hash));
  if (route.name) lastHash[route.name] = location.hash;
  current = location.hash;
}

/**
 * Where a sidebar link (or its ⌘ digit) for a view goes: back to where that view
 * was left; from the view itself, to its start (the series list, say).
 */
export function viewHref(name: string, path: string): string {
  if (route.name === name) return href(path);
  return lastHash[name] ?? href(path);
}

// ---- Unsaved work
// A view holding unsaved edits registers a guard: given the route about to
// be shown (null: the whole page is going away), it says whether that would
// throw the edits away. Navigation then asks the user first, whether it
// comes from navigate(), a link, or Back/Forward.

type Guard = (next: Route | null) => boolean;
const guards = new Set<Guard>();

export function addNavigationGuard(guard: Guard): () => void {
  guards.add(guard);
  return () => guards.delete(guard);
}

// The setup page (#/welcome) replaces the whole shell, unmounting every view:
// for the guards that is the page going away
const wouldLoseWork = (next: Route | null) => {
  const target = next?.name === 'welcome' ? null : next;
  return [...guards].some((guard) => guard(target));
};

/** Whether leaving the page now (reload, switching interface) loses edits */
export const hasUnsavedWork = () => wouldLoseWork(null);

/** Asks before discarding; true when nothing is lost or the user agrees */
export async function confirmLeave(next: Route | null): Promise<boolean> {
  if (!wouldLoseWork(next)) return true;
  return confirmDiscard(true);
}

let current = '';
// A hash navigate() has already cleared with the guards
let approved: string | null = null;

async function onHashChange() {
  const target = location.hash;
  if (target === approved) {
    approved = null;
    sync();
    return;
  }
  const next = parseHash(target);
  if (wouldLoseWork(next)) {
    // Show the old route while asking; on Yes, go on to the new one
    const previous = current;
    history.replaceState(null, '', previous);
    if (!(await confirmDiscard(true))) return;
    history.replaceState(null, '', target);
  }
  sync();
}

let started = false;
export function startRouter(defaultPath = '/overview') {
  if (started) return;
  started = true;
  window.addEventListener('hashchange', () => void onHashChange());
  if (!location.hash || location.hash === '#' || location.hash === '#/') {
    history.replaceState(null, '', href(defaultPath));
  }
  sync();
}

/**
 * Go to a path. `replace` swaps the current history entry instead of adding
 * one: for state that shouldn't fill Back with steps (e.g. ↑/↓ through a list).
 * Resolves false when the user chose to keep unsaved edits instead.
 */
export async function navigate(
  path: string,
  options: { query?: Record<string, string | number | null | undefined>; replace?: boolean } = {},
): Promise<boolean> {
  const target = href(path, options.query);
  if (target === location.hash) return true;
  if (!(await confirmLeave(parseHash(target)))) return false;
  if (options.replace) {
    history.replaceState(null, '', target);
    sync();
  } else {
    approved = target;
    location.hash = target;
  }
  return true;
}

/** Go to a hash as given (a remembered one, from viewHref) */
export function navigateHash(hash: string): Promise<boolean> {
  const next = parseHash(hash);
  return navigate(next.path, { query: next.query });
}

/** Change some query values on the current route */
export function setQuery(
  changes: Record<string, string | number | null | undefined>,
  options: { replace?: boolean } = {},
): Promise<boolean> {
  return navigate(route.path, { query: { ...route.query, ...changes }, replace: options.replace });
}

export const back = () => history.back();
export const forward = () => history.forward();
