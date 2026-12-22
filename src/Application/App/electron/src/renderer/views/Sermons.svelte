<!--
  Sermons: every sermon in a sortable table, filtered on the client, with the
  selected sermon's details in a pane on the right (#/sermons?id=12).
  Links can pre-filter it: ?topic=, ?location=, ?series=, ?book=, ?year=, ?when=preached|planned.
-->
<script lang="ts">
  import FileText from '@lucide/svelte/icons/file-text';
  import FilterX from '@lucide/svelte/icons/filter-x';
  import TopBar from '../lib/shell/TopBar.svelte';
  import SplitView from '../lib/shell/SplitView.svelte';
  import DataTable, { type Column } from '../lib/components/DataTable.svelte';
  import SearchField from '../lib/components/SearchField.svelte';
  import Combobox from '../lib/components/Combobox.svelte';
  import Select from '../lib/components/Select.svelte';
  import Switch from '../lib/components/Switch.svelte';
  import Button from '../lib/components/Button.svelte';
  import Badge from '../lib/components/Badge.svelte';
  import Chip from '../lib/components/Chip.svelte';
  import LoadError from '../lib/components/LoadError.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import SermonDetail from '../lib/domain/SermonDetail.svelte';
  import LibraryState from './LibraryState.svelte';
  import { db } from '../lib/api';
  import { app, canQuery } from '../lib/stores/app.svelte';
  import { addNavigationGuard, navigate, route } from '../lib/router.svelte';
  import { onShortcut } from '../lib/shortcuts';
  import { formatPreached, plural, shortcutLabel } from '../lib/format';
  import {
    activeFilterCount,
    EMPTY_FILTER,
    filterOptions,
    filterSermons,
    sortSermons,
    type SermonFilter,
    type SortDir,
    type SortKey,
  } from '../lib/sermon-filter';
  import type { BookStat, SermonRow } from '../lib/types';

  let { active }: { active: boolean } = $props();

  let rows = $state<SermonRow[]>([]);
  let books = $state<BookStat[]>([]);
  let loaded = $state(false);
  let error = $state<string | null>(null);
  let filter = $state<SermonFilter>({ ...EMPTY_FILTER });
  let sortKey = $state<SortKey>('date');
  let sortDir = $state<SortDir>('desc');
  let selectedId = $state<number | null>(null);
  let detailDirty = $state(false);
  let searchInput = $state<HTMLInputElement | null>(null);
  let table = $state<HTMLTableElement | null>(null);

  // All sermons, archived included (the switch filters on the client)
  $effect(() => {
    void app.dataVersion;
    if (!canQuery()) return;
    Promise.all([db.listSermons({ includeArchived: true }, 'newest'), db.scriptureBooks()])
      .then(([list, bookStats]) => {
        rows = list;
        books = bookStats;
        error = null;
        loaded = true;
      })
      .catch((e: Error) => {
        error = e.message;
        loaded = true;
      });
  });

  // The route: selection (?id=) and pre-filters from links
  $effect(() => {
    if (!active || route.name !== 'sermons') return;
    const q = route.query;
    selectedId = q.id ? Number(q.id) || null : null;
    const preset: Partial<SermonFilter> = {};
    if (q.topic) preset.topic = q.topic;
    if (q.location) preset.location = q.location;
    if (q.series) preset.seriesId = Number(q.series) || null;
    if (q.book) preset.bookId = Number(q.book) || null;
    if (q.year) preset.year = Number(q.year) || null;
    if (q.when === 'preached' || q.when === 'planned') preset.when = q.when;
    if (Object.keys(preset).length) {
      filter = { ...EMPTY_FILTER, ...preset };
      navigate('/sermons', { query: { id: q.id }, replace: true });
    }
  });

  const visible = $derived(sortSermons(filterSermons(rows, filter), sortKey, sortDir));
  const options = $derived(filterOptions(rows, filter.includeArchived, filter.when));
  // (nothing to tell apart in a library without planned sermons)
  const showWhen = $derived(filter.when !== null || rows.some((r) => r.planned));
  const bookName = $derived(new Map(books.map((b) => [b.id, b.name])));
  const filtersOn = $derived(activeFilterCount(filter));
  const shownCount = $derived(filter.includeArchived ? rows.length : rows.filter((r) => !r.archived).length);

  const columns: Column[] = [
    { key: 'date', label: 'Date', sortable: true, firstDir: 'desc', width: '118px' },
    { key: 'title', label: 'Title', sortable: true },
    { key: 'mainText', label: 'Main text', sortable: true, width: '20%', hideBelow: 720 },
    { key: 'series', label: 'Series', sortable: true, width: '18%', hideBelow: 880 },
    { key: 'location', label: 'Location', sortable: true, width: '12%', hideBelow: 1040 },
    { key: 'topics', label: 'Topics', width: '20%', hideBelow: 1200 },
  ];

  // Unsaved edits in the pane: any route that shows another sermon here (or
  // none) asks first, whether from this view, a link or Back/Forward
  $effect(() =>
    addNavigationGuard(
      (next) =>
        detailDirty &&
        selectedId !== null &&
        (next === null || (next.name === 'sermons' && (Number(next.query.id) || null) !== selectedId)),
    ),
  );

  function select(id: number | null) {
    if (id === selectedId) return;
    void navigate('/sermons', { query: { id }, replace: true });
  }

  /** Another sermon from the pane (series neighbours): a history entry */
  function openFromPane(id: number) {
    void navigate('/sermons', { query: { id } });
  }

  async function closePane() {
    if (await navigate('/sermons', { replace: true })) table?.focus();
  }

  function clearFilters() {
    filter = { ...EMPTY_FILTER };
  }

  $effect(() => {
    if (!active) return;
    const offFilter = onShortcut('focus-filter', () => {
      searchInput?.focus();
      searchInput?.select();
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

  const yearOptions = $derived([
    { value: '', label: 'All years' },
    ...options.years.map((y) => ({ value: String(y.value), label: `${y.value} (${y.count})` })),
    // The chosen year stays listed when the other menus leave it none, so it's seen to be on
    ...(filter.year !== null && !options.years.some((y) => y.value === filter.year) ? [{ value: String(filter.year), label: `${filter.year} (0)` }] : []),
  ]);
</script>

<div class="view">
  <TopBar title="Sermons" subtitle={loaded ? (filtersOn ? `${visible.length} of ${plural(shownCount, 'sermon')}` : plural(shownCount, 'sermon')) : undefined} />

  <LibraryState>
    <div class="filters" role="search" aria-label="Filter sermons">
      <div class="search">
        <SearchField
          label="Filter sermons"
          placeholder="Filter sermons…"
          shortcut={shortcutLabel('F', app.info?.platform)}
          bind:value={filter.text}
          bind:input={searchInput}
          onkeydown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              table?.focus();
            }
          }}
        />
      </div>
      <Select
        label="Year"
        hideLabel
        value={filter.year === null ? '' : String(filter.year)}
        options={yearOptions}
        onchange={(v) => (filter.year = v ? Number(v) : null)}
      />
      {#if showWhen}
        <Select
          label="Preached or planned"
          hideLabel
          value={filter.when ?? ''}
          options={[
            { value: '', label: 'Preached and planned' },
            { value: 'preached', label: 'Preached' },
            { value: 'planned', label: 'Planned' },
          ]}
          onchange={(v) => (filter.when = v === 'preached' || v === 'planned' ? v : null)}
        />
      {/if}
      <div class="combo">
        <Combobox
          label="Location"
          hideLabel
          placeholder="All locations"
          options={options.locations.map((l) => ({ value: l.value, label: l.value, count: l.count }))}
          bind:value={filter.location}
        />
      </div>
      <div class="combo">
        <Combobox
          label="Series"
          hideLabel
          placeholder="All series"
          options={options.series.map((s) => ({ value: String(s.id), label: s.name, count: s.count }))}
          value={filter.seriesId === null ? null : String(filter.seriesId)}
          onchange={(v) => (filter.seriesId = v === null ? null : Number(v))}
        />
      </div>
      <div class="combo">
        <Combobox
          label="Book"
          hideLabel
          placeholder="All books"
          options={options.books.map((b) => ({ value: String(b.id), label: bookName.get(b.id) ?? `Book ${b.id}`, count: b.count }))}
          value={filter.bookId === null ? null : String(filter.bookId)}
          onchange={(v) => (filter.bookId = v === null ? null : Number(v))}
        />
      </div>
      <div class="combo">
        <Combobox
          label="Topic"
          hideLabel
          placeholder="All topics"
          options={options.topics.map((t) => ({ value: t.name, label: t.name, count: t.count }))}
          bind:value={filter.topic}
        />
      </div>
      <div class="archived">
        <Switch label="Archived" bind:checked={filter.includeArchived} />
      </div>
      {#if filtersOn}
        <Button variant="ghost" size="sm" icon={FilterX} onclick={clearFilters}>Clear</Button>
      {/if}
    </div>
    <p class="visually-hidden" role="status">{loaded ? `${visible.length} sermons shown` : ''}</p>

    <div class="content">
      <SplitView open={selectedId !== null} label="Sermon details">
        {#snippet main()}
          {#if error}
            <LoadError title="Couldn’t load sermons" message={error} stale={rows.length > 0} />
          {/if}
          {#if error && rows.length === 0}
            <span></span>
          {:else if !loaded}
            <div class="loading"><Skeleton lines={10} height="16px" /></div>
          {:else}
            <DataTable
              label="Sermons"
              {columns}
              rows={visible}
              rowKey={(row) => row.id}
              {sortKey}
              {sortDir}
              selected={selectedId}
              bind:table
              rowClass={(row) => (row.archived ? 'archived' : '')}
              onsort={(key, dir) => {
                sortKey = key as SortKey;
                sortDir = dir;
              }}
              onselect={(row) => select(row.id)}
            >
              {#snippet cell(row, column)}
                {#if column.key === 'date'}
                  <span class="tabular date">{formatPreached(row.preachedDate, row.year, '—')}</span>
                {:else if column.key === 'title'}
                  <span class="title-cell">
                    <span class="title">{row.title || row.filename}</span>
                    {#if row.planned}<Badge kind="info" title="Its date is still to come">Planned</Badge>{/if}
                    {#if row.archived}<Badge kind="warning">Archived</Badge>{/if}
                    {#if row.edited}<Badge kind="accent" title="Edited in Preach It">Edited</Badge>{/if}
                  </span>
                {:else if column.key === 'mainText'}
                  <span class="scripture">{row.mainTexts.join('; ')}</span>
                {:else if column.key === 'series'}
                  {#if row.seriesName}
                    <span class="series">{row.seriesName}{#if row.seriesOrder !== null}<span class="subtle">{' · '}{row.seriesOrder}</span>{/if}</span>
                  {/if}
                {:else if column.key === 'location'}
                  <span class="muted">{row.preachedLocation ?? ''}</span>
                {:else if column.key === 'topics'}
                  <span class="topics">
                    {#each row.topics.slice(0, 2) as topic (topic)}<Chip label={topic} hue="topic" />{/each}
                    {#if row.topics.length > 2}<span class="subtle more">+{row.topics.length - 2}</span>{/if}
                  </span>
                {/if}
              {/snippet}
              {#snippet empty()}
                {#if rows.length && filtersOn === 0}
                  <EmptyState icon={FileText} title="Every sermon is archived">
                    {plural(rows.length, 'sermon')} in the library, all archived.
                    {#snippet actions()}<Button onclick={() => (filter.includeArchived = true)}>Show archived</Button>{/snippet}
                  </EmptyState>
                {:else}
                  <EmptyState icon={FileText} title={rows.length ? 'No sermons match these filters' : 'No sermons yet'}>
                    {rows.length ? 'Try fewer filters.' : 'Index your sermon folder to fill the library.'}
                    {#snippet actions()}
                      {#if rows.length}<Button onclick={clearFilters}>Clear filters</Button>{:else}<Button href="#/indexing" variant="primary">Go to Indexing</Button>{/if}
                    {/snippet}
                  </EmptyState>
                {/if}
              {/snippet}
            </DataTable>
          {/if}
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
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-6);
    border-bottom: 1px solid var(--border-default);
  }
  .search {
    flex: 1 1 180px;
    min-width: 160px;
    max-width: 320px;
  }
  .combo {
    flex: 1 1 130px;
    min-width: 120px;
    max-width: 180px;
  }
  .archived {
    padding: 0 var(--space-2);
  }
  .content {
    flex: 1;
    min-height: 0;
  }
  .loading {
    padding: var(--space-6);
  }
  .date {
    color: var(--text-secondary);
    white-space: nowrap;
  }
  .title-cell {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }
  .title {
    font-weight: var(--weight-medium);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .scripture {
    color: var(--scripture);
  }
  .series {
    color: var(--text-secondary);
  }
  .scripture,
  .series,
  .muted {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .topics {
    display: flex;
    gap: var(--space-1);
    align-items: center;
    overflow: hidden;
  }
  .more {
    font-size: var(--text-12);
    white-space: nowrap;
  }
  :global(tr.archived) .title {
    color: var(--text-secondary);
  }
</style>
