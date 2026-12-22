// Pure renderer logic: routing, filtering, folders, indexer output, formatting.
import { describe, it, expect } from 'vitest';
import { firstRunAction } from '../../src/Application/App/electron/src/renderer/lib/first-run';
import { parseHash, href } from '../../src/Application/App/electron/src/renderer/lib/router.svelte';
import {
  EMPTY_FILTER,
  activeFilterCount,
  filterOptions,
  filterSermons,
  sortSermons,
  dateSortKey,
} from '../../src/Application/App/electron/src/renderer/lib/sermon-filter';
import { toggleFolder, markerChanges } from '../../src/Application/App/electron/src/renderer/lib/folders';
import { LineBuffer, parseLine, describeSummary } from '../../src/Application/App/electron/src/renderer/lib/indexer-output';
import { highlightSegments, decodeEntities } from '../../src/Application/App/electron/src/renderer/lib/highlight';
import {
  formatDate,
  formatMonth,
  formatRange,
  formatPreached,
  formatSeriesRange,
  plural,
  revealLabel,
  shortcutLabel,
} from '../../src/Application/App/electron/src/renderer/lib/format';
import type { FolderEntry, SermonRow } from '../../src/Application/App/electron/src/renderer/lib/types';

describe('router', () => {
  it('parses hash routes', () => {
    expect(parseHash('')).toEqual({ name: '', params: [], query: {}, path: '/' });
    expect(parseHash('#/sermons?id=12&topic=Grace%20Alone')).toEqual({
      name: 'sermons',
      params: [],
      query: { id: '12', topic: 'Grace Alone' },
      path: '/sermons',
    });
    expect(parseHash('#/series/4?sermon=31')).toMatchObject({ name: 'series', params: ['4'], query: { sermon: '31' }, path: '/series/4' });
  });

  it('builds hrefs, dropping empty values', () => {
    expect(href('/sermons')).toBe('#/sermons');
    expect(href('/sermons', { id: 3, topic: null, year: '' })).toBe('#/sermons?id=3');
    expect(href('/sermons', { topic: 'Faith & Works' })).toBe('#/sermons?topic=Faith+%26+Works');
    expect(parseHash(href('/sermons', { topic: 'Faith & Works' })).query.topic).toBe('Faith & Works');
  });
});

function row(partial: Partial<SermonRow> & { id: number }): SermonRow {
  return {
    title: `Sermon ${partial.id}`,
    filename: `s${partial.id}.docx`,
    preachedDate: null,
    year: null,
    preachedLocation: null,
    seriesId: null,
    seriesName: null,
    seriesOrder: null,
    archived: false,
    planned: false,
    edited: false,
    editedFields: [],
    mainTexts: [],
    topics: [],
    bookIds: [],
    ...partial,
  };
}

const ROWS: SermonRow[] = [
  row({ id: 1, title: 'Hope in Suffering', preachedDate: '2023-03-12', year: 2023, preachedLocation: 'OGBC', seriesId: 7, seriesName: 'Romans', seriesOrder: 2, mainTexts: ['Romans 8:18-30'], topics: ['Hope', 'Suffering'], bookIds: [45] }),
  row({ id: 2, title: 'The Spirit Who Helps', preachedDate: '2024-06-02', year: 2024, preachedLocation: 'OGBC', seriesId: 7, seriesName: 'Romans', seriesOrder: 1, mainTexts: ['Romans 8:26'], topics: ['Prayer'], bookIds: [45] }),
  row({ id: 3, title: 'Café Grace', preachedDate: '2021-10-17', year: 2021, preachedLocation: 'Camp', mainTexts: ['Psalm 13'], topics: ['hope'], bookIds: [19] }),
  row({ id: 4, title: 'Undated', archived: true, topics: ['Hope'] }),
  row({ id: 5, title: null, filename: 'zz.docx', preachedDate: '2022-01-01', year: 2022 }),
];

