// Reorganizing an older library (views/Organize.svelte): where it is, kept by
// the main process, so it can be left and come back to.

import { bridge, migrationApi } from '../api';
import type { MigrationStatus } from '../types';
import { navigate } from '../router.svelte';
import { sentence } from '../format';
import { reloadConfig, retryDatabase } from './app.svelte';
import { toast } from './toasts.svelte';

export const migration = $state({
  status: null as MigrationStatus | null,
  /** the old library is being looked at, before the first step */
  starting: false,
});

let subscribed = false;

export async function initMigration() {
  if (subscribed) return;
  subscribed = true;
  bridge().onMigrationChanged((status) => {
    const finished = status?.step === 'done' && migration.status?.step === 'copy';
    migration.status = status;
    // Another library is open now
    if (finished) void reloadConfig().then(retryDatabase);
  });
  migration.status = await migrationApi.status();
}

/** Begin with a folder the user chose, or (none) the open older library, and go to the first step */
export async function organizeFolder(folder?: string): Promise<void> {
  if (migration.starting) return;
  migration.starting = true;
  try {
    // One that is done only waits to be put away
    if (migration.status?.step === 'done') await migrationApi.discard();
    migration.status = await migrationApi.begin(folder);
    void navigate('/organize');
  } catch (e) {
    toast.error(`Couldn’t start: ${sentence((e as Error).message)}`);
  } finally {
    migration.starting = false;
  }
}
