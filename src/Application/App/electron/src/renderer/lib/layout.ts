// The library layout in the interface (docs/library-layout-plan.md): presets,
// a folder's role, the example path, and what comes from where. The rules
// themselves live in the main process (src/main/library-layout.js); this is
// only what the editor needs to show and change a layout.

import type { LayoutDateOrder, LayoutDiff, LayoutField, LayoutPreview, LayoutRole, LayoutSeriesName, LibraryLayout } from './types';

export type PresetId = 'lys' | 'yls' | 'ys' | 's' | 'markers' | 'custom';

export const PRESETS: Array<{ id: Exclude<PresetId, 'custom'>; label: string; description: string; levels?: LayoutRole[] }> = [
  { id: 'lys', label: 'Location › Year › Series', description: 'e.g. Grace Church / 2019 / Romans / …', levels: ['location', 'year', 'series'] },
  { id: 'yls', label: 'Year › Location › Series', description: 'e.g. 2019 / Grace Church / Romans / …', levels: ['year', 'location', 'series'] },
  { id: 'ys', label: 'Year › Series', description: 'e.g. 2019 / Romans / …', levels: ['year', 'series'] },
  { id: 's', label: 'Series folders', description: 'e.g. Romans / …', levels: ['series'] },
  { id: 'markers', label: 'I mark series folders myself', description: 'Tick the folders that are series; nothing is read from folder names.' },
];

export const DEFAULT_LAYOUT: LibraryLayout = {
  version: 1,
  mode: 'markers',
  levels: [],
  notSeries: [],
  seriesName: 'folder',
  filename: { date: null, title: false },
};

export const ROLE_OPTIONS: Array<{ value: LayoutRole; label: string }> = [
  { value: 'location', label: 'Location' },
  { value: 'year', label: 'Year' },
  { value: 'series', label: 'Series' },
  { value: 'group', label: 'Group (not used)' },
];

/** The date-order menu; '' is "no date in the name" */
export const DATE_OPTIONS: Array<{ value: LayoutDateOrder | ''; label: string }> = [
  { value: '', label: 'No date in the name' },
  { value: 'YMD', label: 'Year-month-day (2019-03-04)' },
  { value: 'MDY', label: 'Month-day-year (03-04-2019)' },
  { value: 'DMY', label: 'Day-month-year (04-03-2019)' },
  { value: 'MD', label: 'Month-day, year from the folder (03-04)' },
  { value: 'DM', label: 'Day-month, year from the folder (04-03)' },
];

export const SERIES_NAME_OPTIONS: Array<{ value: LayoutSeriesName; label: string; description: string }> = [
  { value: 'folder', label: 'The folder’s name', description: 'Advent' },
  { value: 'folderWithYear', label: 'With its year', description: 'Advent (2019): for a series name used again in other years' },
  { value: 'folderWithLocation', label: 'With its location', description: 'Advent (Grace Church)' },
];

const UNIQUE: LayoutRole[] = ['location', 'year', 'series'];

/** A copy, so a $state proxy never leaks into a new layout */
export function copyLayout(layout: LibraryLayout): LibraryLayout {
  return JSON.parse(JSON.stringify(layout)) as LibraryLayout;
}

/** A layout as text with its keys in one order, to tell whether two are the same (null: none) */
export function layoutKey(layout: LibraryLayout | null | undefined): string | null {
  if (!layout) return null;
  const { version, mode, levels, notSeries, seriesName, filename } = layout;
  return JSON.stringify([version, mode, levels, notSeries, seriesName, filename.date, filename.title]);
}

/** Which preset a layout is, or 'custom' */
export function presetOf(layout: LibraryLayout): PresetId {
  if (layout.mode === 'markers') return 'markers';
  const levels = [...layout.levels];
  while (levels.length && levels[levels.length - 1] === 'group') levels.pop();
  const preset = PRESETS.find((p) => p.levels && p.levels.join('/') === levels.join('/'));
  return preset ? preset.id : 'custom';
}

/** The layout with a preset's folder levels (its file-name rules and the rest kept) */
export function applyPreset(layout: LibraryLayout, id: Exclude<PresetId, 'custom'>): LibraryLayout {
  const next = copyLayout(layout);
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) return next;
  if (!preset.levels) {
    next.mode = 'markers';
    return next;
  }
  next.mode = 'levels';
  next.levels = [...preset.levels];
  return withValidSeriesName(next);
}

/** Folder level `index`'s role ('group' beyond the levels) */
export function roleAt(layout: LibraryLayout, index: number): LayoutRole {
  return layout.mode === 'levels' ? (layout.levels[index] ?? 'group') : 'group';
}

/**
 * The layout with folder level `index` given `role`. A role only one level
 * can have (location, year, series) moves: the level that had it becomes a
 * group. Trailing groups are dropped (deeper folders are groups anyway).
 */
