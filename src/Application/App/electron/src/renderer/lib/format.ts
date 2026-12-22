// Formatting and small platform helpers shared by views.

import type { Role } from './types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM-DD' → 'Mar 12, 2023' (no time zone shifts: the date is a calendar date) */
export function formatDate(value: string | null | undefined, fallback = 'Undated'): string {
  if (!value) return fallback;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  const [, y, m, d] = match;
  const month = MONTHS[Number(m) - 1];
  return month ? `${month} ${Number(d)}, ${y}` : value;
}

/** 'YYYY-MM-DD' → 'Mar 2023' */
export function formatMonth(value: string | null | undefined, fallback = 'Undated'): string {
  if (!value) return fallback;
  const match = /^(\d{4})-(\d{2})/.exec(value);
  if (!match) return value;
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${month} ${match[1]}` : value;
}

/** An ISO timestamp → 'Mar 12, 2023, 4:05 PM' in local time */
export function formatDateTime(value: string | null | undefined, fallback = 'Never'): string {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** 'Mar 2021 – Jun 2023', one month when equal, '' when neither */
export function formatRange(first: string | null, last: string | null): string {
  if (!first && !last) return '';
  const a = formatMonth(first ?? last);
  const b = formatMonth(last ?? first);
  return a === b ? a : `${a} – ${b}`;
}

/**
 * When a sermon was preached: its date, or with only a year (from a year
 * folder) the year, else the fallback. withHint: '2019 (no exact date)'.
 */
export function formatPreached(
  date: string | null | undefined,
  year: number | null | undefined,
  fallback = 'Undated',
  { withHint = false } = {},
): string {
  if (date) return formatDate(date, fallback);
  if (year !== null && year !== undefined) return withHint ? `${year} (no exact date)` : String(year);
  return fallback;
}

/**
 * A series' span: 'Mar 2021 – Jun 2023' from its dates, or in years when it
 * has sermons with only a year outside them ('2019 – 2023'); '' when neither.
 */
export function formatSeriesRange(s: {
  firstDate: string | null;
  lastDate: string | null;
  firstYear?: number | null;
  lastYear?: number | null;
}): string {
  const yearOf = (d: string | null) => (d && /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : null);
  const firstYear = s.firstYear ?? null;
  const lastYear = s.lastYear ?? null;
  const datesCover = (s.firstDate || s.lastDate)
    && (firstYear === null || firstYear >= (yearOf(s.firstDate) ?? Infinity))
    && (lastYear === null || lastYear <= (yearOf(s.lastDate) ?? -Infinity));
  if (datesCover || firstYear === null) return formatRange(s.firstDate, s.lastDate);
  const last = lastYear ?? firstYear;
  return firstYear === last ? String(firstYear) : `${firstYear} – ${last}`;
}

/** Today's date here, as 'YYYY-MM-DD' */
export function localToday(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}

export const ROLE_LABELS: Record<Role, string> = {
  main: 'Main text',
  reading: 'Reading',
  supporting: 'Supporting',
  mention: 'Mention',
};

export function isMac(platform?: string): boolean {
  if (platform) return platform === 'darwin';
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
}

/** '⌘' on macOS, 'Ctrl' elsewhere */
export function modLabel(platform?: string): string {
  return isMac(platform) ? '⌘' : 'Ctrl';
}

/** A shortcut for display: shortcutLabel('K') → '⌘K' / 'Ctrl+K' */
export function shortcutLabel(key: string, platform?: string): string {
  return isMac(platform) ? `⌘${key}` : `Ctrl+${key}`;
}

export function revealLabel(platform?: string): string {
  if (platform === 'darwin') return 'Reveal in Finder';
  if (platform === 'win32') return 'Show in Explorer';
  return 'Show in folder';
}

/** The folder part of a path (either separator) */
export function dirname(value: string): string {
  const index = Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\'));
  return index > 0 ? value.slice(0, index) : value;
}

/** A message ending in one full stop, whether or not it came with one */
export function sentence(message: string): string {
  const text = message.trim();
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

/** A file's size: "820 bytes", "34 KB", "1.2 MB"; '' when it isn't known */
export function formatSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '';
  if (bytes < 1000) return plural(bytes, 'byte');
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value < 9.95 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}
