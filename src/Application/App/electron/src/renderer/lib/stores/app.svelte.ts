// App-wide state: settings, app info, and the open database's status.
// `dataVersion` goes up whenever the data may have changed (another
// database, indexing, an upgrade, an edit): views re-query when it does.

import { bridge, db } from '../api';
import type { AppConfig, AppInfo, ConfigChanges, LibraryInfo, SchemaStatus } from '../types';
import { toast } from './toasts.svelte';

export const app = $state({
  ready: false,
  /** the app couldn't start (settings or app info unreadable) */
  initError: null as string | null,
  /** the open database's status couldn't be read */
  databaseError: null as string | null,
  config: null as AppConfig | null,
  info: null as AppInfo | null,
  /** the library folder, and whether it is there (null: not known) */
  library: null as LibraryInfo | null,
  connected: false,
  schema: null as SchemaStatus | null,
  lastIndexed: null as string | null,
  dataVersion: 0,
});

/** Whether the query layer can run against the open database */
export function canQuery(): boolean {
  return app.connected && !!app.schema && !app.schema.needsUpgrade;
}

export function invalidate() {
  app.dataVersion++;
}

export async function refreshDatabaseState() {
  const api = bridge();
  try {
    // First: main opens a database that has synced in since
    app.library = await db.libraryStatus();
    if (app.library.inboxRecreated) toast.warning('Your library’s Inbox folder was missing, so it was made again.');
    app.connected = await api.database.isConnected();
    app.schema = app.connected ? await db.schemaStatus() : null;
    app.lastIndexed = app.connected && app.schema && !app.schema.needsUpgrade ? await db.lastIndexed() : null;
    app.databaseError = null;
  } catch (error) {
    console.error('Could not read the database status', error);
    // Unknown, not "no database": LibraryState shows databaseError with Try again
    app.connected = false;
    app.schema = null;
    app.databaseError = (error as Error).message;
  }
}

let unsubscribe: (() => void) | null = null;

/** Read the database status again and re-run every view's loads (Try again) */
export async function retryDatabase() {
  await refreshDatabaseState();
  invalidate();
}

export async function initApp() {
  const api = bridge();
  try {
    const [config, info] = await Promise.all([api.getConfig(), api.getAppInfo()]);
    app.config = config;
    app.info = info;
    app.initError = null;
  } catch (error) {
    console.error('Could not start', error);
    app.initError = (error as Error).message;
    return;
  }
  await refreshDatabaseState();
  unsubscribe?.();
  unsubscribe = api.onDatabaseChanged(async () => {
    await refreshDatabaseState();
    invalidate();
  });
  app.ready = true;
}

/** Save some settings; resolves with the saved config (throws on failure) */
export async function updateConfig(changes: ConfigChanges): Promise<AppConfig> {
  const result = await bridge().updateConfig(changes);
  if (!result.success) throw new Error(result.error);
  app.config = result.data;
  return result.data;
}

/** Another library was opened: its settings, as main saved them */
export async function adoptConfig(config: AppConfig): Promise<void> {
  app.config = config;
  await retryDatabase();
}

/** Read the saved settings again (main changed them: the chat said it was turned off) */
export async function reloadConfig(): Promise<void> {
  try {
    app.config = await bridge().getConfig();
  } catch (error) {
    console.error('Could not read the settings', error);
  }
}
