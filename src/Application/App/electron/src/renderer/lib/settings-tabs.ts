// Settings' pages: #/settings/<tab> for the three tabs (#/settings alone is
// General), #/settings/<subpage> for the library's own pages (topics,
// locations, layout), which belong to the Library tab.

export type SettingsTab = 'general' | 'library' | 'ai';
export type SettingsSubpage = 'topics' | 'locations' | 'layout';

export const SETTINGS_TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'library', label: 'Library' },
  { id: 'ai', label: 'AI' },
];

const SUBPAGES: SettingsSubpage[] = ['topics', 'locations', 'layout'];

/** What #/settings/<segment> shows; an unknown segment is the General tab */
export function settingsPage(
  segment: string | undefined,
): { kind: 'tab'; name: SettingsTab } | { kind: 'subpage'; name: SettingsSubpage } {
  if (SUBPAGES.includes(segment as SettingsSubpage)) return { kind: 'subpage', name: segment as SettingsSubpage };
  const tab = SETTINGS_TABS.find((t) => t.id === segment);
  return { kind: 'tab', name: tab ? tab.id : 'general' };
}
