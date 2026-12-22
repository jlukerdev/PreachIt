// What to do at startup about first-run setup (App.svelte):
// - 'complete': a library already opens, so it counts as set up (from before 2.2);
// - 'welcome': no library chosen yet → the setup page, from the default route only;
// - null: leave it. A library folder without its database (one that hasn't
//   synced yet) gets the library views' own state, so setup never starts a
//   second library.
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
