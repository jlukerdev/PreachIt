// The sidebar's destinations, in order, with their ⌘ digits. Ask is listed
// second, under Overview, only while the chat is available (mainNav); it
// keeps ⌘7 so the other pages' shortcuts don't move when it comes and goes.
import type { IconComponent } from './icons';
import type { AppConfig } from './types';
import { chatStatus } from './chat';
import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
import Search from '@lucide/svelte/icons/search';
import BookOpen from '@lucide/svelte/icons/book-open';
import Tags from '@lucide/svelte/icons/tags';
import FileText from '@lucide/svelte/icons/file-text';
import Library from '@lucide/svelte/icons/library';
import RefreshCw from '@lucide/svelte/icons/refresh-cw';
import Settings from '@lucide/svelte/icons/settings';
import MessagesSquare from '@lucide/svelte/icons/messages-square';

export interface NavItem {
  name: string;
  label: string;
  path: string;
  icon: IconComponent;
  /** digit for the ⌘/Ctrl shortcut */
  shortcut?: string;
}

export const MAIN_NAV: NavItem[] = [
  { name: 'overview', label: 'Overview', path: '/overview', icon: LayoutDashboard, shortcut: '1' },
  { name: 'search', label: 'Search', path: '/search', icon: Search, shortcut: '2' },
  { name: 'scriptures', label: 'Scriptures', path: '/scriptures', icon: BookOpen, shortcut: '3' },
  { name: 'topics', label: 'Topics', path: '/topics', icon: Tags, shortcut: '4' },
  { name: 'sermons', label: 'Sermons', path: '/sermons', icon: FileText, shortcut: '5' },
  { name: 'series', label: 'Series', path: '/series', icon: Library, shortcut: '6' },
];

/** Ask your library: in the sidebar, ⌘7 and the palette only while the chat is available */
export const ASK_NAV: NavItem = { name: 'ask', label: 'Ask', path: '/ask', icon: MessagesSquare, shortcut: '7' };

/** The sidebar's main items for this config: MAIN_NAV, with Ask under Overview when the chat is available */
export function mainNav(config: AppConfig | null | undefined): NavItem[] {
  return chatStatus(config).available ? [MAIN_NAV[0], ASK_NAV, ...MAIN_NAV.slice(1)] : MAIN_NAV;
}

export const FOOTER_NAV: NavItem[] = [
  { name: 'indexing', label: 'Indexing', path: '/indexing', icon: RefreshCw },
  { name: 'settings', label: 'Settings', path: '/settings', icon: Settings },
];
