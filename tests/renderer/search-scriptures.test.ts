// Phase 3 against a fake main process: the Search page (as you type,
// passage + text sections, "did you mean", selection, keyboard), the ⌘K
// palette, the Scriptures pages (book, chapter, passage; strip and verse
// ribbon), the passage box, and the helpers behind them.
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/svelte';
import Search from '../../src/Application/App/electron/src/renderer/views/Search.svelte';
import Scriptures from '../../src/Application/App/electron/src/renderer/views/Scriptures.svelte';
import CommandPalette from '../../src/Application/App/electron/src/renderer/lib/shell/CommandPalette.svelte';
import PassageBox from '../../src/Application/App/electron/src/renderer/lib/domain/PassageBox.svelte';
import PassageHitList from '../../src/Application/App/electron/src/renderer/lib/domain/PassageHitList.svelte';
import { app } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { palette, openPalette } from '../../src/Application/App/electron/src/renderer/lib/stores/palette.svelte';
import {
  searchState,
  toFilters,
  activeSearchFilters,
  addRecentSearch,
  recentSearches,
  clearRecentSearches,
  searchExamples,
  setSearchExamplesHidden,
  EMPTY_SEARCH_FILTERS,
} from '../../src/Application/App/electron/src/renderer/lib/stores/search.svelte';
import { route, startRouter } from '../../src/Application/App/electron/src/renderer/lib/router.svelte';
import { pageForRefs, passageHref } from '../../src/Application/App/electron/src/renderer/lib/scripture-links';
import { roving } from '../../src/Application/App/electron/src/renderer/lib/roving';
import type {
  PassageHit,
  PassageRef,
  SearchResult,
  SermonRow,
  TextHit,
  VerseStats,
} from '../../src/Application/App/electron/src/renderer/lib/types';

const tick = () => new Promise((r) => setTimeout(r, 0));

function row(id: number, overrides: Partial<SermonRow> = {}): SermonRow {
  return {
    id,
    title: `Sermon ${id}`,
    filename: `s${id}.docx`,
    preachedDate: '2024-01-07',
    year: 2024,
    preachedLocation: 'OGBC',
    seriesId: null,
    seriesName: null,
    seriesOrder: null,
    archived: false,
    planned: false,
    edited: false,
    editedFields: [],
    mainTexts: [],
    topics: [],
    bookIds: [45],
    ...overrides,
  };
}

function passageHit(id: number, role: PassageHit['role'], ref: string, overrides: Partial<SermonRow> = {}): PassageHit {
  return {
    ...row(id, overrides),
    role,
    coverage: 1,
    relevance: 1,
    width: 3,
    matches: [{ ref, role, context: `Context for ${id}`, ordinal: 1, coverage: 1, relevance: 1, width: 3 }],
  };
}

function textHit(id: number, snippet: string): TextHit {
  return { ...row(id), snippet, matchedIn: ['body', 'summary'], score: -1 };
}

const ROMANS_8: PassageRef = {
  bookId: 45, book: 'Romans', chapterStart: 8, verseStart: 1, chapterEnd: 8, verseEnd: 39,
  startIdx: 45008001, endIdx: 45008039, startOrd: 1, endOrd: 39, display: 'Romans 8',
};

function searchResult(q: string): SearchResult {
  if (q.startsWith('rom 8')) {
    return {
      query: { q, passage: 'Romans 8', text: 'grace' },
      passage: {
        refs: [ROMANS_8], display: 'Romans 8', error: null,
        hits: [passageHit(1, 'main', 'Romans 8:28-30'), passageHit(9, 'supporting', 'Romans 8:28')],
        total: 2, byRole: { main: 1, reading: 0, supporting: 1, mention: 0 }, passageTotal: 5, textFilter: 'grace',
      },
      text: { hits: [textHit(7, 'teaches us <mark>grace</mark>')], total: 1, mode: 'all', suggestion: null },
      entities: { topics: [{ name: 'Grace', count: 2 }], series: [] },
      facets: { source: 'text', years: [{ value: 2024, count: 1 }], locations: [{ value: 'OGBC', count: 1 }], series: [], books: [] },
    };
  }
  if (q === 'salvaton') {
    return {
      query: { q, passage: null, text: q }, passage: null,
      text: { hits: [], total: 0, mode: 'all', suggestion: 'salvation' },
      entities: { topics: [], series: [] }, facets: null,
    };
  }
  return {
    query: { q, passage: null, text: q }, passage: null,
    text: { hits: [textHit(3, `about <mark>${q}</mark>`)], total: 1, mode: 'all', suggestion: null },
    entities: { topics: [], series: [] },
    facets: { source: 'text', years: [], locations: [], series: [], books: [] },
  };
}