export function setRole(layout: LibraryLayout, index: number, role: LayoutRole): LibraryLayout {
  const next = copyLayout(layout);
  next.mode = 'levels';
  const levels = [...next.levels];
  while (levels.length <= index) levels.push('group');
  if (UNIQUE.includes(role)) {
    for (let i = 0; i < levels.length; i += 1) if (levels[i] === role) levels[i] = 'group';
  }
  levels[index] = role;
  while (levels.length && levels[levels.length - 1] === 'group') levels.pop();
  next.levels = levels;
  return withValidSeriesName(next);
}

/** "folderWithYear" needs a year level above the series, "folderWithLocation" a location one */
function withValidSeriesName(layout: LibraryLayout): LibraryLayout {
  const series = layout.levels.indexOf('series');
  const needs = layout.seriesName === 'folderWithYear' ? 'year' : layout.seriesName === 'folderWithLocation' ? 'location' : null;
  if (needs) {
    const at = layout.levels.indexOf(needs);
    if (series === -1 || at === -1 || at > series) layout.seriesName = 'folder';
  }
  return layout;
}

/** Series-name choices that make sense for the layout's levels */
export function seriesNameOptions(layout: LibraryLayout) {
  const series = layout.levels.indexOf('series');
  const above = (role: LayoutRole) => {
    const at = layout.levels.indexOf(role);
    return series !== -1 && at !== -1 && at < series;
  };
  return SERIES_NAME_OPTIONS.filter(
    (o) => o.value === 'folder' || (o.value === 'folderWithYear' ? above('year') : above('location')),
  );
}

/** A document path as its folders and its file name */
export function pathSegments(relative: string): { folders: string[]; file: string } {
  const parts = relative.split(/[\\/]/).filter(Boolean);
  return { folders: parts.slice(0, -1), file: parts[parts.length - 1] ?? '' };
}

