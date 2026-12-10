<!--
  Search (§5.1): one box for passages and words. A reference at the start of
  the query ("rom 8 suffering") gives the passage section, narrowed by the
  words after it; the words are searched in the sermons' text, ranked, with
  highlighted snippets. Topic and series names that match come as chips.
  Filters and sort apply to both. #/search?q=…&sermon=12 (the pane).
  Query, filters, sort and scroll position live in stores/search, so leaving
  and coming back finds everything as it was.
-->
<script lang="ts">
  import SearchIcon from '@lucide/svelte/icons/search';
  import FilterX from '@lucide/svelte/icons/filter-x';
  import BookOpen from '@lucide/svelte/icons/book-open';
  import History from '@lucide/svelte/icons/history';
  import EyeOff from '@lucide/svelte/icons/eye-off';
  import Lightbulb from '@lucide/svelte/icons/lightbulb';
  import TopBar from '../lib/shell/TopBar.svelte';
  import SplitView from '../lib/shell/SplitView.svelte';
  import SearchField from '../lib/components/SearchField.svelte';
  import Combobox from '../lib/components/Combobox.svelte';
  import Select from '../lib/components/Select.svelte';
  import Switch from '../lib/components/Switch.svelte';
  import Button from '../lib/components/Button.svelte';
  import Chip from '../lib/components/Chip.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import Kbd from '../lib/components/Kbd.svelte';
  import PassageHitList from '../lib/domain/PassageHitList.svelte';
  import TextHitList from '../lib/domain/TextHitList.svelte';
  import SermonDetail from '../lib/domain/SermonDetail.svelte';
  import LibraryState from './LibraryState.svelte';
  import { bridge, db } from '../lib/api';
  import { app, canQuery } from '../lib/stores/app.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import {
    searchState,
    toFilters,
    activeSearchFilters,
    EMPTY_SEARCH_FILTERS,
    recentSearches,
    addRecentSearch,
    clearRecentSearches,
    searchExamples,
    setSearchExamplesHidden,
  } from '../lib/stores/search.svelte';
  import { addNavigationGuard, href, navigate, route } from '../lib/router.svelte';
  import { topicsHref } from '../lib/topic-links';
  import { onShortcut } from '../lib/shortcuts';
  import { resultKeys, resultButtons } from '../lib/result-keys';
  import { pageForRefs } from '../lib/scripture-links';
  import { tick, untrack } from 'svelte';
  import { plural, shortcutLabel } from '../lib/format';
  import type { SearchResult, SearchSort } from '../lib/types';

  let { active }: { active: boolean } = $props();

  const PAGE = 50;
  const DEBOUNCE_MS = 150;
  const PASSAGE_PREVIEW = 6;

  let input = $state<HTMLInputElement | null>(null);
  let scroller = $state<HTMLElement | null>(null);
  let results = $state<HTMLElement | null>(null);
  let result = $state<SearchResult | null>(null);
  let resultKey = $state('');
  let loading = $state(false);
  let error = $state<string | null>(null);
  let limit = $state(PAGE);
  let selectedId = $state<number | null>(null);
  let detailDirty = $state(false);
  let request = 0;

  // ---- the route: ?q= from links and the palette, ?sermon= for the pane
  let routeQ: string | undefined;
  $effect(() => {
    if (!active || route.name !== 'search') return;
    const q = route.query.q ?? '';
    if (q !== routeQ) {
      routeQ = q;
      if (q !== searchState.q) searchState.q = q;
    }
    selectedId = Number(route.query.sermon) || null;
  });

  /** Keep the address in step with the query (replace: typing isn't history) */
  function syncRoute(q: string) {
    if (route.name !== 'search' || (route.query.q ?? '') === q) return;
    routeQ = q;
    void navigate('/search', { query: { q, sermon: selectedId }, replace: true });
  }

  // ---- searching: as you type (debounced), and again when the data changes
  const filters = $derived(toFilters(searchState.filters));
  const key = $derived(JSON.stringify([searchState.q.trim(), filters, searchState.sort]));

  $effect(() => {
    const q = searchState.q;
    const k = key;
    const f = filters;
    const sort = searchState.sort;
    void app.dataVersion;
    if (!canQuery()) return;
    // A new search starts at the first page; a refresh keeps what was shown
    // (read untracked: run() writes them, which must not search again)
    const size = untrack(() => (k === resultKey ? limit : PAGE));
    // The address follows every keystroke (replace: cheap), the search waits
    untrack(() => syncRoute(q.trim() ? q : ''));
    const timer = setTimeout(() => void run(q, f, sort, size, k), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  });

  async function run(q: string, f: ReturnType<typeof toFilters>, sort: SearchSort, size: number, k: string) {
    const mine = ++request;
    if (!q.trim()) {
      result = null;
      resultKey = k;
      error = null;
      loading = false;
      return;
    }
    loading = true;
    try {
      const next = await db.search({ q, filters: f, sort, limit: size });
      if (mine !== request) return;
      const fresh = k !== resultKey;
      result = next;
      limit = size;
      resultKey = k;
      error = null;
      if (fresh && scroller) {
        scroller.scrollTop = 0;
        searchState.scrollTop = 0;
      }
    } catch (e) {
      if (mine !== request) return;
      error = (e as Error).message;
    } finally {
      if (mine === request) loading = false;
    }
  }

  async function showMore() {
    if (!result) return;
    await run(searchState.q, filters, searchState.sort, Math.min(500, limit + PAGE), key);
  }

  // ---- scroll position survives leaving the view
  $effect(() => {
    if (!active) return;
    const el = scroller;
    if (!el) return;
    requestAnimationFrame(() => (el.scrollTop = searchState.scrollTop));
  });
  function onscroll() {
    if (active && scroller) searchState.scrollTop = scroller.scrollTop;
  }

  // ---- coming to the view: the box takes focus (unless something in it has it)
  $effect(() => {
    if (!active) return;
    const view = input?.closest('[data-view]');
    if (input && !view?.contains(document.activeElement)) input.focus();
  });

  // ---- selection and the pane
  function select(id: number) {
    addRecentSearch(searchState.q);
    if (id === selectedId) return;
    void navigate('/search', { query: { q: searchState.q.trim() ? searchState.q : undefined, sermon: id }, replace: true });
  }

  function openFromPane(id: number) {
    void navigate('/search', { query: { q: searchState.q.trim() ? searchState.q : undefined, sermon: id } });
  }

  async function closePane() {
    const id = selectedId;
    const q = searchState.q.trim() ? searchState.q : undefined;
    if (!(await navigate('/search', { query: { q }, replace: true }))) return;
    const button = results?.querySelector<HTMLElement>(`[data-hit="${id}"]`) ?? null;
    (button ?? input)?.focus();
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
        (next === null || (next.name === 'search' && (Number(next.query.sermon) || null) !== selectedId)),
    ),
  );

  $effect(() => {
    if (!active) return;
    const focus = () => {
      input?.focus();
      input?.select();
    };
    const offSearch = onShortcut('focus-search', focus);
    const offFilter = onShortcut('focus-filter', focus);
    const offEscape = onShortcut('escape', () => {
      if (selectedId === null) return false;
      void closePane();
    });
    return () => {
      offSearch();
      offFilter();
      offEscape();
    };
  });

  function fieldKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowDown') {
      const first = results ? resultButtons(results)[0] : null;
      if (first) {
        event.preventDefault();
        first.focus();
      }
    } else if (event.key === 'Enter') {
      addRecentSearch(searchState.q);
    }
  }

  function useQuery(q: string) {
    searchState.q = q;
    input?.focus();
  }

  // ---- the "Try" examples, which can be hidden and shown again
  const EXAMPLES: Array<[string, string]> = [
    ['Rom 8', 'every sermon citing Romans 8'],
    ['Jn 3:16-21', 'overlapping passages too'],
    ['rom 8 suffering', 'a passage narrowed by a word'],
    ['forgiv', 'words as you type them'],
    ['"prodigal son" -elder', 'a phrase, leaving a word out'],
    ['grace OR mercy', 'either word'],
  ];
  let hideExamplesButton = $state<HTMLButtonElement | HTMLAnchorElement | null>(null);
  let showExamplesButton = $state<HTMLButtonElement | HTMLAnchorElement | null>(null);
  // Focus moves to the button that takes the pressed one's place, so it isn't lost
  async function toggleExamples(hidden: boolean) {
    setSearchExamplesHidden(hidden);
    await tick();
    (hidden ? showExamplesButton : hideExamplesButton)?.focus();
  }

  function clearFilters() {
    searchState.filters = { ...EMPTY_SEARCH_FILTERS };
  }

  // ---- filter options: the facets of the current results, keeping the chosen value
  const facets = $derived(result?.facets ?? null);
  const yearOptions = $derived.by(() => {
    const years = facets?.years ?? [];
    const chosen = searchState.filters.year;
    const list = years.map((y) => ({ value: String(y.value), label: `${y.value} (${y.count})` }));
    if (chosen !== null && !years.some((y) => y.value === chosen)) list.unshift({ value: String(chosen), label: `${chosen} (0)` });
    return [{ value: '', label: 'Any year' }, ...list];
  });
  const locationOptions = $derived.by(() => {
    const list = (facets?.locations ?? []).map((l) => ({ value: l.value, label: l.value, count: l.count }));
    const chosen = searchState.filters.location;
    if (chosen !== null && !list.some((o) => o.value === chosen)) list.unshift({ value: chosen, label: chosen, count: 0 });
    return list;
  });
  const seriesOptions = $derived.by(() => {
    const list = (facets?.series ?? []).map((s) => ({ value: String(s.id), label: s.name, count: s.count }));
    const chosen = searchState.filters.seriesId;
    if (chosen !== null && !list.some((o) => o.value === String(chosen))) list.unshift({ value: String(chosen), label: seriesNames.get(chosen) ?? `Series ${chosen}`, count: 0 });
    return list;
  });
  const bookOptions = $derived.by(() => {
    const list = (facets?.books ?? []).map((b) => ({ value: String(b.id), label: b.name, count: b.count }));
    const chosen = searchState.filters.bookId;
    if (chosen !== null && !list.some((o) => o.value === String(chosen))) list.unshift({ value: String(chosen), label: bookNames.get(chosen) ?? `Book ${chosen}`, count: 0 });
    return list;
  });
  // Names of chosen values that drop out of the facets
  const seriesNames = new Map<number, string>();
  const bookNames = new Map<number, string>();
  $effect(() => {
    for (const s of facets?.series ?? []) seriesNames.set(s.id, s.name);
    for (const b of facets?.books ?? []) bookNames.set(b.id, b.name);
  });

  const filtersOn = $derived(activeSearchFilters(searchState.filters));
  const hasQuery = $derived(searchState.q.trim().length > 0);
  const passage = $derived(result?.passage ?? null);
  const text = $derived(result?.text ?? null);
  const entities = $derived(result?.entities ?? null);
  const nothing = $derived(!!result && !passage?.total && !text?.total);
  const status = $derived.by(() => {
    if (!result || !hasQuery) return '';
    const parts = [];
    if (passage) parts.push(plural(passage.total, 'passage match', 'passage matches'));
    if (result.query.text) parts.push(plural(text?.total ?? 0, 'text match', 'text matches'));
    return parts.join(', ');
  });
  const mod = $derived(shortcutLabel('↵', app.info?.platform));
