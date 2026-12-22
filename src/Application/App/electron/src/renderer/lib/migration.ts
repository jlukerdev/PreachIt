// What the review of a reorganized library shows, worked out from its plan
// (src/main/migration/plan.js).

import type { MigrationChanges, MigrationFile, MigrationFileChoice, MigrationPlan, MigrationSermon } from './types';
import { formatSize, plural } from './format';

export const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The new library as folders, each with what goes in it and where that is now; the Inbox comes first */
export function planTree(plan: MigrationPlan): Array<{ folder: string; files: Array<{ name: string; from: string }> }> {
  const folders = new Map<string, Array<{ name: string; from: string }>>();
  for (const { path: from, to } of [...plan.sermons, ...plan.files]) {
    if (!to) continue;
    // One line for each year, series and the Inbox: a sermon's own folder is part of the name
    const parts = to.split('/');
    const folder = parts.slice(0, parts[1] === 'Series' && parts.length > 3 ? 3 : 1).join('/');
    folders.set(folder, [...(folders.get(folder) ?? []), { name: to.slice(folder.length + 1), from }]);
  }
  const order = (a: string, b: string) => (a === 'Inbox' ? -1 : b === 'Inbox' ? 1 : a.localeCompare(b, undefined, { numeric: true }));
  return [...folders].sort(([a], [b]) => order(a, b)).map(([folder, files]) => ({
    folder, files: files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
  }));
}

/** Sermons with no year, and those the user gave one (to be able to take it back) */
export function undated(plan: MigrationPlan): Array<MigrationSermon & { given: number | null }> {
  return plan.sermons
    .map((s) => ({ ...s, given: s.date ? null : (plan.decisions.sermons[s.path]?.year ?? null) }))
    .filter((s) => s.reason === 'noYear' || s.given !== null);
}

/** The other files by what there is to say about them. taken: they go along, by their name or the user's choice */
export function fileGroups(plan: MigrationPlan): Record<'suggested' | 'documents' | 'taken' | 'left', MigrationFile[]> {
  const groups: ReturnType<typeof fileGroups> = { suggested: [], documents: [], taken: [], left: [] };
  for (const file of plan.files) {
    if (file.to) groups.taken.push(file);
    else if (file.suggestion) groups.suggested.push(file);
    else if (file.document && file.reason !== 'chosen') groups.documents.push(file);
    else groups.left.push(file);
  }
  return groups;
}

export const acceptAll = (files: MigrationFile[]): MigrationChanges => ({
  files: Object.fromEntries(files.flatMap((f) => (f.suggestion ? [[f.path, f.suggestion]] : []))),
});

export const allToInbox = (files: MigrationFile[]): MigrationChanges => ({
  files: Object.fromEntries(files.map((f) => [f.path, { to: 'inbox' }])),
});

/** What a file goes with, in words */
export function choiceLabel(choice: MigrationFileChoice): string {
  if (choice.to === 'sermon') return `the sermon ${nameOf(choice.sermon).replace(/\.[^.]*$/, '')}`;
  if (choice.to === 'series') return `the series ${nameOf(choice.series)}`;
  return choice.to === 'inbox' ? 'the Inbox' : 'the old library';
}

export function describeTotals({ totals: t }: Pick<MigrationPlan, 'totals'>): string {
  const parts = [plural(t.sermons, 'sermon'), plural(t.series, 'series', 'series')];
  if (t.extras) parts.push(plural(t.extras, 'other file'));
  return `${parts.join(', ')}: ${plural(t.files, 'file')}, ${formatSize(t.bytes)}`;
}

/** Decide which of several identical sermons come: all of them, or only this one */
export function keepOnly(group: MigrationPlan['duplicates'][number], path: string | null): MigrationChanges {
  return { sermons: Object.fromEntries(group.map((s) => [s.path, { leave: path !== null && s.path !== path }])) };
}

/** A year as typed: a number from 1900 to 2100, or null */
export function typedYear(text: string): number | null {
  const year = Number(text.trim());
  return /^\d{4}$/.test(text.trim()) && year >= 1900 && year <= 2100 ? year : null;
}
