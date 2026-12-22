// The sidebar's destinations, in order. Inbox comes first, for a library whose
// files Preach It keeps; Ask is under Overview while the chat is available.
// The ⌘ digits count down the sidebar as it is (mainNav), so they move up
// when one of those two isn't there.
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
  /** digit for the ⌘/Ctrl shortcut: its place in the sidebar (mainNav) */
  shortcut?: string;
}

export const MAIN_NAV: NavItem[] = [
  { name: 'overview', label: 'Overview', path: '/overview', icon: LayoutDashboard },
  { name: 'search', label: 'Search', path: '/search', icon: Search },
  { name: 'scriptures', label: 'Scriptures', path: '/scriptures', icon: BookOpen },
  { name: 'topics', label: 'Topics', path: '/topics', icon: Tags },
  { name: 'sermons', label: 'Sermons', path: '/sermons', icon: FileText },
  { name: 'series', label: 'Series', path: '/series', icon: Library },
];

/** Ask your library: in the sidebar and the palette only while the chat is available */
export const ASK_NAV: NavItem = { name: 'ask', label: 'Ask', path: '/ask', icon: MessagesSquare };

/** Sermons waiting to be filed: only in a managed library */
export const INBOX_NAV: NavItem = { name: 'inbox', label: 'Inbox', path: '/inbox', icon: Inbox };

/** Whether the open library has an inbox */
export const hasInbox = (library: LibraryInfo | null | undefined) => library?.kind === 'managed';

/** The sidebar's main items: Inbox (in a managed library), then MAIN_NAV, with Ask (when the chat is available) under Overview. Each has its place as its shortcut */
export function mainNav(config: AppConfig | null | undefined, library?: LibraryInfo | null): NavItem[] {
  return [
    ...(hasInbox(library) ? [INBOX_NAV] : []),
    MAIN_NAV[0],
    ...(chatStatus(config).available ? [ASK_NAV] : []),
    ...MAIN_NAV.slice(1),
  ].map((item, index) => ({ ...item, shortcut: String(index + 1) }));
}

export const FOOTER_NAV: NavItem[] = [
  { name: 'indexing', label: 'Indexing', path: '/indexing', icon: RefreshCw },
  { name: 'settings', label: 'Settings', path: '/settings', icon: Settings },
];