const VERSES: VerseStats = {
  book: { id: 45, name: 'Romans' }, chapter: 8, verseCount: 39, wholeChapter: 2,
  verses: Array.from({ length: 39 }, (_, i) => ({
    verse: i + 1, sermonCount: i === 27 ? 5 : 2, mainCount: i === 27 ? 1 : 0, specificCount: i === 27 ? 3 : 0,
  })),
};

const api = {
  v2: {
    search: vi.fn(async (params: { q: string }) => ({ success: true, data: searchResult(params.q) })),
    scripturePassage: vi.fn(async (params: { q?: string; bookId?: number; chapter?: number }) => {
      if (params.q === 'nonsense') {
        return { success: true, data: { refs: [], display: null, error: 'No book name recognised in "nonsense"', hits: [], total: 0, byRole: { main: 0, reading: 0, supporting: 0, mention: 0 } } };
      }
      const refs = [params.q ? { ...ROMANS_8, verseStart: 28, verseEnd: 30, display: 'Romans 8:28-30' } : ROMANS_8];
      return {
        success: true,
        data: {
          refs, display: refs[0].display, error: null,
          hits: [passageHit(1, 'main', 'Romans 8:28-30'), passageHit(2, 'supporting', 'Romans 8'), passageHit(9, 'mention', 'Romans 8:28')],
          total: 3, byRole: { main: 1, reading: 0, supporting: 1, mention: 1 },
        },
      };
    }),
    scriptureBooks: vi.fn(async () => ({
      success: true,
      data: [
        { id: 1, name: 'Genesis', testament: 'OT', chapterCount: 50, sermonCount: 0, mainCount: 0 },
        { id: 45, name: 'Romans', testament: 'NT', chapterCount: 16, sermonCount: 5, mainCount: 1 },
      ],
    })),
    scriptureChapters: vi.fn(async () => ({
      success: true,
      data: {
        book: { id: 45, name: 'Romans', testament: 'NT', chapterCount: 16, sermonCount: 5, mainCount: 1 },
        chapters: Array.from({ length: 16 }, (_, i) => ({ chapter: i + 1, sermonCount: i === 7 ? 5 : 1, mainCount: 0 })),
      },
    })),
    scriptureVerses: vi.fn(async () => ({ success: true, data: VERSES })),
    scriptureParse: vi.fn(async (text: string) => {
      if (/^rom(ans)? 8$/i.test(text.trim())) return { success: true, data: { refs: [ROMANS_8], display: 'Romans 8', rest: null, error: null } };
      if (/^rom 8:28/i.test(text.trim())) {
        const ref = { ...ROMANS_8, verseStart: 28, verseEnd: 28, display: 'Romans 8:28' };
        return { success: true, data: { refs: [ref], display: 'Romans 8:28', rest: null, error: null } };
      }
      return { success: true, data: { refs: [], display: null, rest: null, error: 'No book name recognised' } };
    }),
    sermonDetail: vi.fn(async () => ({ success: true, data: null })),
    listLocations: vi.fn(async () => ({ success: true, data: [] })),
  },
  openDocument: vi.fn(async () => ({ success: true })),
};

