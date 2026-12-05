// The sidebar's destinations, in order; ⌘1–⌘6 follow this order.
import type { IconComponent } from './icons';
import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
import Search from '@lucide/svelte/icons/search';
import BookOpen from '@lucide/svelte/icons/book-open';
import Tags from '@lucide/svelte/icons/tags';
import FileText from '@lucide/svelte/icons/file-text';
import Library from '@lucide/svelte/icons/library';
import RefreshCw from '@lucide/svelte/icons/refresh-cw';
import Settings from '@lucide/svelte/icons/settings';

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

export const FOOTER_NAV: NavItem[] = [
  { name: 'indexing', label: 'Indexing', path: '/indexing', icon: RefreshCw },
  { name: 'settings', label: 'Settings', path: '/settings', icon: Settings },
];
