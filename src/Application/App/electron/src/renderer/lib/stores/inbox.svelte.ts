// What waits in the library's Inbox, and the sermons filed a moment ago that
// the indexer still has to read. Lives for the app's lifetime: the sidebar
// counts the entries whichever view is showing.

import { db, inboxApi } from '../api';
import { hasInbox } from '../nav';
import type { InboxEntry, InboxFiled, InboxRequest } from '../types';
import { app, invalidate } from './app.svelte';
import { indexer, startIndexing } from './indexer.svelte';
import { toast, toasts } from './toasts.svelte';

export const inbox = $state({
  entries: [] as InboxEntry[],
  /** it has been read at least once */
  loaded: false,
  error: null as string | null,
  /** a filing or an undo is under way */
  filing: false,
});

let request = 0;
let latest: Promise<void> = Promise.resolve();

/** Read the inbox again. Resolves when the list is up to date, also if a later call does that */
export function refreshInbox(): Promise<void> {
  latest = read(++request);
  return latest;
}

async function read(mine: number): Promise<void> {
  if (!hasInbox(app.library) || app.library?.problem || !app.connected) {
    Object.assign(inbox, { entries: [], loaded: false, error: null });
    return;
  }
  // A half-done move would show as something else
  if (inbox.filing) return;
  try {
    const { entries } = await inboxApi.list();
    if (mine !== request) return latest;
    Object.assign(inbox, { entries, loaded: true, error: null });
  } catch (error) {
    if (mine !== request) return latest;
    inbox.error = (error as Error).message;
  }
}

/** How long after the last filing the indexer reads what was filed: longer than Undo is offered, and time to file the next */
export const READ_AFTER_MS = 10_000;
/** How long until it looks again when it can't yet */
const RETRY_MS = 2_000;
let waiting: number[] = []; // ids: one can be moved meanwhile
let waitingIn: string | null = null; // the library they were filed in
let timer: ReturnType<typeof setTimeout> | undefined;
// The toasts that offer Undo: one stays open while it is hovered or focused
const offers = new Set<number>();
const undoOffered = () => toasts.some((t) => offers.has(t.id));

function readSoon(after = READ_AFTER_MS) {
  clearTimeout(timer);
  timer = setTimeout(() => void readFiled(), after);
}

async function readFiled() {
  if (!waiting.length) return;
  if (indexer.running || inbox.filing || undoOffered()) {
    readSoon(RETRY_MS);
    return;
  }
  offers.clear();
  const ids = waiting;
  waiting = [];
  // If it can't start, they stay "not analyzed yet" for the next run
  if (app.library?.folder !== waitingIn) return;
  const details = await Promise.all(ids.map((id) => db.sermonDetail(id).catch(() => null)));
  const documents = details.flatMap((detail) => (detail ? [detail.filepath] : []));
  if (documents.length) await startIndexing('normal', { onlyDocuments: documents });
}

async function change<T>(action: () => Promise<T>): Promise<T> {
  inbox.filing = true;
  try {
    return await action();
  } finally {
    inbox.filing = false;
    invalidate();
    await refreshInbox();
  }
}

/** File an entry, offer Undo, and have the indexer read it. Throws why not. */
export async function fileSermon(form: InboxRequest): Promise<InboxFiled> {
  const filed = await change(() => inboxApi.file(form));
  if (waitingIn !== app.library?.folder) waiting = [];
  waitingIn = app.library?.folder ?? null;
  waiting.push(filed.sermonId);
  readSoon();
  offers.add(toast.success(`Filed “${filed.title}” in ${filed.document.slice(0, filed.document.lastIndexOf('/'))}`, {
    label: 'Undo',
    run: () => undoFiling(filed),
  }));
  return filed;
}

async function undoFiling(filed: InboxFiled): Promise<void> {
  try {
    await change(() => inboxApi.undo(filed.undoId));
    waiting = waiting.filter((id) => id !== filed.sermonId);
    toast.info(`“${filed.title}” is back in the Inbox`);
  } catch (error) {
    toast.error(`Could not undo: ${(error as Error).message}`);
  }
}
