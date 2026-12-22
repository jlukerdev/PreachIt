<!--
  Series: all series grouped by their top folder (#/series), and one series'
  sermons in order with the detail pane (#/series/4?sermon=31).
-->
<script lang="ts">
  import Library from '@lucide/svelte/icons/library';
  import Pencil from '@lucide/svelte/icons/pencil';
  import TopBar from '../lib/shell/TopBar.svelte';
  import SplitView from '../lib/shell/SplitView.svelte';
  import SearchField from '../lib/components/SearchField.svelte';
  import Switch from '../lib/components/Switch.svelte';
  import Chip from '../lib/components/Chip.svelte';
  import Badge from '../lib/components/Badge.svelte';
  import Breadcrumbs from '../lib/components/Breadcrumbs.svelte';
  import LoadError from '../lib/components/LoadError.svelte';
  import Button from '../lib/components/Button.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import DataTable, { type Column } from '../lib/components/DataTable.svelte';
  import ExtraFiles from '../lib/domain/ExtraFiles.svelte';
  import RenameSeriesDialog from '../lib/domain/RenameSeriesDialog.svelte';
  import SermonDetail from '../lib/domain/SermonDetail.svelte';
  import LibraryState from './LibraryState.svelte';
  import { db } from '../lib/api';
  import { app, canQuery } from '../lib/stores/app.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../lib/stores/indexer.svelte';
  import { hasInbox } from '../lib/nav';
  import { addNavigationGuard, href, navigate, route } from '../lib/router.svelte';
  import { onShortcut } from '../lib/shortcuts';
  import { formatPreached, formatSeriesRange, plural, shortcutLabel } from '../lib/format';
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

  // Loads while shown, and again when shown after the data changed
  let seriesRequest = 0;
  let seriesVersion = -1;
  $effect(() => {
    const version = app.dataVersion;
    if (!active || !canQuery() || version === seriesVersion) return;
    seriesVersion = version;
    const mine = ++seriesRequest;
    db.listSeries()
      .then((list) => {
        if (mine !== seriesRequest) return;
        series = list;
        error = null;
        loaded = true;
      })
      .catch((e: Error) => {
        if (mine !== seriesRequest) return;
        error = e.message;
        loaded = true;
        seriesVersion = -1;
      });
  });

  const sermonCount = (s: SeriesSummary) => `${plural(s.sermonCount, 'sermon')}${s.plannedCount ? ` (${s.plannedCount} planned)` : ''}`;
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
  let renaming = $state(false);
  let sermonsLoaded = $state(false);
  let sermonsError = $state<string | null>(null);
  let detailDirty = $state(false);
  let sermonsRequest = 0;
  // The series the rows belong to: another series' rows are never shown under this one's title
  let sermonsFor = $state<number | null>(null);
  let table = $state<HTMLTableElement | null>(null);

  $effect(() => {
    const id = seriesId;
    void app.dataVersion;
    const archived = includeArchived;
    if (id === null || !canQuery()) return;
    const mine = ++sermonsRequest;
    sermonsLoaded = false;
    // Another series' error isn't this one's
    if (id !== sermonsFor) sermonsError = null;
    db.listSermons({ seriesId: id, includeArchived: archived }, 'series')
      .then((list) => {
        if (mine !== sermonsRequest) return;
        sermons = list;
        sermonsFor = id;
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
  const shownSermons = $derived(sermonsFor === seriesId ? sermons : []);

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
          <LoadError title="Couldn’t load series" message={error} stale={series.length > 0} />
        {/if}
        {#if error && series.length === 0}
          <span></span>
        {:else if !loaded}
          <div class="grid"><Skeleton lines={6} height="64px" /></div>
        {:else if series.length === 0}
          <EmptyState icon={Library} title="No series yet">
            Series come from folders marked as series in Settings → Library.
          </EmptyState>
        {:else if matchCount === 0}
          <EmptyState title="No series match “{query}”" compact>
            {#snippet actions()}<Button size="sm" onclick={() => (query = '')}>Clear</Button>{/snippet}
          </EmptyState>
        {:else}
          {#each groups as [group, list] (group)}
            <section class="group" aria-labelledby="group-{group}">
              <h2 id="group-{group}">{group} <span class="subtle tabular">{list.length}</span></h2>
              <ul class="grid">
                {#each list as s (s.id)}
                  <li>
                    <a class="card" href={href(`/series/${s.id}`)}>
                      <span class="name">{s.name}</span>
                      <span class="meta tabular">{sermonCount(s)}{#if formatSeriesRange(s)}{' · '}{formatSeriesRange(s)}{/if}</span>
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
    <TopBar title={current?.name ?? 'Series'} subtitle={current ? `${sermonCount(current)}${formatSeriesRange(current) ? ` · ${formatSeriesRange(current)}` : ''}` : undefined}>
      {#snippet above()}
        <Breadcrumbs items={[{ label: 'Series', href: href('/series') }, { label: current?.group ?? '' }, { label: current?.name ?? '…' }]} />
      {/snippet}
      {#snippet actions()}
        <Switch label="Archived" bind:checked={includeArchived} />
        {#if current && hasInbox(app.library)}
          <Button variant="ghost" icon={Pencil} disabled={indexer.running || detailDirty} title={indexer.running ? EDIT_BLOCKED_REASON : detailDirty ? 'Save or cancel your changes to the sermon first' : undefined} onclick={() => (renaming = true)}>Rename…</Button>
        {/if}
      {/snippet}
    </TopBar>
    <LibraryState>
      <div class="content">
        <SplitView open={selectedId !== null} label="Sermon details">
          {#snippet main()}
            <div class="series-main">
              {#if current?.description}<p class="description">{current.description}</p>{/if}
              {#if seriesId !== null}<div class="files"><ExtraFiles of="series" id={seriesId} /></div>{/if}
              {#if sermonsError}
                <LoadError title="Couldn’t load this series’ sermons" message={sermonsError} stale={shownSermons.length > 0} />
              {/if}
              {#if sermonsError && shownSermons.length === 0}
                <span></span>
              {:else if !sermonsLoaded && shownSermons.length === 0}
                <div class="grid" aria-busy="true"><Skeleton lines={6} /></div>
              {:else if loaded && !current && shownSermons.length === 0}
                <EmptyState title="This series isn’t in the library">
                  {includeArchived ? 'It may have been removed, or its folder is no longer marked as a series.' : 'It may have no sermons left that aren’t archived.'}
                  {#snippet actions()}
                    {#if !includeArchived}<Button onclick={() => (includeArchived = true)}>Show archived</Button>{/if}
                    <Button href={href('/series')}>All series</Button>
                  {/snippet}
                </EmptyState>
              {:else}
                <div class:is-loading={!sermonsLoaded} aria-busy={!sermonsLoaded ? 'true' : undefined}>
                <DataTable
                  label="Sermons in {current?.name ?? 'this series'}"
                  {columns}
                  rows={shownSermons}
                  rowKey={(row) => row.id}
                  selected={selectedId}
                  bind:table
                  onselect={(row) => select(row.id)}
                >
                  {#snippet cell(row, column)}
                    {#if column.key === 'part'}
                      <span class="subtle tabular">{row.seriesOrder ?? '–'}</span>
                    {:else if column.key === 'date'}
                      <span class="tabular muted">{formatPreached(row.preachedDate, row.year, '—')}</span>
                    {:else if column.key === 'title'}
                      <span class="title-cell">
                        <span class="title">{row.title || row.filename}</span>
                        {#if row.planned}<Badge kind="info" title="Its date is still to come">Planned</Badge>{/if}
                        {#if row.archived}<Badge kind="warning">Archived</Badge>{/if}
                      </span>
                    {:else if column.key === 'mainText'}
                      <span class="scripture">{row.mainTexts.join('; ')}</span>
                    {/if}
                  {/snippet}
                  {#snippet empty()}
                    {#if includeArchived}
                      <EmptyState title="No sermons in this series" compact />
                    {:else}
                      <EmptyState title="Every sermon in this series is archived" compact>
                        {#snippet actions()}<Button size="sm" onclick={() => (includeArchived = true)}>Show archived</Button>{/snippet}
                      </EmptyState>
                    {/if}
                  {/snippet}
                </DataTable>
                </div>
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
    {#if current}<RenameSeriesDialog bind:open={renaming} seriesId={current.id} folder={current.folderPath} />{/if}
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
  .files:not(:empty) {
    max-height: 30%;
    overflow-y: auto;
    padding: 0 var(--space-6);
  }
  .files :global(section) {
    padding: var(--space-3) 0;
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
