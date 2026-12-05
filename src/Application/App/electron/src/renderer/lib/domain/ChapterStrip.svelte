<!--
  A book's chapters as a heat strip: each chapter shaded by the sermons
  citing it, numbered, opening the chapter's page. One Tab stop; ←/→ move
  between chapters.
-->
<script lang="ts">
  import HeatCell from '../components/HeatCell.svelte';
  import { chapterHref } from '../scripture-links';
  import { roving } from '../roving';
  import { plural } from '../format';
  import type { ChapterStats } from '../types';

  interface Props {
    stats: ChapterStats;
    /** the chapter being shown */
    current?: number | null;
  }

  let { stats, current = null }: Props = $props();
  const max = $derived(Math.max(1, ...stats.chapters.map((c) => c.sermonCount)));
</script>

<nav class="strip" aria-label="Chapters of {stats.book.name}" use:roving>
  {#each stats.chapters as c (c.chapter)}
    <HeatCell
      value={c.sermonCount}
      {max}
      label={String(c.chapter)}
      href={chapterHref(stats.book.id, c.chapter)}
      current={c.chapter === current}
      roving
      title="{stats.book.name} {c.chapter}: {plural(c.sermonCount, 'sermon')}{c.mainCount ? `, ${c.mainCount} as a main text` : ''}"
    >
      <span class="num tabular">{c.chapter}</span>
      <span class="count tabular">{c.sermonCount || ''}</span>
    </HeatCell>
  {/each}
</nav>

<style>
  .strip {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
    gap: var(--space-1);
  }
  .strip :global(.cell) {
    min-height: 40px;
    padding: var(--space-1) var(--space-2);
    gap: 0;
  }
  .num {
    font-size: var(--text-13);
    font-weight: var(--weight-semibold);
  }
  .count {
    font-size: var(--text-11);
    min-height: 1em;
  }
</style>
