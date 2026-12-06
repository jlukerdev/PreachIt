// What to do at startup about first-run setup (App.svelte):
// - 'complete': a library already opens, so it counts as set up (from before 2.2);
// - 'welcome': nothing chosen yet (no sermon folder, no database) → the setup page,
//   from the default route only;
// - null: leave it. A sermon folder without a database (a synced database not
//   there yet, or setup left halfway) gets the library views' "No library
//   database yet" state, so setup never starts a second library.
import type { AppConfig } from './types';

export function firstRunAction(
  config: Pick<AppConfig, 'setupComplete' | 'sermonFolder'> | null,
  connected: boolean,
  routeName: string,
): 'complete' | 'welcome' | null {
  if (!config || config.setupComplete) return null;
  if (connected) return 'complete';
  if (!config.sermonFolder && (routeName === '' || routeName === 'overview')) return 'welcome';
  return null;
}
