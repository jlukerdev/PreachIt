// Where a sermon belongs, as chosen in a form (domain/PlacePicker.svelte):
// alone, in a series that is there, or in a new one.

import type { InboxRequest, InboxSeries } from './types';

export interface PlaceChoice {
  place: 'standalone' | 'existing' | 'new';
  /** the existing series' id */
  seriesId: string | null;
  newSeries: string;
  /** for a series that numbers its files (a number input gives a number, or nothing when it is emptied) */
  part: string | number | null | undefined;
}

export const chosenSeries = (choice: PlaceChoice, series: InboxSeries[]) =>
  series.find((s) => String(s.id) === choice.seriesId) ?? null;

const nextPart = (series: InboxSeries | null) => (series?.nextPart ? String(series.nextPart) : '');

/** The choice for a sermon in this series, or in none */
export function placeIn(seriesId: number | null, series: InboxSeries[]): PlaceChoice {
  const found = series.find((s) => s.id === seriesId) ?? null;
  return { place: found ? 'existing' : 'standalone', seriesId: found ? String(found.id) : null, newSeries: '', part: nextPart(found) };
}

/** The series and their next parts changed: what the user chose stays, a part they left alone follows */
export function withSeries(choice: PlaceChoice, before: InboxSeries[], series: InboxSeries[]): PlaceChoice {
  const untouched = String(choice.part ?? '') === nextPart(chosenSeries(choice, before));
  const now = chosenSeries(choice, series);
  return {
    ...choice,
    place: choice.place === 'existing' && !series.length ? 'standalone' : choice.place,
    seriesId: now ? choice.seriesId : null,
    part: untouched ? nextPart(now) : choice.part,
  };
}

/** What is still to be filled in, or null */
export function placeMissing(choice: PlaceChoice, series: InboxSeries[]): string | null {
  if (choice.place === 'existing' && !chosenSeries(choice, series)) return 'Choose the series';
  if (choice.place === 'new' && !choice.newSeries.trim()) return 'Name the new series';
  return null;
}

/** The choice as a request has it */
export function placeRequest(choice: PlaceChoice, series: InboxSeries[]): Pick<InboxRequest, 'series' | 'part'> {
  const existing = choice.place === 'existing' ? chosenSeries(choice, series) : null;
  return {
    series: existing ? { id: existing.id } : choice.place === 'new' ? { name: choice.newSeries.trim() } : null,
    part: existing?.numbered && choice.part ? Number(choice.part) : null,
  };
}