/** The next example after `current` (wrapping), preferring another depth or folder */
export function nextExample(examples: string[], current: string | null): string | null {
  if (!examples.length) return null;
  const index = current === null ? -1 : examples.indexOf(current);
  return examples[(index + 1) % examples.length];
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "4 March 2019" (no year: "4 March") */
export function spokenDate(date: { month: number; day: number; year: number | null }): string {
  const month = MONTHS[date.month - 1] ?? String(date.month);
  return date.year === null || date.year === undefined ? `${date.day} ${month}` : `${date.day} ${month} ${date.year}`;
}

/** Which order of an ambiguous pair puts the month first */
export function monthFirst(orders: LayoutDateOrder[]): { month: LayoutDateOrder; day: LayoutDateOrder } | null {
  const month = orders.find((o) => o.startsWith('M'));
  const day = orders.find((o) => o.startsWith('D'));
  return month && day ? { month, day } : null;
}

/**
 * What an index run takes from the file system and what from the documents,
 * in a sentence or two, for the layout and Claude on or off.
 */
export function describeSources(layout: LibraryLayout, claudeOn: boolean): string[] {
  const fromFolders: string[] = [];
  if (layout.mode === 'markers') fromFolders.push('series (the folders you marked)');
  else {
    if (layout.levels.includes('series')) fromFolders.push('series');
    if (layout.levels.includes('location')) fromFolders.push('places');
    if (layout.levels.includes('year')) fromFolders.push('years');
  }
  const fromNames: string[] = [];
  if (layout.filename.date) fromNames.push('dates');
  if (layout.filename.title) fromNames.push('titles');
  const list = (items: string[]) =>
    items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

  const lines: string[] = [];
  const parts: string[] = [];
  if (fromFolders.length) parts.push(`${list(fromFolders)} from your folders`);
  if (fromNames.length) parts.push(`${list(fromNames)} from the file names`);
  if (parts.length) lines.push(`${capitalize(parts.join('; '))}.`);

  const missing: string[] = [];
  if (!layout.filename.date) missing.push('date');
  if (layout.mode === 'markers' || !layout.levels.includes('location')) missing.push('place');
  if (!layout.filename.title) missing.push('title');
  if (claudeOn) {
    lines.push(
      `Claude reads each document for a summary, topics, scripture and application points${
        missing.length ? `, and the ${list(missing)}` : ''
      }; where your folders or file names give a value, theirs is used.`,
    );
  } else {
    const untold = missing.filter((m) => m !== 'title');
    lines.push(
      `With Claude off, the full text is indexed for search${
        untold.length ? `, and sermons have no ${list(untold)} unless the folders or names give one` : ''
      }${layout.filename.title ? '' : '; titles show the file name'}. Summaries and topics come once Claude is on.`,
    );
  }
  return lines;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const FIELD_LABELS: Record<LayoutField, string> = {
  location: 'Location',
  year: 'Year',
  date: 'Date',
  series: 'Series',
  order: 'Order',
  title: 'Title',
};

/** What the documents a field missed fall back to, for the "unmatched" lists */
const FALLBACK: Record<LayoutField, string> = {
  location: 'no location folder: the document’s place is used, with Claude on',
  year: 'no year from a folder or the name',
  date: 'no date in the name: the document’s date is used, with Claude on (or none)',
  series: 'not in a series',
  order: 'no number in the name: a series without numbers goes in date order',
  title: 'no title from the name',
};

export function fallbackFor(field: LayoutField): string {
  return FALLBACK[field];
}

/**
 * The preview in a line or two: how many documents are read, in how many
 * series, and how many get a date (location) from the file system.
 */
export function previewSummary(preview: LayoutPreview): string[] {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const lines = [
    `${n(preview.indexed, 'document')} of ${preview.documents} will be indexed${
      preview.seriesCount ? `, in ${n(preview.seriesCount, 'series', 'series')}` : ''
    }.`,
  ];
  const date = preview.fields.date;
  if (date.asked && preview.indexed) {
    lines.push(
      date.unmatched
        ? `${date.matched} of ${preview.indexed} get a date from their name; ${date.unmatched} will use the document (or stay undated with Claude off).`
        : `All ${preview.indexed} get a date from their name.`,
    );
  }
  const location = preview.fields.location;
  if (location.asked && location.unmatched && preview.indexed) {
    lines.push(`${n(location.unmatched, 'document')} ${location.unmatched === 1 ? 'is' : 'are'} not in a location folder.`);
  }
  const mismatch = preview.warnings.yearMismatch?.count ?? 0;
  if (mismatch) lines.push(`${n(mismatch, 'name')} ${mismatch === 1 ? 'has' : 'have'} a year that isn’t its folder’s: the name’s date is used.`);
  return lines;
}

type SourceKind = 'filename' | 'folder' | 'document' | null;
const FROM: Record<Exclude<SourceKind, null>, string> = {
  filename: 'the file name',
  folder: 'the folder',
  document: 'the document',
};

/**
 * Where a sermon's date, location and title came from, as a quiet line for
 * the detail pane ("Date from the file name · Location from the folder").
 * Values the user edited are left out (they say so themselves); null when
 * there is nothing to say.
 */
export function describeProvenance(
  source: { date: SourceKind; location: SourceKind; year: SourceKind; title: SourceKind } | null,
  values: { preachedDate: string | null; year: number | null; preachedLocation: string | null },
  editedFields: string[],
): string | null {
  if (!source) return null;
  const parts: string[] = [];
  if (!editedFields.includes('preached_date')) {
    if (values.preachedDate && source.date) parts.push(`date from ${FROM[source.date]}`);
    else if (!values.preachedDate && values.year !== null && source.year) parts.push(`year from ${FROM[source.year]}`);
  }
  if (!editedFields.includes('preached_location') && values.preachedLocation && source.location) {
    parts.push(`location from ${FROM[source.location]}`);
  }
  if (!editedFields.includes('title') && source.title) parts.push(`title from ${FROM[source.title]}`);
  if (!parts.length) return null;
  return parts.map((p, i) => (i === 0 ? capitalize(p) : p)).join(' · ');
}

/**
 * What applying a layout would change (layout:diff), as short parts:
 * "Series: 14 sermons move, 3 new series, 2 removed", "Location: 120 change",
 * "Date: 87 gain a date, 3 change".
 */
export function diffSummary(diff: LayoutDiff): string[] {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const parts: string[] = [];
  const series: string[] = [];
  if (diff.fields.series) series.push(`${n(diff.fields.series, 'sermon')} move`);
  if (diff.seriesCreated) series.push(`${diff.seriesCreated} new series`);
  if (diff.seriesRenamed) series.push(`${diff.seriesRenamed} renamed`);
  if (diff.seriesRemoved) series.push(`${diff.seriesRemoved} removed`);
  if (series.length) parts.push(`Series: ${series.join(', ')}`);
  // The full list is there unless it was cut short: then only totals
  const complete = diff.changes.length === diff.changed;
  const detail = (field: LayoutField, noun: string) => {
    const total = diff.fields[field];
    if (!total) return;
    if (!complete) {
      parts.push(`${FIELD_LABELS[field]}: ${total} change`);
      return;
    }
    let gain = 0;
    let lose = 0;
    for (const change of diff.changes) {
      const c = change.fields[field];
      if (!c) continue;
      if (c.from === null || c.from === '') gain += 1;
      else if (c.to === null || c.to === '') lose += 1;
    }
    const other = total - gain - lose;
    const bits = [
      gain ? `${gain} gain ${noun}` : '',
      lose ? `${lose} lose ${noun === 'an order' ? 'their order' : `their ${noun.replace(/^an? /, '')}`}` : '',
      other ? `${other} change` : '',
    ].filter(Boolean);
    parts.push(`${FIELD_LABELS[field]}: ${bits.join(', ')}`);
  };
  detail('location', 'a location');
  detail('date', 'a date');
  detail('year', 'a year');
  detail('title', 'a title');
  detail('order', 'an order');
  return parts;
}
