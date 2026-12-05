<!--
  Verse coverage for one chapter (§3.3): a bar per verse, as tall as the
  number of sermons citing that verse specifically (whole-chapter citations
  are left out of the height, or every bar would rise by the same amount).
  Each bar opens that verse's passage page. One Tab stop; ←/→ move.
-->
<script lang="ts">
  import { passageHref } from '../scripture-links';
  import { roving } from '../roving';
  import { plural } from '../format';
  import type { VerseStats } from '../types';

  interface Props {
    stats: VerseStats;
    /** verses to mark (the passage being shown), inclusive */
    highlight?: { from: number; to: number } | null;
  }

  let { stats, highlight = null }: Props = $props();

  const max = $derived(Math.max(1, ...stats.verses.map((v) => v.specificCount)));
  const ref = (verse: number) => `${stats.book.name} ${stats.chapter}:${verse}`;
  const marked = (verse: number) => !!highlight && verse >= highlight.from && verse <= highlight.to;
  // Labels far enough apart for three digits in long chapters (Psalm 119)
  const step = $derived(stats.verseCount > 100 ? 20 : stats.verseCount > 50 ? 10 : 5);
  const tick = (verse: number) => verse === 1 || verse % step === 0;
  function describe(v: VerseStats['verses'][number]) {
    const specific = v.specificCount === v.sermonCount ? '' : `, ${v.specificCount} citing it specifically`;
    return `${ref(v.verse)}: ${plural(v.sermonCount, 'sermon')}${specific}`;
  }
</script>

<figure class="ribbon">
  <figcaption class="caption">
    Verse coverage
    {#if stats.wholeChapter}
      <span class="subtle">· bars leave out {plural(stats.wholeChapter, 'sermon')} citing the whole chapter</span>
    {/if}
  </figcaption>
  <nav class="bars" aria-label="Verses of {stats.book.name} {stats.chapter}" use:roving style:--verses={stats.verseCount}>
    {#each stats.verses as v (v.verse)}
      <a
        class="bar"
        class:marked={marked(v.verse)}
        class:empty={v.sermonCount === 0}
        href={passageHref(ref(v.verse))}
        title={describe(v)}
        aria-current={marked(v.verse) && highlight?.from === highlight?.to ? 'page' : undefined}
        data-roving
      >
        <span class="fill" class:main={v.mainCount > 0} style:height="{v.specificCount ? Math.max(8, Math.round((v.specificCount / max) * 100)) : 0}%"></span>
      </a>
    {/each}
  </nav>
  <div class="ticks" aria-hidden="true" style:--verses={stats.verseCount}>
    {#each stats.verses as v (v.verse)}<span class="tick tabular">{tick(v.verse) ? v.verse : ''}</span>{/each}
  </div>
</figure>

<style>
  .ribbon {
    margin: 0;
  }
  .caption {
    font-size: var(--text-12);
    color: var(--text-secondary);
    margin-bottom: var(--space-2);
  }
  .bars,
  .ticks {
    display: grid;
    grid-template-columns: repeat(var(--verses), minmax(0, 1fr));
    gap: 1px;
  }
  .bars {
    height: 56px;
    align-items: end;
    border-bottom: 1px solid var(--border-default);
  }
  .bar {
    position: relative;
    display: flex;
    align-items: flex-end;
    height: 100%;
    border-radius: 2px 2px 0 0;
  }
  .bar:hover {
    background: var(--bg-hover);
  }
  .bar.marked {
    background: var(--accent-subtle);
  }
  .fill {
    display: block;
    width: 100%;
    background: var(--scripture);
    border-radius: 2px 2px 0 0;
    opacity: 0.75;
  }
  .fill.main {
    opacity: 1;
  }
  .bar:hover .fill,
  .bar:focus-visible .fill {
    opacity: 1;
  }
  .ticks {
    margin-top: 2px;
  }
  .tick {
    font-size: var(--text-11);
    color: var(--text-tertiary);
    text-align: center;
    overflow: visible;
    white-space: nowrap;
  }
</style>
