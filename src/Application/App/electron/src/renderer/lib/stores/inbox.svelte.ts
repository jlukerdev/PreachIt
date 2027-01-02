// What waits in the library's Inbox, and the sermons filed a moment ago that
// the indexer still has to read. Lives for the app's lifetime: the sidebar
// counts the entries whichever view is showing.

import { db, inboxApi, templateApi } from '../api';
import { hasInbox } from '../nav';
import type { AppConfig, InboxEntry, InboxFiled, InboxRequest } from '../types';
import { app, invalidate } from './app.svelte';
import { indexer, startIndexing } from './indexer.svelte';
import { toast, toasts } from './toasts.svelte';

export const inbox = $state({
  entries: [] as InboxEntry[],
  /** it has been read at least once */
  loaded: false,
  error: null as string | null,
  /** there is a Set Aside folder */
  aside: false,
  /** a start, a filing, a setting aside or an undo is under way */
  filing: false,
  /** sermons filed that the indexer is still to read, by id: one can be moved meanwhile */
  waiting: [] as number[],
  /** the library folder they were filed in: only there are they read */
  waitingIn: null as string | null,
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
    Object.assign(inbox, { entries: [], loaded: false, error: null, aside: false });
    return;
  }
  // A half-done move would show as something else
  if (inbox.filing) return;
  try {
    const { entries, aside } = await inboxApi.list();
    if (mine !== request) return latest;
    Object.assign(inbox, { entries, loaded: true, error: null, aside });
  } catch (error) {
    if (mine !== request) return latest;
    inbox.error = (error as Error).message;
  }
}

/** How long after the last filing the indexer reads what was filed: longer than Undo is offered, and time to file the next */
export const READ_AFTER_MS = 10_000;
/** How long until it looks again when it can't yet */
const RETRY_MS = 2_000;
let timer: ReturnType<typeof setTimeout> | undefined;
// The toasts that offer Undo: one stays open while it is hovered or focused
const offers = new Set<number>();
const undoOffered = () => toasts.some((t) => offers.has(t.id));

function readSoon(after = READ_AFTER_MS) {
  clearTimeout(timer);
  timer = setTimeout(() => void readFiled(), after);
}

async function readFiled() {
  if (!inbox.waiting.length) return;
  if (indexer.running || inbox.filing || undoOffered()) {
    readSoon(RETRY_MS);
    return;
  }
  offers.clear();
  const ids = inbox.waiting;
  inbox.waiting = [];
  // If it can't start, they stay "not analyzed yet" for the next run
  if (app.library?.folder !== inbox.waitingIn) return;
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

/** Make a new document in the Inbox from the template, which opens in Word. Throws why not. */
export async function startSermon(title: string): Promise<void> {
  const { name, problem } = await change(() => inboxApi.start(title));
  if (problem) toast.warning(`“${name}” is in the Inbox, but couldn’t be opened: ${problem}`);
  else toast.success(`“${name}” is in the Inbox and opening in Word`);
}

const saved = (config: AppConfig | null) => {
  if (config) app.config = config;
  return config !== null;
};
/** Choose the template new sermons start from, in a dialog. Whether one was chosen; throws why it can't be used. */
export const chooseTemplate = async () => saved(await templateApi.choose());
export const clearTemplate = async () => void saved(await templateApi.clear());

/** File an entry, offer Undo, and have the indexer read it. Throws why not. */
export async function fileSermon(form: InboxRequest): Promise<InboxFiled> {
  const filed = await change(() => inboxApi.file(form));
  if (inbox.waitingIn !== app.library?.folder) inbox.waiting = [];
  inbox.waitingIn = app.library?.folder ?? null;
  inbox.waiting.push(filed.sermonId);
  readSoon();
  offers.add(toast.success(`Filed “${filed.title}” in ${filed.document.slice(0, filed.document.lastIndexOf('/'))}. Indexing starts in a few seconds.`, {
    label: 'Undo',
    run: () => undoFiling(filed),
  }));
  return filed;
}

/** Move an entry to the Set Aside folder, and offer Undo. Throws why not. */
export async function setAside(entry: InboxEntry): Promise<void> {
  const { undoId } = await change(() => inboxApi.aside(entry.id));
  offers.add(toast.success(`Set aside “${entry.name}”`, { label: 'Undo', run: async () => void (await takeBack(undoId, entry.name)) }));
}

async function undoFiling(filed: InboxFiled): Promise<void> {
  if (await takeBack(filed.undoId, filed.title)) inbox.waiting = inbox.waiting.filter((id) => id !== filed.sermonId);
}

/** Whether it is back in the Inbox */
async function takeBack(undoId: string, name: string): Promise<boolean> {
  try {
    await change(() => inboxApi.undo(undoId));
    toast.info(`“${name}” is back in the Inbox`);
    return true;
  } catch (error) {
    toast.error(`Could not undo: ${(error as Error).message}`);
    return false;
  }
}