async function goTo(hash: string) {
  startRouter('/overview');
  history.replaceState(null, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await tick();
}

beforeEach(async () => {
  cleanup();
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  Object.assign(app, {
    ready: true,
    connected: true,
    schema: { version: 5, required: 5, needsUpgrade: false, newerThanApp: false },
    info: { platform: 'darwin' },
  });
  searchState.q = '';
  searchState.filters = { ...EMPTY_SEARCH_FILTERS };
  searchState.sort = 'relevance';
  searchState.scrollTop = 0;
  palette.open = false;
  clearRecentSearches();
  setSearchExamplesHidden(false);
  vi.clearAllMocks();
});

describe('helpers', () => {
  it('pageForRefs: a whole book or chapter has its own page, anything else is a passage', () => {
    expect(pageForRefs([{ ...ROMANS_8, display: 'Romans' }])).toBe('#/scriptures/45');
    expect(pageForRefs([ROMANS_8])).toBe('#/scriptures/45/8');
    expect(pageForRefs([{ ...ROMANS_8, display: 'Romans 8:28' }])).toBe('#/scriptures/passage?q=Romans+8%3A28');
    expect(pageForRefs([ROMANS_8, { ...ROMANS_8, chapterStart: 12, display: 'Romans 12' }])).toBe(
      '#/scriptures/passage?q=Romans+8%3B+Romans+12',
    );
    expect(passageHref('John 3:16', { sermon: 4 })).toBe('#/scriptures/passage?q=John+3%3A16&sermon=4');
  });

  it('search filters map to query-layer filters; recent searches dedupe, newest first', () => {
    const f = { ...EMPTY_SEARCH_FILTERS, year: 2024, testament: 'NT' as const, includeArchived: true };
    expect(toFilters(f)).toEqual({ year: 2024, testament: 'NT', includeArchived: true });
    expect(activeSearchFilters(f)).toBe(3);
    addRecentSearch('grace');
    addRecentSearch('Rom 8');
    addRecentSearch('GRACE ');
    expect(recentSearches.items).toEqual(['GRACE', 'Rom 8']);
    expect(JSON.parse(localStorage.getItem('preachit.recentSearches') ?? '[]')).toEqual(['GRACE', 'Rom 8']);
  });

  it('roving focus: one Tab stop, arrows move it', async () => {
    const nav = document.createElement('nav');
    for (const n of [1, 2, 3]) {
      const a = document.createElement('a');
      a.href = `#${n}`;
      a.textContent = String(n);
      a.dataset.roving = '';
      if (n === 2) a.setAttribute('aria-current', 'page');
      nav.append(a);
    }
    document.body.append(nav);
    const handle = roving(nav);
    const links = [...nav.querySelectorAll('a')];
    expect(links.map((a) => a.tabIndex)).toEqual([-1, 0, -1]);
    links[1].focus();
    await fireEvent.keyDown(links[1], { key: 'ArrowRight' });
    expect(document.activeElement).toBe(links[2]);
    await fireEvent.keyDown(links[2], { key: 'Home' });
    expect(document.activeElement).toBe(links[0]);
    expect(links.map((a) => a.tabIndex)).toEqual([0, -1, -1]);
    handle.destroy();
    nav.remove();
  });
});

describe('PassageHitList', () => {
  it('groups by role, links every reference, and shows all on request', async () => {
    const onselect = vi.fn();
    const hits = [
      passageHit(1, 'main', 'Romans 8:28-30', { mainTexts: ['Romans 8:28-30'] }),
      passageHit(2, 'reading', 'Romans 8:1'),
      passageHit(3, 'supporting', 'Romans 8:5', { mainTexts: ['John 3:16'] }),
      passageHit(4, 'mention', 'Romans 8:9'),
    ];
    render(PassageHitList, { hits, onselect, grouped: true, subject: 'Romans 8', limit: 1 });
    expect(screen.getByRole('heading', { name: /Preached from Romans 8/ }).textContent).toContain('2');
    expect(screen.getByRole('heading', { name: /Also cited in/ }).textContent).toContain('2');
    // The sermon's other main text, not the one that matched
    expect(screen.getByRole('link', { name: 'John 3:16' }).getAttribute('href')).toBe('#/scriptures/passage?q=John+3%3A16');
    expect(screen.getAllByText('Romans 8:28-30')).toHaveLength(1);
    // limit 1: one per group until Show all
    expect(screen.queryByText('Sermon 2')).toBeNull();
    await fireEvent.click(screen.getAllByRole('button', { name: /Show all 2 sermons/ })[0]);
    expect(screen.getByText('Sermon 2')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: /Sermon 1/ }));
    expect(onselect).toHaveBeenCalledWith(1);
  });

  it('"Show all" moves focus to the first sermon it revealed; new hits start collapsed', async () => {
    const hits = [passageHit(1, 'supporting', 'Romans 8:1'), passageHit(2, 'supporting', 'Romans 8:2')];
    const view = render(PassageHitList, { hits, onselect: vi.fn(), limit: 1 });
    await fireEvent.click(screen.getByRole('button', { name: /Show all 2 sermons/ }));
    await tick();
    expect((document.activeElement as HTMLElement).dataset.hit).toBe('2');
    await view.rerender({ hits: [passageHit(3, 'supporting', 'John 3:1'), passageHit(4, 'supporting', 'John 3:2')], onselect: vi.fn(), limit: 1 });
    expect(screen.queryByText('Sermon 4')).toBeNull();
  });
});

