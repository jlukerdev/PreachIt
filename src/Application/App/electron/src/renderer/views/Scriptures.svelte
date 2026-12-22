<!--
  Scriptures (§5.2). Pages:
    #/scriptures                    the 66 books, shaded by sermons citing each
    #/scriptures/45                 a book: chapter heat strip, its sermons
    #/scriptures/45/8               a chapter: strip, verse coverage, its sermons
    #/scriptures/passage?q=Jn 3:1-21  any passage (overlapping citations)
  Sermons are grouped "Preached from" (main text or reading) and "Also
  cited in", each with the matching references and their context sentences;
  ?sermon=12 opens one in the detail pane. Counts leave out archived
  and planned sermons, so a count is always what clicking it shows; planned
  ones citing the passage are listed apart, below.
-->
<script lang="ts">
  import BookOpen from '@lucide/svelte/icons/book-open';
  import TopBar from '../lib/shell/TopBar.svelte';
  import SplitView from '../lib/shell/SplitView.svelte';
  import Breadcrumbs from '../lib/components/Breadcrumbs.svelte';
  import Select from '../lib/components/Select.svelte';
  import LoadError from '../lib/components/LoadError.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import Button from '../lib/components/Button.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import BookGrid from '../lib/domain/BookGrid.svelte';
  import ChapterStrip from '../lib/domain/ChapterStrip.svelte';
  import VerseRibbon from '../lib/domain/VerseRibbon.svelte';
  import PassageBox from '../lib/domain/PassageBox.svelte';
  import PassageHitList from '../lib/domain/PassageHitList.svelte';
  import SermonDetail from '../lib/domain/SermonDetail.svelte';
  import LibraryState from './LibraryState.svelte';
  import { untrack } from 'svelte';
  import { bridge, db } from '../lib/api';
  import { app, canQuery } from '../lib/stores/app.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { addNavigationGuard, navigate, route, type Route } from '../lib/router.svelte';
  import { onShortcut } from '../lib/shortcuts';
  import { resultKeys } from '../lib/result-keys';
  import { bookHref, chapterHref } from '../lib/scripture-links';
  import { plural } from '../lib/format';
  import type { BookStat, ChapterStats, PassageResult, SearchSort, VerseStats } from '../lib/types';

  let { active }: { active: boolean } = $props();

  // ---- the page, from the route
  type Page =
    | { kind: 'books' }
    | { kind: 'book'; bookId: number }
    | { kind: 'chapter'; bookId: number; chapter: number }
    | { kind: 'passage'; q: string };

  function pageOf(r: Route): Page {
    const [first, second] = r.params;
    if (first === 'passage') return { kind: 'passage', q: r.query.q ?? '' };
    const bookId = Number(first);
    if (Number.isInteger(bookId) && bookId > 0) {
      const chapter = Number(second);
      return Number.isInteger(chapter) && chapter > 0 ? { kind: 'chapter', bookId, chapter } : { kind: 'book', bookId };
    }
    return { kind: 'books' };
  }

  let page = $state<Page>({ kind: 'books' });
  let selectedId = $state<number | null>(null);
  $effect(() => {
    if (!active || route.name !== 'scriptures') return;
    const next = pageOf(route);
    if (JSON.stringify(next) !== JSON.stringify(page)) page = next;
    selectedId = Number(route.query.sermon) || null;
  });

  // ---- data
  /** What the counts are of */
  const PREACHED = { planned: false };
  let books = $state<BookStat[]>([]);
  let booksError = $state<string | null>(null);
  let booksLoaded = $state(false);
  $effect(() => {
    void app.dataVersion;
    if (!canQuery()) return;
    db.scriptureBooks(PREACHED)
      .then((list) => {
        books = list;
        booksError = null;
        booksLoaded = true;
      })
      .catch((e: Error) => {
        booksError = e.message;
        booksLoaded = true;
      });
  });

  let sort = $state<SearchSort>('relevance');
  let passage = $state<PassageResult | null>(null);
  let chapters = $state<ChapterStats | null>(null);
  let verses = $state<VerseStats | null>(null);
  let pageError = $state<string | null>(null);
  let pageKey = $state('');
  let request = 0;

  // The page's sermons, its book's chapters and (for one chapter) its verses
  $effect(() => {
    const p = page;
    const s = sort;
    void app.dataVersion;
    if (!canQuery() || p.kind === 'books' || (p.kind === 'passage' && !p.q.trim())) return;
    const mine = ++request;
    const k = JSON.stringify(p);
    // Another page: the old one stays up (busy) until this one arrives, so
    // the strip and ribbon keep keyboard focus; read untracked, as it's written below
    if (k !== untrack(() => pageKey)) pageLoading = true;
    const params = p.kind === 'passage' ? { q: p.q } : p.kind === 'book' ? { bookId: p.bookId } : { bookId: p.bookId, chapter: p.chapter };
    db.scripturePassage({ ...params, sort: s })
      .then(async (result) => {
        // Strip and ribbon for the book/chapter the page (or a one-chapter passage) is in
        const one = result.refs.length === 1 ? result.refs[0] : null;
        const bookId = p.kind === 'passage' ? (one?.bookId ?? null) : p.bookId;
        const chapter = p.kind === 'chapter' ? p.chapter
          : p.kind === 'passage' && one && one.chapterStart === one.chapterEnd ? one.chapterStart : null;
        const [c, v] = await Promise.all([
          bookId !== null ? db.scriptureChapters(bookId, PREACHED) : Promise.resolve(null),
          bookId !== null && chapter !== null ? db.scriptureVerses(bookId, chapter, PREACHED) : Promise.resolve(null),
        ]);
        if (mine !== request) return;
        passage = result;
        chapters = c;
        verses = v;
        pageError = null;
        pageKey = k;
        pageLoading = false;
        keepFocus();
      })
      .catch((e: Error) => {
        if (mine !== request) return;
        pageError = e.message;
        pageKey = k;
        pageLoading = false;
        keepFocus();
      });
  });

  let pageLoading = $state(false);
  const preached = $derived(passage?.hits.filter((h) => !h.planned) ?? []);
  const planned = $derived(passage?.hits.filter((h) => h.planned) ?? []);
  const mains = $derived(preached.filter((h) => h.role === 'main').length);
  let view = $state<HTMLElement | null>(null);

  /** A page change that removed the focused element (book grid → book): the heading takes focus */
  function keepFocus() {
    requestAnimationFrame(() => {
      if (!active) return;
      const focused = document.activeElement;
      if (focused && focused !== document.body && document.contains(focused)) return;
      const heading = view?.querySelector<HTMLElement>('h1');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
    });
  }

  // ---- titles and breadcrumbs
  // The name from the book list, else from what the page loaded (a direct link
  // can arrive before the book list)
  const bookOf = (id: number) => {
    const book = books.find((b) => b.id === id);
    if (book) return book;
    if (chapters?.book.id === id) return chapters.book;
    const ref = passage?.refs.find((r) => r.bookId === id);
    return ref ? { id, name: ref.book } : null;
  };
  const one = $derived(passage && passage.refs.length === 1 ? passage.refs[0] : null);
  const title = $derived.by(() => {
    if (page.kind === 'books') return 'Scriptures';
    if (page.kind === 'book') return bookOf(page.bookId)?.name ?? 'Scriptures';
    if (page.kind === 'chapter') return `${bookOf(page.bookId)?.name ?? ''} ${page.chapter}`.trim();
    return passage?.display ?? page.q;
  });
  const crumbs = $derived.by(() => {
    const items: Array<{ label: string; href?: string }> = [{ label: 'Scriptures', href: '#/scriptures' }];
    if (page.kind === 'book') items.push({ label: bookOf(page.bookId)?.name ?? '…' });
    if (page.kind === 'chapter') {
      items.push({ label: bookOf(page.bookId)?.name ?? '…', href: bookHref(page.bookId) });
      items.push({ label: String(page.chapter) });
    }
    if (page.kind === 'passage') {
      if (one) {
        items.push({ label: one.book, href: bookHref(one.bookId) });
        if (one.chapterStart === one.chapterEnd) items.push({ label: String(one.chapterStart), href: chapterHref(one.bookId, one.chapterStart) });
      }
      items.push({ label: passage?.display ?? page.q });
    }
    return items;
  });
  const subject = $derived(page.kind === 'books' ? '' : page.kind === 'passage' ? 'this passage' : title);
  const highlight = $derived(
    page.kind === 'passage' && one && verses && one.chapterStart === one.chapterEnd
      ? { from: one.verseStart, to: one.verseEnd }
      : null,
  );
  const currentChapter = $derived(
    page.kind === 'chapter' ? page.chapter : page.kind === 'passage' && one && one.chapterStart === one.chapterEnd ? one.chapterStart : null,
  );
  const subtitle = $derived.by(() => {
    if (page.kind === 'books') {
      if (!booksLoaded || booksError) return undefined;
      return `${books.filter((b) => b.sermonCount).length} of 66 books cited`;
    }
    return passage && !pageError && !passage.error && !pageLoading ? plural(preached.length, 'sermon') : undefined;
  });

  // ---- selection and the pane
  let results = $state<HTMLElement | null>(null);
  let detailDirty = $state(false);

  function select(id: number) {
    if (id === selectedId) return;
    void navigate(route.path, { query: { ...route.query, sermon: id }, replace: true });
  }

  function openFromPane(id: number) {
    void navigate(route.path, { query: { ...route.query, sermon: id } });
  }

  async function closePane() {
    const id = selectedId;
    if (!(await navigate(route.path, { query: { ...route.query, sermon: null }, replace: true }))) return;
    (results?.querySelector<HTMLElement>(`[data-hit="${id}"]`) ?? passageInput)?.focus();
  }

  async function openDocument(id: number) {
    try {
      const outcome = await bridge().openDocument(id);
      if (!outcome.success) toast.error(outcome.error || 'Couldn’t open the document');
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  $effect(() =>
    addNavigationGuard(
      (next) =>
        detailDirty &&
        selectedId !== null &&
        (next === null ||
          (next.name === 'scriptures' &&
            (JSON.stringify(pageOf(next)) !== JSON.stringify(page) || (Number(next.query.sermon) || null) !== selectedId))),
    ),
  );

  let passageInput = $state<HTMLInputElement | null>(null);
  let passageText = $state('');
  $effect(() => {
    if (!active) return;
    const offFilter = onShortcut('focus-filter', () => {
      passageInput?.focus();
      passageInput?.select();
    });
    const offEscape = onShortcut('escape', () => {
      if (selectedId === null) return false;
      void closePane();
    });
    return () => {
      offFilter();
      offEscape();
    };
  });
</script>

<div class="view" bind:this={view}>
  <TopBar {title} {subtitle}>
    {#snippet above()}
      {#if page.kind !== 'books'}<Breadcrumbs items={crumbs} />{/if}
    {/snippet}
  </TopBar>

  <LibraryState>
    {#if page.kind === 'books'}
      <div class="scroll">
        <div class="page">
          <div class="toolbar">
            <PassageBox bind:value={passageText} bind:input={passageInput} />
            <p class="legend subtle">
              Shaded by the number of sermons citing each book; the second number counts sermons with a main text there.
              Books never cited are dimmed.
            </p>
          </div>
          {#if booksError}
            <LoadError title="Couldn’t load the books" message={booksError} stale={books.length > 0} />
          {/if}
          {#if booksError && books.length === 0}
            <span></span>
          {:else if !booksLoaded}
            <Skeleton lines={8} height="48px" />
          {:else if books.length === 0}
            <EmptyState icon={BookOpen} title="No Bible book data">Upgrade the database from Settings or the banner above.</EmptyState>
          {:else}
            {#if !books.some((b) => b.sermonCount)}
              <InlineAlert kind="info" title="No scripture references yet">
                Books fill in as sermons are indexed: each one’s main texts and the passages it cites.
                {#snippet actions()}<Button size="sm" href="#/indexing">Go to Indexing</Button>{/snippet}
              </InlineAlert>
            {/if}
            <BookGrid {books} />
          {/if}
        </div>
      </div>
    {:else}
      <div class="content">
        <SplitView open={selectedId !== null} label="Sermon details" storageKey="preachit.scriptureDetailWidth">
          {#snippet main()}
            <div class="scroll">
              <div class="page" class:busy={pageLoading} aria-busy={pageLoading ? 'true' : undefined}>
                <div class="toolbar">
                  <PassageBox bind:value={passageText} bind:input={passageInput} />
                </div>
                {#if page.kind === 'passage' && !page.q.trim()}
                  <EmptyState icon={BookOpen} title="Which passage?">Type a reference above, such as John 3:16 or Psalm 23.</EmptyState>
                {:else if pageError}
                  {#if /^Unknown book id: |^Invalid passage position|^.+ has no chapter \d+$/.test(pageError)}
                    <EmptyState icon={BookOpen} title="There’s no such passage">
                      This link points to a book or chapter that isn’t in the Bible ({pageError}).
                      {#snippet actions()}<Button href="#/scriptures">Browse all books</Button>{/snippet}
                    </EmptyState>
                  {:else}
                    <LoadError title="Couldn’t open this passage" message={pageError} />
                  {/if}
                {:else if !passage}
                  <Skeleton lines={6} height="44px" />
                {:else if passage.error}
                  <EmptyState icon={BookOpen} title="“{page.kind === 'passage' ? page.q : ''}” isn’t a passage">
                    {passage.error}. Try a reference such as John 3:16, Rom 8:28-30 or Psalm 23.
                  </EmptyState>
                {:else}
                  {#if chapters && (page.kind !== 'passage' || one)}
                    <section class="block" aria-label="Chapters">
                      <ChapterStrip stats={chapters} current={currentChapter} />
                    </section>
                  {/if}
                  {#if verses}
                    <section class="block">
                      <VerseRibbon stats={verses} {highlight} />
                    </section>
                  {/if}
                  <div class="results-head">
                    <p class="summary tabular">
                      {#if preached.length}
                        {plural(preached.length, 'sermon')} {preached.length === 1 ? 'cites' : 'cite'} {page.kind === 'passage' ? passage.display : title}{mains ? `; ${mains} as a main text` : ''}.
                      {:else}
                        No {planned.length ? 'preached sermon' : 'sermon'} cites {page.kind === 'passage' ? passage.display : title} yet.
                      {/if}
                    </p>
                    {#if passage.total > 1}
                      <Select
                        label="Sort"
                        hideLabel
                        bind:value={sort}
                        options={[
                          { value: 'relevance', label: 'Best match' },
                          { value: 'newest', label: 'Newest first' },
                          { value: 'oldest', label: 'Oldest first' },
                        ]}
                      />
                    {/if}
                  </div>
                  {#if passage.total}
                    <div class="results" bind:this={results} use:resultKeys={{ onopen: openDocument }}>
                      {#if preached.length}<PassageHitList hits={preached} {selectedId} onselect={select} grouped {subject} />{/if}
                      {#if planned.length}<PassageHitList hits={planned} {selectedId} onselect={select} heading="Planned" />{/if}
                    </div>
                  {/if}
                {/if}
              </div>
            </div>
          {/snippet}
          {#snippet detail()}
            {#if selectedId !== null}
              <SermonDetail sermonId={selectedId} {active} bind:dirty={detailDirty} onclose={closePane} onopen={openFromPane} />
            {/if}
          {/snippet}
        </SplitView>
      </div>
    {/if}
  </LibraryState>
</div>

<style>
  .view {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .content {
    flex: 1;
    min-height: 0;
  }
  .scroll {
    flex: 1;
    min-height: 0;
    height: 100%;
    overflow-y: auto;
  }
  .page {
    max-width: 1080px;
    padding: var(--space-4) var(--space-6) var(--space-8);
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--space-4) var(--space-6);
  }
  .legend {
    flex: 1 1 280px;
    margin: var(--space-5) 0 0;
    font-size: var(--text-12);
    max-width: 480px;
  }
  .busy {
    opacity: 0.6;
    transition: opacity var(--motion-fast) var(--ease-standard);
  }
  .block {
    padding: var(--space-3);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    background: var(--bg-surface);
  }
  .results-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
  }
  .summary {
    margin: 0;
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
</style>