describe('sermon filtering', () => {
  const ids = (rows: SermonRow[]) => rows.map((r) => r.id);

  it('hides archived sermons unless asked', () => {
    expect(ids(filterSermons(ROWS, EMPTY_FILTER))).toEqual([1, 2, 3, 5]);
    expect(ids(filterSermons(ROWS, { ...EMPTY_FILTER, includeArchived: true }))).toEqual([1, 2, 3, 4, 5]);
  });

  it('shows preached or planned sermons only, in the menus too', () => {
    const rows = [...ROWS, row({ id: 6, preachedDate: '2099-01-04', year: 2099, planned: true })];
    expect(ids(filterSermons(rows, EMPTY_FILTER))).toEqual([1, 2, 3, 5, 6]);
    expect(ids(filterSermons(rows, { ...EMPTY_FILTER, when: 'planned' }))).toEqual([6]);
    expect(ids(filterSermons(rows, { ...EMPTY_FILTER, when: 'preached' }))).toEqual([1, 2, 3, 5]);
    expect(filterOptions(rows, false, 'preached').years.map((y) => y.value)).toEqual([2024, 2023, 2022, 2021]);
    expect(activeFilterCount({ ...EMPTY_FILTER, when: 'planned' })).toBe(1);
  });

  it('matches every word across title, passage, series, topics; accents and case folded', () => {
    expect(ids(filterSermons(ROWS, { ...EMPTY_FILTER, text: 'romans hope' }))).toEqual([1]);
    expect(ids(filterSermons(ROWS, { ...EMPTY_FILTER, text: 'cafe' }))).toEqual([3]);
    expect(ids(filterSermons(ROWS, { ...EMPTY_FILTER, text: 'psalm 13' }))).toEqual([3]);
    expect(ids(filterSermons(ROWS, { ...EMPTY_FILTER, text: 'zz.docx' }))).toEqual([5]);
  });

  it('combines facet filters with AND; topics case-insensitively', () => {
    expect(ids(filterSermons(ROWS, { ...EMPTY_FILTER, topic: 'HOPE' }))).toEqual([1, 3]);
    expect(ids(filterSermons(ROWS, { ...EMPTY_FILTER, bookId: 45, year: 2024 }))).toEqual([2]);
    expect(ids(filterSermons(ROWS, { ...EMPTY_FILTER, seriesId: 7, location: 'OGBC' }))).toEqual([1, 2]);
    expect(activeFilterCount({ ...EMPTY_FILTER, bookId: 45, text: ' ', includeArchived: true })).toBe(2);
  });

  it('sorts with missing values last in both directions', () => {
    expect(ids(sortSermons(ROWS, 'date', 'desc'))).toEqual([2, 1, 5, 3, 4]);
    expect(ids(sortSermons(ROWS, 'date', 'asc'))).toEqual([3, 5, 1, 2, 4]);
    expect(ids(sortSermons(ROWS, 'series', 'asc')).slice(0, 2)).toEqual([2, 1]);
    expect(ids(sortSermons(ROWS, 'location', 'desc')).slice(0, 3)).toEqual([2, 1, 3]);
    expect(ids(sortSermons(ROWS, 'title', 'asc'))[0]).toBe(3);
  });

  it('sorts a sermon with only a year after that year\'s dated sermons', () => {
    const withYear = [...ROWS, row({ id: 6, title: 'Year only', year: 2023 })];
    expect(ids(sortSermons(withYear, 'date', 'asc'))).toEqual([3, 5, 1, 6, 2, 4]);
    expect(ids(sortSermons(withYear, 'date', 'desc'))).toEqual([2, 6, 1, 5, 3, 4]);
    expect(dateSortKey({ preachedDate: null, year: 2023 })).toBe('2023-99');
    expect(dateSortKey({ preachedDate: null, year: null })).toBeNull();
    expect(filterSermons(withYear, { ...EMPTY_FILTER, year: 2023 }).map((r) => r.id)).toEqual([1, 6]);
  });

  it('lists filter options with counts, archived per the switch', () => {
    const options = filterOptions(ROWS, false);
    expect(options.years).toEqual([
      { value: 2024, count: 1 },
      { value: 2023, count: 1 },
      { value: 2022, count: 1 },
      { value: 2021, count: 1 },
    ]);
    expect(options.locations[0]).toEqual({ value: 'OGBC', count: 2 });
    expect(options.series).toEqual([{ id: 7, name: 'Romans', count: 2 }]);
    expect(options.topics[0]).toEqual({ name: 'Hope', count: 2 });
    expect(filterOptions(ROWS, true).topics[0]).toEqual({ name: 'Hope', count: 3 });
  });
});

