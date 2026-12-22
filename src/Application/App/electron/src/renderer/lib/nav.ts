// The sidebar's destinations, in order, with their ⌘ digits. Ask is listed
// second, under Overview, only while the chat is available (mainNav); it
// keeps ⌘7 so the other pages' shortcuts don't move when it comes and goes.
// Inbox (⌘8) is there for a library whose files Preach It keeps.
import type { IconComponent } from './icons';
import type { AppConfig, LibraryInfo } from './types';
import { chatStatus } from './chat';
import Inbox from '@lucide/svelte/icons/inbox';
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

/** Sermons waiting to be filed: only in a managed library */
export const INBOX_NAV: NavItem = { name: 'inbox', label: 'Inbox', path: '/inbox', icon: Inbox, shortcut: '8' };

/** Whether the open library has an inbox */
export const hasInbox = (library: LibraryInfo | null | undefined) => library?.kind === 'managed';

/** The sidebar's main items: MAIN_NAV, with Ask (when the chat is available) and Inbox (in a managed library) under Overview */
export function mainNav(config: AppConfig | null | undefined, library?: LibraryInfo | null): NavItem[] {
  return [
    MAIN_NAV[0],
    ...(chatStatus(config).available ? [ASK_NAV] : []),
    ...(hasInbox(library) ? [INBOX_NAV] : []),
    ...MAIN_NAV.slice(1),
  ];
}

export const FOOTER_NAV: NavItem[] = [
  { name: 'indexing', label: 'Indexing', path: '/indexing', icon: RefreshCw },
  { name: 'settings', label: 'Settings', path: '/settings', icon: Settings },
];