describe('Search page', () => {
  it('searches as you type: passage section narrowed by text, text matches, chips', async () => {
    await goTo('#/search');
    render(Search, { active: true });
    const box = screen.getByRole('searchbox', { name: 'Search sermons' }) as HTMLInputElement;
    await fireEvent.input(box, { target: { value: 'rom 8 grace' } });
    expect(api.v2.search).not.toHaveBeenCalled(); // debounced
    await waitFor(() => expect(api.v2.search).toHaveBeenCalledWith({ q: 'rom 8 grace', filters: {}, sort: 'relevance', limit: 50 }));
    expect(await screen.findByText('2 of 5 sermons also match “grace”')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open in Scriptures' }).getAttribute('href')).toBe('#/scriptures/45/8');
    expect(screen.getByRole('link', { name: /Grace/ }).getAttribute('href')).toBe('#/topics?t=Grace');
    expect(screen.getByText('grace', { selector: 'mark' })).toBeTruthy();
    // The address follows the query (replace, not a history entry)
    await waitFor(() => expect(route.query.q).toBe('rom 8 grace'));
    expect(screen.getByRole('status').textContent).toBe('2 passage matches, 1 text match');
    // One request per query: storing the result doesn't search again
    await new Promise((r) => setTimeout(r, 300));
    expect(api.v2.search).toHaveBeenCalledTimes(1);
  });

  it('↓ from the box reaches the results; ↑/↓ move and select; ⌘↵ opens the document', async () => {
    await goTo('#/search?q=rom%208%20grace');
    render(Search, { active: true });
    await screen.findByText('2 of 5 sermons also match “grace”');
    const box = screen.getByRole('searchbox', { name: 'Search sermons' });
    await fireEvent.keyDown(box, { key: 'ArrowDown' });
    const first = document.activeElement as HTMLElement;
    expect(first.dataset.hit).toBe('1');
    await fireEvent.keyDown(first, { key: 'ArrowDown' });
    await waitFor(() => expect(route.query.sermon).toBe('9'));
    expect((document.activeElement as HTMLElement).dataset.hit).toBe('9');
    await fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Enter', metaKey: true });
    expect(api.openDocument).toHaveBeenCalledWith(9);
    // ↑ from the first result goes back to the box
    await fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowUp' });
    await fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(box);
  });

  it('offers "did you mean" and searches it when clicked', async () => {
    await goTo('#/search?q=salvaton');
    render(Search, { active: true });
    const button = await screen.findByRole('button', { name: 'salvation' });
    expect(screen.getByText(/No sermon contains “salvaton”/)).toBeTruthy();
    await fireEvent.click(button);
    await waitFor(() => expect(api.v2.search).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'salvation' })));
  });

  it('filters and sort go to the query; the empty box shows examples and recent searches', async () => {
    addRecentSearch('hope');
    await goTo('#/search');
    render(Search, { active: true });
    expect(screen.getByRole('button', { name: 'hope' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Rom 8' }));
    await waitFor(() => expect(api.v2.search).toHaveBeenCalledWith(expect.objectContaining({ q: 'Rom 8' })));
    searchState.filters.testament = 'OT';
    searchState.sort = 'newest';
    await waitFor(() =>
      expect(api.v2.search).toHaveBeenLastCalledWith({ q: 'Rom 8', filters: { testament: 'OT' }, sort: 'newest', limit: 50 }),
    );
  });
});

describe('Search examples', () => {
  it('Hide examples hides them, remembered on this computer; Show search examples brings them back', async () => {
    await goTo('#/search');
    const view = render(Search, { active: true });
    expect(screen.getByRole('button', { name: 'Rom 8' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Hide examples' }));
    expect(screen.queryByRole('button', { name: 'Rom 8' })).toBeNull();
    expect(localStorage.getItem('preachit.searchExamplesHidden')).toBe('1');
    // Focus isn't lost: it moves to the button that takes the place of the one pressed
    const show = screen.getByRole('button', { name: 'Show search examples' });
    await waitFor(() => expect(document.activeElement).toBe(show));

    // Still hidden after the page is shown again
    view.unmount();
    render(Search, { active: true });
    expect(screen.queryByRole('button', { name: 'Rom 8' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Show search examples' }));
    expect(screen.getByRole('button', { name: 'Rom 8' })).toBeTruthy();
    expect(searchExamples.hidden).toBe(false);
    expect(localStorage.getItem('preachit.searchExamplesHidden')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Hide examples' })));
  });

  it('hiding the examples leaves recent searches', async () => {
    addRecentSearch('hope');
    setSearchExamplesHidden(true);
    await goTo('#/search');
    render(Search, { active: true });
    expect(screen.getByRole('button', { name: 'hope' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Rom 8' })).toBeNull();
  });
});

describe('search palette', () => {
  it('opens on demand, searches as you type, and ↵ opens the sermon on the Search page', async () => {
    await goTo('#/overview');
    render(CommandPalette);
    openPalette();
    await tick();
    const box = screen.getByRole('combobox', { name: 'Search sermons' });
    expect(document.activeElement).toBe(box);
    await fireEvent.input(box, { target: { value: 'rom 8 grace' } });
    await waitFor(() => expect(api.v2.search).toHaveBeenCalledWith({ q: 'rom 8 grace', filters: {}, limit: 8 }));
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(6));
    const options = screen.getAllByRole('option');
    // passage hits, "Open Romans 8 in Scriptures", text hits, the topic, "See all"
    expect(options.map((o) => o.textContent?.replace(/\s+/g, ' ').trim().slice(0, 18))).toEqual([
      'Sermon 1 Main text', 'Sermon 9 Supportin', 'Open Romans 8 in S', 'Sermon 7 teaches u', 'Grace', 'See all results fo',
    ]);
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    await fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(box.getAttribute('aria-activedescendant')).toBe(options[1].id);
    await fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(location.hash).toBe('#/search?q=rom+8+grace&sermon=9'));
    expect(palette.open).toBe(false);
    expect(recentSearches.items).toEqual(['rom 8 grace']);
  });

  it('⌘↵ opens the document without leaving', async () => {
    render(CommandPalette);
    openPalette();
    await tick();
    const box = screen.getByRole('combobox', { name: 'Search sermons' });
    await fireEvent.input(box, { target: { value: 'grace' } });
    await screen.findByText('Sermon 3');
    await fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    expect(api.openDocument).toHaveBeenCalledWith(3);
    expect(palette.open).toBe(true);
  });
});

describe('Scriptures', () => {
  it('the book grid dims books never cited and links each book', async () => {
    await goTo('#/scriptures');
    render(Scriptures, { active: true });
    const romans = await screen.findByRole('link', { name: /Romans/ });
    expect(romans.getAttribute('href')).toBe('#/scriptures/45');
    expect(screen.getByRole('link', { name: /Genesis/ }).classList.contains('zero')).toBe(true);
  });

  it('a chapter page: strip with the current chapter, verse ribbon, role groups', async () => {
    await goTo('#/scriptures/45/8');
    render(Scriptures, { active: true });
    await waitFor(() => expect(api.v2.scripturePassage).toHaveBeenCalledWith({ bookId: 45, chapter: 8, sort: 'relevance' }));
    await screen.findByRole('navigation', { name: 'Verses of Romans 8' });
    await new Promise((r) => setTimeout(r, 50));
    expect(api.v2.scripturePassage).toHaveBeenCalledTimes(1);
    const strip = await screen.findByRole('navigation', { name: 'Chapters of Romans' });
    const current = within(strip).getAllByRole('link').find((a) => a.getAttribute('aria-current') === 'page');
    expect(current?.getAttribute('href')).toBe('#/scriptures/45/8');
    expect(api.v2.scriptureVerses).toHaveBeenCalledWith(45, 8, { filters: { planned: false } });
    const ribbon = screen.getByRole('navigation', { name: 'Verses of Romans 8' });
    const bars = within(ribbon).getAllByRole('link');
    expect(bars).toHaveLength(39);
    expect(bars[27].getAttribute('href')).toBe('#/scriptures/passage?q=Romans+8%3A28');
    expect(bars[27].getAttribute('title')).toBe('Romans 8:28: 5 sermons, 3 citing it specifically');
    expect(screen.getByText(/bars leave out 2 sermons citing the whole chapter/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Preached from Romans 8/ }).textContent).toContain('1');
    expect(screen.getByRole('heading', { name: /Also cited in/ }).textContent).toContain('2');
  });

  it('lists planned sermons apart from the ones it counts', async () => {
    const hits = [passageHit(1, 'main', 'Romans 8:28'), passageHit(2, 'main', 'Romans 8', { planned: true })];
    api.v2.scripturePassage.mockResolvedValueOnce({
      success: true,
      data: { refs: [ROMANS_8], display: 'Romans 8', error: null, hits, total: 2, byRole: { main: 2, reading: 0, supporting: 0, mention: 0 } },
    } as never);
    await goTo('#/scriptures/45/8');
    render(Scriptures, { active: true });
    await screen.findByText('1 sermon cites Romans 8; 1 as a main text.');
    const planned = screen.getByRole('region', { name: 'Planned' });
    expect(within(planned).getByRole('button', { name: /Sermon 2/ })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Preached from Romans 8' })).queryByRole('button', { name: /Sermon 2/ })).toBeNull();
  });

  it('a passage page reads the query; an unreadable one says why', async () => {
    await goTo('#/scriptures/passage?q=Rom%208%3A28-30');
    render(Scriptures, { active: true });
    await waitFor(() => expect(api.v2.scripturePassage).toHaveBeenCalledWith({ q: 'Rom 8:28-30', sort: 'relevance' }));
    expect(await screen.findByRole('heading', { name: 'Romans 8:28-30', level: 1 })).toBeTruthy();
    // Selecting a sermon puts it in the address (the pane)
    await fireEvent.click(screen.getByRole('button', { name: /Sermon 2/ }));
    await waitFor(() => expect(route.query.sermon).toBe('2'));

    cleanup();
    await goTo('#/scriptures/passage?q=nonsense');
    render(Scriptures, { active: true });
    expect(await screen.findByText(/isn’t a passage/)).toBeTruthy();
  });

  it('the passage box previews and opens a chapter on its own page', async () => {
    await goTo('#/scriptures');
    render(PassageBox);
    const box = screen.getByRole('textbox', { name: 'Find passage' });
    await fireEvent.input(box, { target: { value: 'rom 8' } });
    expect(await screen.findByText('Opens Romans 8')).toBeTruthy();
    await fireEvent.submit(box.closest('form') as HTMLFormElement);
    await waitFor(() => expect(location.hash).toBe('#/scriptures/45/8'));

    await fireEvent.input(box, { target: { value: 'gibberish' } });
    await fireEvent.submit(box.closest('form') as HTMLFormElement);
    expect(await screen.findByText('No book name recognised')).toBeTruthy();
    expect(box.getAttribute('aria-invalid')).toBe('true');
  });
});
