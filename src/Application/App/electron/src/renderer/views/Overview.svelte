<!--
  Overview, the dashboard (§5.4): a quick search, library totals, what is
  planned, recently preached, this week in past years, sermons per year, Bible coverage, and
  the index status (what changed in the sermon folder since the last run).
  Every number counts preached sermons and links to the list it counts.
-->
<script lang="ts">
  import BookOpen from '@lucide/svelte/icons/book-open';
  import FolderSearch from '@lucide/svelte/icons/folder-search';
  import TopBar from '../lib/shell/TopBar.svelte';
  import StatTile from '../lib/components/StatTile.svelte';
  import Card from '../lib/components/Card.svelte';
  import ListRow from '../lib/components/ListRow.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import SearchField from '../lib/components/SearchField.svelte';
  import Button from '../lib/components/Button.svelte';
  import LoadError from '../lib/components/LoadError.svelte';
  import YearBars from '../lib/domain/YearBars.svelte';
  import CoverageMiniGrid from '../lib/domain/CoverageMiniGrid.svelte';
  import LibraryStatus from '../lib/domain/LibraryStatus.svelte';
  import LibraryState from './LibraryState.svelte';
  import { db } from '../lib/api';
  import { app, canQuery } from '../lib/stores/app.svelte';
  import { indexer } from '../lib/stores/indexer.svelte';
  import { href, navigate } from '../lib/router.svelte';
  import { formatDate, formatPreached, plural } from '../lib/format';
  import { hasInbox } from '../lib/nav';
  import type { OverviewStats } from '../lib/types';

  let { active = true }: { active?: boolean } = $props();

  let stats = $state<OverviewStats | null>(null);
  let error = $state<string | null>(null);
  let query = $state('');

  // Loads while shown, and again when shown after the data changed (views
  // stay mounted when hidden)
  let request = 0;
  let loadedVersion = -1;
  $effect(() => {
    const version = app.dataVersion;
    if (!active || !canQuery() || version === loadedVersion) return;
    loadedVersion = version;
    const mine = ++request;
    db.overviewStats()
      .then((result) => {
        if (mine !== request) return;
        stats = result;
        error = null;
      })
      .catch((e: Error) => {
        if (mine !== request) return;
        error = e.message;
        loadedVersion = -1; // Try again (invalidate) or showing it again retries
      });
  });

  function search(event: KeyboardEvent) {
    if (event.key !== 'Enter' || !query.trim()) return;
    event.preventDefault();
    void navigate('/search', { query: { q: query.trim() } });
  }

  // The lists the counts link to leave planned sermons out too, when there are any
  const preached = $derived(stats?.planned.sermons ? { when: 'preached' } : {});
  const hint = (...parts: Array<[number, string]>) => parts.filter(([n]) => n).map(([n, word]) => `${n} ${word}`).join(' · ') || undefined;
  const empty = $derived(!!stats && stats.totals.sermons === 0 && stats.planned.sermons === 0 && stats.totals.archived === 0);
</script>