describe('series folders', () => {
  const f = (relativePath: string): FolderEntry => ({
    name: relativePath.split('/').pop()!,
    path: `/lib/${relativePath}`,
    relativePath,
    depth: relativePath.split('/').length - 1,
  });
  // 'Holidays-2' sorts between 'Holidays' and its children: order must not matter
  const folders = [f('Holidays'), f('Holidays-2'), f('Holidays/Christmas'), f('Holidays/Christmas/2023'), f('Series')];

  it('checking a folder checks everything inside it', () => {
    const next = toggleFolder(folders, new Set(), 0);
    expect([...next].sort()).toEqual(['/lib/Holidays', '/lib/Holidays/Christmas', '/lib/Holidays/Christmas/2023']);
  });

  it('unchecking a folder unchecks inside it and the folders around it', () => {
    const all = new Set(folders.map((x) => x.path));
    const next = toggleFolder(folders, all, 2);
    expect([...next].sort()).toEqual(['/lib/Holidays-2', '/lib/Series']);
  });

  it('works out the markers to write and remove', () => {
    expect(markerChanges(['/a', '/b'], new Set(['/b', '/c']))).toEqual({ toAdd: ['/c'], toRemove: ['/a'] });
  });
});

describe('indexer output', () => {
  it('parses JSON lines and falls back to text', () => {
    expect(parseLine('{"type":"progress","done":3,"total":10,"file":"a.docx"}')).toEqual({
      kind: 'progress',
      progress: { done: 3, total: 10, file: 'a.docx' },
    });
    expect(parseLine('{"type":"log","level":"warning","payload":"No date"}')).toEqual({ kind: 'log', level: 'warning', text: 'No date' });
    expect(parseLine('{"type":"log","level":"trace","payload":"x"}')).toMatchObject({ level: 'debug' });
    expect(parseLine('{"type":"summary","level":"info","payload":"Summary: 1 new","data":{"new":1}}')).toEqual({
      kind: 'summary',
      level: 'info',
      text: 'Summary: 1 new',
      data: { new: 1 },
    });
    expect(parseLine('{"type":"summary","level":"warning","payload":"2 errors","data":{"errors":2}}')).toMatchObject({ level: 'warning' });
    expect(parseLine('Traceback (most recent call last):')).toEqual({ kind: 'log', level: 'info', text: 'Traceback (most recent call last):' });
    expect(parseLine('{not json')).toMatchObject({ kind: 'log', text: '{not json' });
    expect(parseLine('   ')).toBeNull();
  });

  it('buffers chunks into complete lines per stream', () => {
    const buffer = new LineBuffer();
    expect(buffer.push('stdout', '{"type":"log","pay')).toEqual([]);
    expect(buffer.push('stderr', 'err one\nerr')).toEqual(['err one']);
    expect(buffer.push('stdout', 'load":"é"}\r\nnext')).toEqual(['{"type":"log","payload":"é"}\r']);
    expect(buffer.flush()).toEqual([
      ['stdout', 'next'],
      ['stderr', 'err'],
    ]);
    expect(buffer.flush()).toEqual([]);
  });

  it('describes a run summary', () => {
    expect(describeSummary({ new: 2, updated: 1, skipped: 250, errors: 1 })).toBe('2 new, 1 updated, 250 skipped, 1 error');
    expect(describeSummary({ updated: 3, skipped: 0, errors: 0, calls: 3 })).toBe('3 updated, 0 skipped, 0 errors, 3 Claude calls');
    expect(describeSummary({ new: 1, needsChoice: 1, outside: 2, replaced: 1 })).toBe(
      '1 new, 0 updated, 0 skipped, 0 errors, 1 folder where the sermon isn’t clear, 2 documents outside the library’s folders, 1 sermon replaced by another in the same folder');
  });

  it('reads and describes --reapply-layout\'s summary', () => {
    const data = {
      sermons: 340, changed: 12, fields: { series: 3, order: 0, date: 5, location: 1, year: 5, title: 0 },
      seriesCreated: 2, seriesRenamed: 1, seriesRemoved: 0, notInLayout: 0, mode: 'reapply-layout',
    };
    expect(parseLine(JSON.stringify({ type: 'reapply-layout', level: 'info', payload: 'Applied', data }))).toEqual({
      kind: 'summary', level: 'info', text: 'Applied', data,
    });
    expect(describeSummary(data)).toBe('12 of 340 sermons changed (3 series, 5 dates, 1 location, 5 years); series: 2 new, 1 renamed, 0 removed');
    expect(describeSummary({ ...data, changed: 0, fields: {}, seriesCreated: 0, seriesRenamed: 0, notInLayout: 4 })).toBe(
      '0 of 340 sermons changed; series: 0 new, 0 renamed, 0 removed; 4 not in the library by this layout (left as they were)',
    );
  });
});