</script>

<div class="view">
  <TopBar title="Search" subtitle={status || undefined} showSearch={false} />
  <LibraryState>
    <div class="bar" role="search" aria-label="Search sermons">
      <div class="field">
        <SearchField
          label="Search sermons"
          placeholder="Search: a passage (Rom 8), words (forgiveness), or both…"
          shortcut={shortcutLabel('K', app.info?.platform)}
          bind:value={searchState.q}
          bind:input
          onkeydown={fieldKeydown}
        />
      </div>
      {#if hasQuery}
        <div class="filters">
          <Select
            label="Year"
            hideLabel
            value={searchState.filters.year === null ? '' : String(searchState.filters.year)}
            options={yearOptions}
            onchange={(v) => (searchState.filters.year = v ? Number(v) : null)}
          />
          <div class="combo">
            <Combobox label="Location" hideLabel placeholder="Any location" options={locationOptions} bind:value={searchState.filters.location} />
          </div>
          <div class="combo">
            <Combobox
              label="Series"
              hideLabel
              placeholder="Any series"
              options={seriesOptions}
              value={searchState.filters.seriesId === null ? null : String(searchState.filters.seriesId)}
              onchange={(v) => (searchState.filters.seriesId = v === null ? null : Number(v))}
            />
          </div>
          <div class="combo">
            <Combobox
              label="Book"
              hideLabel
              placeholder="Any book"
              options={bookOptions}
              value={searchState.filters.bookId === null ? null : String(searchState.filters.bookId)}
              onchange={(v) => (searchState.filters.bookId = v === null ? null : Number(v))}
            />
          </div>
          <Select
            label="Testament"
            hideLabel
            value={searchState.filters.testament ?? ''}
            options={[
              { value: '', label: 'Both testaments' },
              { value: 'OT', label: 'Old Testament' },
              { value: 'NT', label: 'New Testament' },
            ]}
            onchange={(v) => (searchState.filters.testament = v === 'OT' || v === 'NT' ? v : null)}
          />
          <div class="switch"><Switch label="Archived" bind:checked={searchState.filters.includeArchived} /></div>
          {#if filtersOn}
            <Button variant="ghost" size="sm" icon={FilterX} onclick={clearFilters}>Clear</Button>
          {/if}
          <div class="sort">
            <Select
              label="Sort"
              hideLabel
              value={searchState.sort}
              options={[
                { value: 'relevance', label: 'Best match' },
                { value: 'newest', label: 'Newest first' },
                { value: 'oldest', label: 'Oldest first' },
              ]}
              onchange={(v) => (searchState.sort = v as SearchSort)}
            />
          </div>
        </div>
      {/if}
    </div>
    <p class="visually-hidden" role="status" aria-live="polite">{loading ? '' : status}</p>

    <div class="content">
      <SplitView open={selectedId !== null} label="Sermon details" storageKey="preachit.searchDetailWidth">
        {#snippet main()}
          <div class="scroll" bind:this={scroller} {onscroll}>
            <div class="results" class:is-loading={loading && !!result} aria-busy={loading ? 'true' : undefined} bind:this={results} use:resultKeys={{ onopen: openDocument, onexit: () => input?.focus() }}>
              {#if error}
                <InlineAlert kind="danger" title="Search failed" live>
                  {error}
                  {#snippet actions()}
                    <Button size="sm" onclick={() => run(searchState.q, filters, searchState.sort, limit, key)}>Try again</Button>
                  {/snippet}
                </InlineAlert>
              {/if}

              {#if !hasQuery}
                <div class="start">
                  <EmptyState icon={SearchIcon} title="Search your sermons" compact>
                    Type a passage, words, or both. A reference at the start finds the sermons that preach from or cite it;
                    words search titles, summaries, topics and the full text.
                  </EmptyState>
                  {#if searchExamples.hidden}
                    <div class="examples-off">
                      <Button variant="ghost" size="sm" icon={Lightbulb} bind:element={showExamplesButton} onclick={() => toggleExamples(false)}>Show search examples</Button>
                    </div>
                  {:else}
                    <div class="tips">
                      <div class="tips-head">
                        <h2>Try</h2>
                        <Button variant="ghost" size="sm" icon={EyeOff} bind:element={hideExamplesButton} onclick={() => toggleExamples(true)}>Hide examples</Button>
                      </div>
                      <ul>
                        {#each EXAMPLES as [example, what] (example)}
                          <li><button type="button" class="example" onclick={() => useQuery(example)}><code>{example}</code></button><span class="subtle">{what}</span></li>
                        {/each}
                      </ul>
                    </div>
                  {/if}
                  {#if recentSearches.items.length}
                    <div class="tips">
                      <h2><History size={14} aria-hidden="true" /> Recent</h2>
                      <ul class="recent">
                        {#each recentSearches.items as recent (recent)}
                          <li><button type="button" class="example" onclick={() => useQuery(recent)}>{recent}</button></li>
                        {/each}
                      </ul>
                      <Button variant="ghost" size="sm" onclick={clearRecentSearches}>Clear recent searches</Button>
                    </div>
                  {/if}
                  <p class="subtle hint">
                    <Kbd keys={shortcutLabel('K', app.info?.platform)} /> searches from anywhere. ↑/↓ move through results, <Kbd keys={mod} /> opens the document.
                  </p>
                </div>
              {:else if !result && !error}
                <div class="loading"><Skeleton lines={6} height="44px" /></div>
              {:else if result}
                {#if passage}
                  <section class="section" aria-labelledby="passage-heading">
                    <header class="section-head">
                      <h2 id="passage-heading">
                        <span class="kind">Passage</span>
                        <span class="scripture">{passage.display}</span>
                        <span class="count tabular">
                          {#if passage.textFilter}
                            {passage.total} of {plural(passage.passageTotal, 'sermon')} also match “{passage.textFilter}”
                          {:else}
                            {plural(passage.total, 'sermon')}
                          {/if}
                        </span>
                      </h2>
                      {#if passage.display}
                        <Button variant="ghost" size="sm" icon={BookOpen} href={pageForRefs(passage.refs)}>Open in Scriptures</Button>
                      {/if}
                    </header>
                    {#if passage.total}
                      <PassageHitList hits={passage.hits} {selectedId} onselect={select} limit={PASSAGE_PREVIEW} />
                    {:else}
                      <p class="none">
                        {passage.textFilter
                          ? `None of the ${plural(passage.passageTotal, 'sermon')} citing ${passage.display} also match “${passage.textFilter}”.`
                          : `No sermon cites ${passage.display}${filtersOn ? ' under these filters' : ''}.`}
                      </p>
                    {/if}
                  </section>
                {/if}

                {#if entities && (entities.topics.length || entities.series.length)}
                  <section class="section entities" aria-label="Matching topics and series">
                    {#if entities.topics.length}
                      <div class="chips">
                        <span class="kind">Topics</span>
                        {#each entities.topics as topic (topic.name)}
                          <Chip label={topic.name} count={topic.count} hue="topic" href={topicsHref([topic.name])} title="Sermons on {topic.name}" />
                        {/each}
                      </div>
                    {/if}
                    {#if entities.series.length}
                      <div class="chips">
                        <span class="kind">Series</span>
                        {#each entities.series as s (s.id)}
                          <Chip label={s.name} count={s.count} hue="series" href={href(`/series/${s.id}`)} title="Open the series {s.name}" />
                        {/each}
                      </div>
                    {/if}
                  </section>
                {/if}

                {#if result.query.text && text}
                  <section class="section" aria-labelledby="text-heading">
                    <header class="section-head">
                      <h2 id="text-heading">
                        <span class="kind">Text matches</span>
                        <span class="count tabular">{text.total.toLocaleString('en-US')}</span>
                      </h2>
                    </header>
                    {#if text.mode === 'any'}
                      <p class="note">
                        No sermon has all of these words, so these have any of them.
                        {#if text.suggestion}
                          Did you mean <button type="button" class="suggestion" onclick={() => useQuery(text.suggestion ?? '')}>{text.suggestion}</button>?
                        {/if}
                      </p>
                    {/if}
                    {#if text.total}
                      <TextHitList hits={text.hits} {selectedId} onselect={select} />
                      {#if text.hits.length < text.total}
                        <div class="more">
                          <Button variant="secondary" size="sm" onclick={showMore} disabled={loading || limit >= 500}>
                            Show more ({text.hits.length} of {text.total})
                          </Button>
                        </div>
                      {/if}
                    {:else}
                      <div class="none">
                        <p>No sermon contains “{result.query.text}”{filtersOn ? ' under these filters' : ''}.</p>
                        {#if text.suggestion}
                          <p>Did you mean <button type="button" class="suggestion" onclick={() => useQuery(text.suggestion ?? '')}>{text.suggestion}</button>?</p>
                        {/if}
                      </div>
                    {/if}
                  </section>
                {/if}

                {#if nothing && !result.query.text && !passage}
                  <EmptyState title="Nothing to search for" compact>Type a word or a passage.</EmptyState>
                {/if}
                {#if nothing && filtersOn}
                  <div class="more"><Button variant="secondary" size="sm" icon={FilterX} onclick={clearFilters}>Clear filters</Button></div>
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
  </LibraryState>
</div>

<style>
  .view {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .bar {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-6);
    border-bottom: 1px solid var(--border-default);
  }
  .field {
    max-width: 720px;
  }
  .field :global(input) {
    font-size: var(--text-16);
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }
  .combo {
    flex: 1 1 130px;
    min-width: 120px;
    max-width: 180px;
  }
  .switch {
    padding: 0 var(--space-2);
  }
  .sort {
    margin-left: auto;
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
  .results {
    max-width: 920px;
    padding: var(--space-4) var(--space-6) var(--space-8);
  }
  .section + .section {
    margin-top: var(--space-6);
  }
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    margin-bottom: var(--space-2);
  }
  h2 {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--space-2);
    font-size: var(--text-16);
    margin: 0;
  }
  .kind {
    font-size: var(--text-12);
    font-weight: var(--weight-semibold);
    color: var(--text-tertiary);
  }
  .scripture {
    color: var(--scripture);
  }
  .count {
    font-size: var(--text-13);
    font-weight: var(--weight-regular);
    color: var(--text-secondary);
  }
  .entities {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    background: var(--bg-surface);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }
  .chips .kind {
    min-width: 48px;
  }
  .note,
  .none {
    margin: 0 0 var(--space-2) var(--space-3);
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  .none p {
    margin: 0 0 var(--space-1);
  }
  .suggestion {
    padding: 0;
    border: none;
    background: none;
    color: var(--accent-fg);
    font: inherit;
    font-weight: var(--weight-semibold);
    text-decoration: underline;
    cursor: pointer;
  }
  .more {
    padding: var(--space-3) var(--space-3) 0;
  }
  .loading {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .start {
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
    max-width: 640px;
  }
  .tips h2 {
    font-size: var(--text-13);
    color: var(--text-secondary);
    margin-bottom: var(--space-2);
    align-items: center;
  }
  .tips-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
  }
  .tips-head h2 {
    margin-bottom: 0;
  }
  .tips-head + ul {
    margin-top: var(--space-2);
  }
  .examples-off {
    margin-left: calc(-1 * var(--space-2));
  }
  .tips ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  .tips li {
    display: flex;
    align-items: baseline;
    gap: var(--space-3);
    font-size: var(--text-13);
  }
  .recent {
    margin-bottom: var(--space-2) !important;
  }
  .example {
    padding: var(--space-1) var(--space-2);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-13);
    cursor: pointer;
  }
  .example:hover {
    border-color: var(--border-strong);
  }
  .example code {
    font-family: var(--font-mono);
    font-size: var(--text-12);
  }
  .hint {
    font-size: var(--text-12);
  }
</style>