<div class="view">
  <TopBar title="Overview" showSearch={false} />
  <LibraryState>
    <div class="scroll" aria-busy={!stats && !error}>
      {#if error}
        <LoadError title="Couldn’t load the overview" message={error} stale={!!stats} />
      {/if}
      {#if !stats && !error}
        <div class="tiles"><Skeleton lines={1} height="88px" /><Skeleton lines={1} height="88px" /><Skeleton lines={1} height="88px" /><Skeleton lines={1} height="88px" /></div>
        <Skeleton lines={6} height="20px" />
      {:else if stats && empty}
        <EmptyState icon={FolderSearch} title="Your library is empty">
          {#if indexer.running}
            Indexing is running: sermons appear here as soon as it finishes.
          {:else if hasInbox(app.library)}
            Put a sermon’s Word document in the library’s Inbox folder, then file it from the Inbox page.
          {:else}
            Index your sermon folder to fill it. Preach It reads each Word document’s title, date, place and scripture{app.config?.enableClaudeIntegration ? ', and Claude summarizes it' : ''}.
          {/if}
          {#snippet actions()}
            {#if hasInbox(app.library)}<Button href={href('/inbox')} variant="primary">Go to the Inbox</Button>{/if}
            <Button href={href('/indexing')} variant={hasInbox(app.library) ? 'secondary' : 'primary'}>Go to Indexing</Button>
            {#if !app.config?.setupComplete}<Button href={href('/welcome')}>Set up your library</Button>{/if}
          {/snippet}
        </EmptyState>
        <Card title="Index status"><LibraryStatus {active} /></Card>
      {:else if stats}
        <div class="search">
          <SearchField label="Search sermons" placeholder="Search by passage, topic or words, then press Enter" bind:value={query} onkeydown={search} />
        </div>

        <div class="tiles">
          <StatTile label="Sermons" value={stats.totals.sermons} hint={hint([stats.planned.sermons, 'planned'], [stats.totals.archived, 'archived'])} href={href('/sermons', preached)} />
          <StatTile label="Series" value={stats.totals.series} hint={hint([stats.planned.series, 'planned'])} href={href('/series')} />
          <StatTile label="Books preached from" value={stats.totals.booksWithMainText} hint="{stats.totals.booksPreached} cited" href={href('/scriptures')} />
          <StatTile label="Locations" value={stats.totals.locations} hint={hint([stats.planned.locations, 'planned'])} href={href('/settings/locations')} />
        </div>

        <div class="columns">
          {#if stats.upcoming.length}
            <Card title="Upcoming">
              {#snippet actions()}{#if stats && stats.planned.sermons > stats.upcoming.length}<Button href={href('/sermons', { when: 'planned' })} variant="ghost" size="sm">All {stats.planned.sermons} planned</Button>{/if}{/snippet}
              <ul class="list">
                {#each stats.upcoming as sermon (sermon.id)}
                  <li>
                    <ListRow href={href('/sermons', { id: sermon.id })} title={sermon.title || sermon.filename}>
                      {#snippet meta()}{sermon.mainTexts[0] ?? sermon.seriesName ?? ''}{/snippet}
                      {#snippet trailing()}<span class="tabular">{formatPreached(sermon.preachedDate, sermon.year)}</span>{/snippet}
                    </ListRow>
                  </li>
                {/each}
              </ul>
            </Card>
          {/if}
          <Card title="Recently preached">
            {#if stats.recent.length}
              <ul class="list">
                {#each stats.recent as sermon (sermon.id)}
                  <li>
                    <ListRow href={href('/sermons', { id: sermon.id })} title={sermon.title || sermon.filename}>
                      {#snippet meta()}{sermon.mainTexts[0] ?? sermon.seriesName ?? ''}{/snippet}
                      {#snippet trailing()}<span class="tabular">{formatDate(sermon.preachedDate)}</span>{/snippet}
                    </ListRow>
                  </li>
                {/each}
              </ul>
            {:else}
              <EmptyState title="No dated sermons yet" compact>Dates come from each document’s footer, or from editing a sermon.</EmptyState>
            {/if}
          </Card>

          <Card title="This week in past years">
            {#if stats.thisWeek.length}
              <ul class="list">
                {#each stats.thisWeek as sermon (sermon.id)}
                  <li>
                    <ListRow href={href('/sermons', { id: sermon.id })} title={sermon.title || sermon.filename}>
                      {#snippet meta()}{formatDate(sermon.preachedDate)}{#if sermon.mainTexts[0]}{' · '}{sermon.mainTexts[0]}{/if}{/snippet}
                      {#snippet trailing()}{plural(sermon.yearsAgo, 'year')} ago{/snippet}
                    </ListRow>
                  </li>
                {/each}
              </ul>
            {:else}
              <EmptyState title="Nothing preached this week in earlier years" compact />
            {/if}
          </Card>
        </div>

        <div class="columns">
          <Card title="Sermons per year">
            {#if stats.perYear.length}
              <YearBars years={stats.perYear} hrefFor={(year) => href('/sermons', { year, ...preached })} />
            {:else}
              <EmptyState title="No dated sermons yet" compact />
            {/if}
            {#if stats.undated}
              <p class="footnote subtle">Not shown: {plural(stats.undated, 'sermon')} without a date or year.</p>
            {/if}
          </Card>

          <Card title="Bible coverage">
            {#snippet actions()}<Button href={href('/scriptures')} variant="ghost" size="sm" icon={BookOpen}>Scriptures</Button>{/snippet}
            <CoverageMiniGrid books={stats.bookCoverage} />
          </Card>
        </div>

        <Card title="Index status">
          {#snippet actions()}<Button href={href('/indexing')} variant="ghost" size="sm">Indexing</Button>{/snippet}
          <LibraryStatus {active} />
        </Card>
      {/if}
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
  .scroll {
    flex: 1;
    overflow-y: auto;
    padding: var(--space-6);
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
    max-width: var(--content-max);
  }
  .search {
    max-width: 640px;
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: var(--space-3);
  }
  .columns {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
    gap: var(--space-4);
    align-items: start;
  }
  .list {
    list-style: none;
    margin: calc(-1 * var(--space-2)) calc(-1 * var(--space-3));
  }
  .footnote {
    font-size: var(--text-12);
    margin-top: var(--space-2);
  }
</style>