describe('snippets', () => {
  it('splits marks and decodes entities, never producing markup', () => {
    expect(highlightSegments('a &lt;b&gt; <mark>grace</mark> &amp; <mark>faith</mark>')).toEqual([
      { text: 'a <b> ', mark: false },
      { text: 'grace', mark: true },
      { text: ' & ', mark: false },
      { text: 'faith', mark: true },
    ]);
    expect(decodeEntities('&#39;x&#x27; &unknown; &#0;')).toBe("'x' &unknown; &#0;");
  });
});

describe('format', () => {
  it('formats calendar dates without time zone shifts', () => {
    expect(formatDate('2023-03-01')).toBe('Mar 1, 2023');
    expect(formatDate(null)).toBe('Undated');
    expect(formatDate('garbage')).toBe('garbage');
    expect(formatMonth('2023-12-31')).toBe('Dec 2023');
    expect(formatRange('2021-05-02', '2021-05-30')).toBe('May 2021');
    expect(formatRange('2021-05-02', '2022-01-01')).toBe('May 2021 – Jan 2022');
    expect(formatRange(null, null)).toBe('');
  });

  it('shows the year when a sermon has no date', () => {
    expect(formatPreached('2023-03-01', 2023)).toBe('Mar 1, 2023');
    expect(formatPreached(null, 2019)).toBe('2019');
    expect(formatPreached(null, 2019, '', { withHint: true })).toBe('2019 (no exact date)');
    expect(formatPreached(null, null, '—')).toBe('—');
    expect(formatSeriesRange({ firstDate: '2021-05-02', lastDate: '2022-01-01', firstYear: 2021, lastYear: 2022 }))
      .toBe('May 2021 – Jan 2022');
    // A year-only sermon outside the dates: the span in years
    expect(formatSeriesRange({ firstDate: '2021-05-02', lastDate: '2022-01-01', firstYear: 2019, lastYear: 2022 }))
      .toBe('2019 – 2022');
    expect(formatSeriesRange({ firstDate: null, lastDate: null, firstYear: 2019, lastYear: 2019 })).toBe('2019');
    expect(formatSeriesRange({ firstDate: null, lastDate: null, firstYear: null, lastYear: null })).toBe('');
  });

  it('speaks the platform', () => {
    expect(shortcutLabel('K', 'darwin')).toBe('⌘K');
    expect(shortcutLabel('K', 'win32')).toBe('Ctrl+K');
    expect(revealLabel('darwin')).toBe('Reveal in Finder');
    expect(revealLabel('win32')).toBe('Show in Explorer');
    expect(plural(1, 'sermon')).toBe('1 sermon');
    expect(plural(1200, 'series', 'series')).toBe('1,200 series');
  });
});

describe('firstRunAction', () => {
  it('marks a library that already opens as set up', () => {
    expect(firstRunAction({ setupComplete: false, sermonFolder: '/s' }, true, 'overview')).toBe('complete');
  });
  it('opens setup only when nothing is chosen yet, from the default route', () => {
    expect(firstRunAction({ setupComplete: false, sermonFolder: '' }, false, 'overview')).toBe('welcome');
    expect(firstRunAction({ setupComplete: false, sermonFolder: '' }, false, '')).toBe('welcome');
    expect(firstRunAction({ setupComplete: false, sermonFolder: '' }, false, 'settings')).toBeNull();
  });
  it('leaves a sermon folder without its database alone (a synced database not there yet)', () => {
    expect(firstRunAction({ setupComplete: false, sermonFolder: '/OneDrive/Sermons' }, false, 'overview')).toBeNull();
  });
  it('does nothing once set up', () => {
    expect(firstRunAction({ setupComplete: true, sermonFolder: '' }, false, 'overview')).toBeNull();
    expect(firstRunAction(null, false, 'overview')).toBeNull();
  });
});
