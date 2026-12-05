<!--
  Overview (Phase 2 version): library totals, recently preached, this week
  in past years. The full dashboard (§5.4) arrives in Phase 5.
-->
<script lang="ts">
  import TopBar from '../lib/shell/TopBar.svelte';
  import StatTile from '../lib/components/StatTile.svelte';
  import Card from '../lib/components/Card.svelte';
  import ListRow from '../lib/components/ListRow.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import LibraryState from './LibraryState.svelte';
  import { db } from '../lib/api';
  import { app, canQuery } from '../lib/stores/app.svelte';
  import { href } from '../lib/router.svelte';
  import { formatDate, formatDateTime, plural } from '../lib/format';
  import type { OverviewStats } from '../lib/types';

  let stats = $state<OverviewStats | null>(null);
  let error = $state<string | null>(null);

  $effect(() => {
    void app.dataVersion;
    if (!canQuery()) return;
    db.overviewStats()
      .then((result) => {
        stats = result;
        error = null;
      })
      .catch((e: Error) => (error = e.message));
  });
</script>

<div class="view">
  <TopBar title="Overview" />
  <LibraryState>
    <div class="scroll">
      {#if error}
        <EmptyState title="Couldn’t load the overview">{error}</EmptyState>
      {:else if !stats}
        <div class="tiles"><Skeleton lines={1} height="88px" /><Skeleton lines={1} height="88px" /><Skeleton lines={1} height="88px" /><Skeleton lines={1} height="88px" /></div>
      {:else}
        <div class="tiles">
          <StatTile label="Sermons" value={stats.totals.sermons} hint={stats.totals.archived ? `${stats.totals.archived} archived` : undefined} href={href('/sermons')} />
          <StatTile label="Series" value={stats.totals.series} href={href('/series')} />
          <StatTile label="Books preached from" value={stats.totals.booksWithMainText} hint="{stats.totals.booksPreached} cited" />
          <StatTile label="Locations" value={stats.totals.locations} />
        </div>

        <div class="columns">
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
              <EmptyState title="No dated sermons yet" compact />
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

        <p class="footnote subtle">
          Last indexed {formatDateTime(stats.lastIndexed)} · <a href={href('/indexing')}>Indexing</a>
          {#if stats.undated}{' · '}{plural(stats.undated, 'sermon')} without a date{/if}
        </p>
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
  }
</style>
