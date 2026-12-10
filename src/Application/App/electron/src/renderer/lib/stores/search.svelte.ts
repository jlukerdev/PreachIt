// Search state that outlives the view: the query, filters, sort and scroll
// position (so leaving Search and coming back finds it as it was), and the
// recent searches shown when the box is empty.

import type { Filters, SearchSort } from '../types';

export interface SearchFilters {
  year: number | null;
  location: string | null;
  seriesId: number | null;
  bookId: number | null;
  testament: 'OT' | 'NT' | null;
  includeArchived: boolean;
}

export const EMPTY_SEARCH_FILTERS: SearchFilters = {
  year: null,
  location: null,
  seriesId: null,
  bookId: null,
  testament: null,
  includeArchived: false,
};

export const searchState = $state({
  q: '',
  filters: { ...EMPTY_SEARCH_FILTERS } as SearchFilters,
  sort: 'relevance' as SearchSort,
  scrollTop: 0,
});

/** The query layer's Filters for the search filters */
export function toFilters(f: SearchFilters): Filters {
  const out: Filters = {};
  if (f.year !== null) out.year = f.year;
  if (f.location !== null) out.location = f.location;
  if (f.seriesId !== null) out.seriesId = f.seriesId;
  if (f.bookId !== null) out.bookId = f.bookId;
  if (f.testament !== null) out.testament = f.testament;
  if (f.includeArchived) out.includeArchived = true;
  return out;
}

export function activeSearchFilters(f: SearchFilters): number {
  return (
    (f.year !== null ? 1 : 0) +
    (f.location !== null ? 1 : 0) +
    (f.seriesId !== null ? 1 : 0) +
    (f.bookId !== null ? 1 : 0) +
    (f.testament !== null ? 1 : 0) +
    (f.includeArchived ? 1 : 0)
  );
}

// ---- recent searches (kept on this computer, newest first)

const RECENT_KEY = 'preachit.recentSearches';
const MAX_RECENT = 8;

function loadRecent(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string').slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

export const recentSearches = $state({ items: loadRecent() });

export function addRecentSearch(q: string) {
  const text = q.trim();
  if (!text) return;
  const key = text.toLowerCase();
  recentSearches.items = [text, ...recentSearches.items.filter((r) => r.toLowerCase() !== key)].slice(0, MAX_RECENT);
  localStorage.setItem(RECENT_KEY, JSON.stringify(recentSearches.items));
}

export function clearRecentSearches() {
  recentSearches.items = [];
  localStorage.removeItem(RECENT_KEY);
}

// ---- the Search page's "Try" examples: shown until hidden (kept on this computer)

const EXAMPLES_HIDDEN_KEY = 'preachit.searchExamplesHidden';

export const searchExamples = $state({ hidden: localStorage.getItem(EXAMPLES_HIDDEN_KEY) === '1' });

export function setSearchExamplesHidden(hidden: boolean) {
  searchExamples.hidden = hidden;
  if (hidden) localStorage.setItem(EXAMPLES_HIDDEN_KEY, '1');
  else localStorage.removeItem(EXAMPLES_HIDDEN_KEY);
}
