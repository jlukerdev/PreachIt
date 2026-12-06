// Choosing the library database file (Settings › Database and the first-run
// setup). Both check the file before anything is saved: an existing file must
// be a Preach It library (main opens it read-only to look), and a "new" file
// that already exists is only used if it is one.

import { bridge, db } from './api';
import { confirm } from './stores/dialogs.svelte';
import { toast } from './stores/toasts.svelte';
import { plural, sentence } from './format';
import type { DatabaseInfo } from './types';

async function inspect(file: string): Promise<DatabaseInfo | null> {
  try {
    return await db.inspectDatabase(file);
  } catch (e) {
    toast.error(`Couldn’t read ${file}: ${(e as Error).message}`);
    return null;
  }
}

/** Why a file can't be used as the library, or null if it can */
export function refusal(info: DatabaseInfo): string | null {
  if (!info.valid) return info.error || 'This file isn’t a Preach It library database';
  if (info.newerThanApp) return 'This library was made by a newer version of Preach It. Update the app to open it.';
  return null;
}

/** Pick an existing library database; resolves with its path, or null */
export async function chooseExistingDatabase(): Promise<string | null> {
  const file = await bridge().selectFile('Open a library database', [
    { name: 'Library database', extensions: ['db', 'sqlite', 'sqlite3'] },
    { name: 'All files', extensions: ['*'] },
  ]);
  if (!file) return null;
  const info = await inspect(file);
  if (!info) return null;
  const problem = refusal(info);
  if (problem) {
    toast.error(problem);
    return null;
  }
  return file;
}

/**
 * Pick where a new library database goes; resolves with its path, or null.
 * A file already there is used as it is (never overwritten), if it is a
 * library and the user agrees.
 */
export async function chooseNewDatabase(defaultFolder?: string): Promise<string | null> {
  const file = await bridge().chooseNewDatabase(defaultFolder);
  if (!file) return null;
  const info = await inspect(file);
  if (!info) return null;
  if (!info.exists) return file;
  const problem = refusal(info);
  if (problem) {
    toast.error(`${sentence(problem)} Choose another name or folder.`);
    return null;
  }
  const ok = await confirm({
    title: 'Use the library that is already there?',
    message: `${file} is already a library database (${plural(info.sermons ?? 0, 'sermon')}). It is opened as it is; nothing in it is replaced.`,
    confirmLabel: 'Use it',
  });
  return ok ? file : null;
}
