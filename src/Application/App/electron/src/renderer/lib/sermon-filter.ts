// Client-side filtering and sorting for sermon tables (all rows are loaded,
// §5.4: the library is a few hundred sermons).

import type { SermonRow } from './types';

export interface SermonFilter {
  text: string;
  year: number | null;
  location: string | null;
  seriesId: number | null;
  bookId: number | null;
  topic: string | null;
  /** preached already, or planned for a later date (null: both) */
  when: 'preached' | 'planned' | null;
  includeArchived: boolean;
}

export const EMPTY_FILTER: SermonFilter = {
  text: '',
  year: null,
  location: null,
  seriesId: null,
  bookId: null,
  topic: null,
  when: null,
  includeArchived: false,
};

export type SortKey = 'date' | 'title' | 'mainText' | 'series' | 'location';
export type SortDir = 'asc' | 'desc';

const fold = (value: string | null | undefined) =>
  (value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Every word of the text must appear in the row's title, file, series, location, main texts or topics */
function matchesText(row: SermonRow, words: string[]): boolean {
  if (words.length === 0) return true;
  const haystack = fold(
    [row.title, row.filename, row.seriesName, row.preachedLocation, ...row.mainTexts, ...row.topics].join(' \u0001 '),
  );
  return words.every((word) => haystack.includes(word));
}

export function activeFilterCount(filter: SermonFilter): number {
  return [filter.year, filter.location, filter.seriesId, filter.bookId, filter.topic, filter.when].filter((v) => v !== null).length
    + (filter.text.trim() ? 1 : 0)
    + (filter.includeArchived ? 1 : 0);
}

export function filterSermons(rows: SermonRow[], filter: SermonFilter): SermonRow[] {
  const words = fold(filter.text).split(/\s+/).filter(Boolean);
  const topic = filter.topic === null ? null : fold(filter.topic);
  return rows.filter(
    (row) =>
      (filter.includeArchived || !row.archived) &&
      (filter.when === null || row.planned === (filter.when === 'planned')) &&
      (filter.year === null || row.year === filter.year) &&
      (filter.location === null || row.preachedLocation === filter.location) &&
      (filter.seriesId === null || row.seriesId === filter.seriesId) &&
      (filter.bookId === null || row.bookIds.includes(filter.bookId)) &&
      (topic === null || row.topics.some((t) => fold(t) === topic)) &&
      matchesText(row, words),
  );
}

const compareText = (a: string | null, b: string | null) => {
  // Empty values sort last whatever the direction (handled by the caller)
  return (a ?? '').localeCompare(b ?? '', 'en', { sensitivity: 'base', numeric: true });
};

/**
 * What a row sorts on by date: its date, or with only a year that year after
 * its dated sermons ('2019-99'), as the query layer sorts (common.js dateKey).
 */
export function dateSortKey(row: Pick<SermonRow, 'preachedDate' | 'year'>): string | null {
  return row.preachedDate ?? (row.year === null ? null : `${row.year}-99`);
}

function sortValue(row: SermonRow, key: SortKey): string | null {
  switch (key) {
    case 'date':
      return dateSortKey(row);
    case 'title':
      return row.title || row.filename;
    case 'mainText':
      return row.mainTexts[0] ?? null;
    case 'series':
      return row.seriesName;
    case 'location':
      return row.preachedLocation || null;
  }
}

/**
 * Sort a copy. Rows without the value (undated, no series…) go last in
 * either direction; ties fall back to newest first, then title.
 */
export function sortSermons(rows: SermonRow[], key: SortKey, dir: SortDir): SermonRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = sortValue(a, key);
    const vb = sortValue(b, key);
    if (!va !== !vb) return va ? -1 : 1;
    let order = va && vb ? sign * compareText(va, vb) : 0;
    if (order === 0 && key === 'series') order = (a.seriesOrder ?? 1e9) - (b.seriesOrder ?? 1e9);
    if (order === 0 && key !== 'date') order = compareText(dateSortKey(b), dateSortKey(a));
    if (order === 0) order = compareText(a.title, b.title) || a.id - b.id;
    return order;
  });
}

/** Values present in the rows, for the filter menus, with counts */
export function filterOptions(rows: SermonRow[], includeArchived: boolean, when: SermonFilter['when'] = null) {
  const visible = filterSermons(rows, { ...EMPTY_FILTER, includeArchived, when });
  const count = <K>(values: K[]) => {
    const map = new Map<K, number>();
    for (const v of values) map.set(v, (map.get(v) ?? 0) + 1);
    return map;
  };
  const years = count(visible.map((r) => r.year).filter((y): y is number => y !== null));
  const locations = count(visible.map((r) => r.preachedLocation).filter((l): l is string => !!l));
  const series = new Map<number, { name: string; count: number }>();
  for (const r of visible) {
    if (r.seriesId === null) continue;
    const entry = series.get(r.seriesId) ?? { name: r.seriesName ?? '', count: 0 };
    entry.count++;
    series.set(r.seriesId, entry);
  }
  const books = count(visible.flatMap((r) => r.bookIds));
  const topics = new Map<string, { name: string; count: number }>();
  for (const r of visible) {
    for (const t of r.topics) {
      const key = fold(t);
      const entry = topics.get(key) ?? { name: t, count: 0 };
      entry.count++;
      topics.set(key, entry);
    }
  }
  return {
    years: [...years.entries()].sort((a, b) => b[0] - a[0]).map(([value, n]) => ({ value, count: n })),
    locations: [...locations.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value, n]) => ({ value, count: n })),
    series: [...series.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([id, e]) => ({ id, ...e })),
    books: [...books.entries()].sort((a, b) => a[0] - b[0]).map(([id, n]) => ({ id, count: n })),
    topics: [...topics.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}
