<!--
  Series: all series grouped by their top folder (#/series), and one series'
  sermons in order with the detail pane (#/series/4?sermon=31).
-->
<script lang="ts">
  import Library from '@lucide/svelte/icons/library';
  import TopBar from '../lib/shell/TopBar.svelte';
  import SplitView from '../lib/shell/SplitView.svelte';
  import SearchField from '../lib/components/SearchField.svelte';
  import Switch from '../lib/components/Switch.svelte';
  import Chip from '../lib/components/Chip.svelte';
  import Badge from '../lib/components/Badge.svelte';
  import Breadcrumbs from '../lib/components/Breadcrumbs.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import DataTable, { type Column } from '../lib/components/DataTable.svelte';
  import SermonDetail from '../lib/domain/SermonDetail.svelte';
  import LibraryState from './LibraryState.svelte';
  import { db } from '../lib/api';
  import { app, canQuery } from '../lib/stores/app.svelte';
  import { addNavigationGuard, href, navigate, route } from '../lib/router.svelte';
  import { onShortcut } from '../lib/shortcuts';
  import { formatDate, formatRange, plural, shortcutLabel } from '../lib/format';
  import type { SermonRow, SeriesSummary } from '../lib/types';

  let { active }: { active: boolean } = $props();

  let series = $state<SeriesSummary[]>([]);
  let loaded = $state(false);
  let error = $state<string | null>(null);
  let query = $state('');
  let searchInput = $state<HTMLInputElement | null>(null);

  // Route: #/series or #/series/:id?sermon=
  let seriesId = $state<number | null>(null);
  let selectedId = $state<number | null>(null);
  $effect(() => {
    if (!active || route.name !== 'series') return;
    seriesId = route.params[0] ? Number(route.params[0]) || null : null;
    selectedId = route.query.sermon ? Number(route.query.sermon) || null : null;
  });

  $effect(() => {
    void app.dataVersion;
    if (!canQuery()) return;
    db.listSeries()
      .then((list) => {
        series = list;
        error = null;
        loaded = true;
      })
      .catch((e: Error) => {
        error = e.message;
        loaded = true;
      });
  });

  const fold = (s: string) => s.toLowerCase();
  const groups = $derived.by(() => {
    const words = fold(query).split(/\s+/).filter(Boolean);
    const matching = series.filter((s) => words.every((w) => fold(`${s.name} ${s.group}`).includes(w)));
    const map = new Map<string, SeriesSummary[]>();
    for (const s of matching) {
      const list = map.get(s.group) ?? [];
      list.push(s);
      map.set(s.group, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  });
  const matchCount = $derived(groups.reduce((n, [, list]) => n + list.length, 0));

  // ---- one series
  let sermons = $state<SermonRow[]>([]);
  let includeArchived = $state(false);
  let sermonsLoaded = $state(false);
  let sermonsError = $state<string | null>(null);
  let detailDirty = $state(false);
  let sermonsRequest = 0;
  let table = $state<HTMLTableElement | null>(null);

  $effect(() => {
    const id = seriesId;
    void app.dataVersion;
    const archived = includeArchived;
    if (id === null || !canQuery()) return;
    const mine = ++sermonsRequest;
    sermonsLoaded = false;
    db.listSermons({ seriesId: id, includeArchived: archived }, 'series')
      .then((list) => {
        if (mine !== sermonsRequest) return;
        sermons = list;
        sermonsError = null;
        sermonsLoaded = true;
      })
      .catch((e: Error) => {
        if (mine !== sermonsRequest) return;
        sermonsError = e.message;
        sermonsLoaded = true;
      });
  });

  const current = $derived(seriesId === null ? null : (series.find((s) => s.id === seriesId) ?? null));

  const columns: Column[] = [
    { key: 'part', label: 'Part', width: '56px' },
    { key: 'date', label: 'Date', width: '118px' },
    { key: 'title', label: 'Title' },
    { key: 'mainText', label: 'Main text', width: '28%', hideBelow: 700 },
  ];

  // Unsaved edits in the pane: a route showing another sermon (or series)
  // here asks first, whether from this view, a link or Back/Forward
  $effect(() =>
    addNavigationGuard(
      (next) =>
        detailDirty &&
        selectedId !== null &&
        (next === null ||
          (next.name === 'series' &&
            ((Number(next.params[0]) || null) !== seriesId || (Number(next.query.sermon) || null) !== selectedId))),
    ),
  );

  function select(id: number | null, push = false) {
    if (id === selectedId) return;
    void navigate(`/series/${seriesId}`, { query: { sermon: id }, replace: !push });
  }

  async function closePane() {
    if (await navigate(`/series/${seriesId}`, { replace: true })) table?.focus();
  }

  $effect(() => {
    if (!active) return;
    const offFilter = onShortcut('focus-filter', () => {
      if (seriesId !== null) return false;
      searchInput?.focus();
    });
    const offEscape = onShortcut('escape', () => {
      if (seriesId === null || selectedId === null) return false;
      void closePane();
    });
    return () => {
      offFilter();
      offEscape();
    };
  });
</script>

<div class="view">
  {#if seriesId === null}
    <TopBar title="Series" subtitle={loaded ? plural(series.length, 'series', 'series') : undefined} />
    <LibraryState>
      <div class="scroll">
        <div class="toolbar">
          <SearchField
            label="Filter series"
            placeholder="Filter series…"
            shortcut={shortcutLabel('F', app.info?.platform)}
            bind:value={query}
            bind:input={searchInput}
          />
        </div>
        {#if error}
          <EmptyState title="Couldn’t load series">{error}</EmptyState>
        {:else if !loaded}
          <div class="grid"><Skeleton lines={6} height="64px" /></div>
        {:else if series.length === 0}
          <EmptyState icon={Library} title="No series yet">
            Series come from folders marked as series in Settings → Library.
          </EmptyState>
        {:else if matchCount === 0}
          <EmptyState title="No series match “{query}”" compact />
        {:else}
          {#each groups as [group, list] (group)}
            <section class="group" aria-labelledby="group-{group}">
              <h2 id="group-{group}">{group} <span class="subtle tabular">{list.length}</span></h2>
              <ul class="grid">
                {#each list as s (s.id)}
                  <li>
                    <a class="card" href={href(`/series/${s.id}`)}>
                      <span class="name">{s.name}</span>
                      <span class="meta tabular">{plural(s.sermonCount, 'sermon')}{#if s.firstDate}{' · '}{formatRange(s.firstDate, s.lastDate)}{/if}</span>
                      {#if s.books.length}
                        <span class="books">
                          {#each s.books.slice(0, 4) as book (book.id)}<Chip label={book.name} hue="scripture" />{/each}
                          {#if s.books.length > 4}<span class="subtle more">+{s.books.length - 4}</span>{/if}
                        </span>
                      {/if}
                    </a>
                  </li>
                {/each}
              </ul>
            </section>
          {/each}
        {/if}
      </div>
    </LibraryState>
  {:else}
    <TopBar title={current?.name ?? 'Series'} subtitle={current ? `${plural(current.sermonCount, 'sermon')} · ${formatRange(current.firstDate, current.lastDate)}` : undefined}>
      {#snippet above()}
        <Breadcrumbs items={[{ label: 'Series', href: href('/series') }, { label: current?.group ?? '' }, { label: current?.name ?? '…' }]} />
      {/snippet}
      {#snippet actions()}
        <Switch label="Archived" bind:checked={includeArchived} />
      {/snippet}
    </TopBar>
    <LibraryState>
      <div class="content">
        <SplitView open={selectedId !== null} label="Sermon details">
          {#snippet main()}
            <div class="series-main">
              {#if current?.description}<p class="description">{current.description}</p>{/if}
              {#if sermonsError}
                <EmptyState title="Couldn’t load this series’ sermons">{sermonsError}</EmptyState>
              {:else if !sermonsLoaded && sermons.length === 0}
                <div class="grid"><Skeleton lines={6} /></div>
              {:else if loaded && !current && sermons.length === 0}
                <EmptyState title="This series isn’t in the library">
                  It may have no sermons left that aren’t archived.
                </EmptyState>
              {:else}
                <DataTable
                  label="Sermons in {current?.name ?? 'this series'}"
                  {columns}
                  rows={sermons}
                  rowKey={(row) => row.id}
                  selected={selectedId}
                  bind:table
                  onselect={(row) => select(row.id)}
                >
                  {#snippet cell(row, column)}
                    {#if column.key === 'part'}
                      <span class="subtle tabular">{row.seriesOrder ?? '–'}</span>
                    {:else if column.key === 'date'}
                      <span class="tabular muted">{formatDate(row.preachedDate, '—')}</span>
                    {:else if column.key === 'title'}
                      <span class="title-cell">
                        <span class="title">{row.title || row.filename}</span>
                        {#if row.archived}<Badge kind="warning">Archived</Badge>{/if}
                      </span>
                    {:else if column.key === 'mainText'}
                      <span class="scripture">{row.mainTexts.join('; ')}</span>
                    {/if}
                  {/snippet}
                </DataTable>
              {/if}
            </div>
          {/snippet}
          {#snippet detail()}
            {#if selectedId !== null}
              <SermonDetail
                sermonId={selectedId}
                {active}
                bind:dirty={detailDirty}
                onclose={closePane}
                onopen={(id) => select(id, true)}
              />
            {/if}
          {/snippet}
        </SplitView>
      </div>
    </LibraryState>
  {/if}
</div>

<style>
  .view {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .scroll {
    flex: 1;
    overflow-y: auto;
    padding: var(--space-4) var(--space-6) var(--space-10);
  }
  .toolbar {
    max-width: 360px;
    margin-bottom: var(--space-5);
  }
  .group {
    margin-bottom: var(--space-8);
  }
  .group h2 {
    font-size: var(--text-14);
    margin-bottom: var(--space-3);
  }
  .grid {
    list-style: none;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: var(--space-3);
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    height: 100%;
    padding: var(--space-4);
    background: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-1);
    color: inherit;
    text-decoration: none;
  }
  .card:hover {
    border-color: var(--border-strong);
    background: var(--bg-raised);
  }
  .name {
    font-weight: var(--weight-semibold);
    font-size: var(--text-14);
  }
  .meta {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .books {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    align-items: center;
  }
  .more {
    font-size: var(--text-12);
  }
  .content {
    flex: 1;
    min-height: 0;
  }
  .series-main {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .description {
    padding: var(--space-3) var(--space-6);
    color: var(--text-secondary);
    font-size: var(--text-13);
    border-bottom: 1px solid var(--border-subtle);
  }
  .series-main :global(.scroll) {
    flex: 1;
  }
  .title-cell {
    display: flex;
    gap: var(--space-2);
    align-items: center;
    min-width: 0;
  }
  .title {
    font-weight: var(--weight-medium);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .scripture {
    display: block;
    color: var(--scripture);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
