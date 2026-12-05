<!--
  Topics, for now: every theme and category name with its sermon count,
  filterable, each opening the Sermons list filtered to it. The consolidated
  topic vocabulary and the full Topics view (§5.3, combining topics) come
  in Phase 4; this keeps browsing by theme and category available in the new
  interface until then.
-->
<script lang="ts">
  import Tags from '@lucide/svelte/icons/tags';
  import TopBar from '../lib/shell/TopBar.svelte';
  import SearchField from '../lib/components/SearchField.svelte';
  import SegmentedControl from '../lib/components/SegmentedControl.svelte';
  import Chip from '../lib/components/Chip.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import LibraryState from './LibraryState.svelte';
  import { db } from '../lib/api';
  import { app, canQuery } from '../lib/stores/app.svelte';
  import { href } from '../lib/router.svelte';
  import { onShortcut } from '../lib/shortcuts';
  import { filterOptions } from '../lib/sermon-filter';
  import { plural, shortcutLabel } from '../lib/format';

  let { active }: { active: boolean } = $props();

  let topics = $state<Array<{ name: string; count: number }>>([]);
  let loaded = $state(false);
  let error = $state<string | null>(null);
  let query = $state('');
  let order = $state<'count' | 'name'>('count');
  let input = $state<HTMLInputElement | null>(null);

  $effect(() => {
    void app.dataVersion;
    if (!canQuery()) return;
    db.listSermons()
      .then((rows) => {
        topics = filterOptions(rows, false).topics;
        error = null;
        loaded = true;
      })
      .catch((e: Error) => {
        error = e.message;
        loaded = true;
      });
  });

  const fold = (s: string) => s.toLowerCase();
  const shown = $derived.by(() => {
    const words = fold(query).split(/\s+/).filter(Boolean);
    const list = topics.filter((t) => words.every((w) => fold(t.name).includes(w)));
    return order === 'name' ? [...list].sort((a, b) => a.name.localeCompare(b.name)) : list;
  });

  $effect(() => {
    if (!active) return;
    return onShortcut('focus-filter', () => {
      input?.focus();
      input?.select();
    });
  });
</script>

<div class="view">
  <TopBar title="Topics" subtitle={loaded ? plural(topics.length, 'topic') : undefined} />
  <LibraryState>
    <div class="scroll">
      <div class="page">
        <div class="toolbar">
          <div class="field">
            <SearchField label="Filter topics" placeholder="Filter topics…" shortcut={shortcutLabel('F', app.info?.platform)} bind:value={query} bind:input />
          </div>
          <SegmentedControl label="Order" size="sm" bind:value={order} options={[{ value: 'count', label: 'Most used' }, { value: 'name', label: 'A–Z' }]} />
        </div>
        <p class="note subtle">
          These are the themes and categories found when indexing. They are being merged into one shorter topic list,
          after which topics can be combined here.
        </p>
        {#if error}
          <EmptyState title="Couldn’t load topics">{error}</EmptyState>
        {:else if !loaded}
          <Skeleton lines={4} height="28px" />
        {:else if topics.length === 0}
          <EmptyState icon={Tags} title="No topics yet">Topics come from indexing with Claude turned on.</EmptyState>
        {:else if shown.length === 0}
          <EmptyState title="No topics match “{query}”" compact />
        {:else}
          <ul class="chips" aria-label="Topics">
            {#each shown as topic (topic.name)}
              <li><Chip label={topic.name} count={topic.count} hue="topic" href={href('/sermons', { topic: topic.name })} title="Sermons on {topic.name}" /></li>
            {/each}
          </ul>
        {/if}
      </div>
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
    min-height: 0;
    height: 100%;
    overflow-y: auto;
  }
  .page {
    max-width: 1080px;
    padding: var(--space-4) var(--space-6) var(--space-8);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-3);
  }
  .field {
    flex: 1 1 240px;
    max-width: 360px;
  }
  .note {
    margin: 0;
    font-size: var(--text-12);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }
</style>
