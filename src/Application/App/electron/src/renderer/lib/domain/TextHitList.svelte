<!--
  Full-text results (TextHit[]): the snippet with its matches marked, where
  the words were found, and the main texts as links.
-->
<script lang="ts">
  import SermonHit from './SermonHit.svelte';
  import ScriptureRef from './ScriptureRef.svelte';
  import Highlight from '../components/Highlight.svelte';
  import type { TextHit } from '../types';

  interface Props {
    hits: TextHit[];
    selectedId?: number | null;
    onselect: (id: number) => void;
  }

  let { hits, selectedId = null, onselect }: Props = $props();

  const COLUMN_LABELS: Record<string, string> = {
    title: 'title',
    summary: 'summary',
    topics: 'topics',
    scriptures: 'scripture',
    application_points: 'sermon points',
    series: 'series',
    body: 'text',
  };
</script>

<ul class="list">
  {#each hits as hit (hit.id)}
    <SermonHit sermon={hit} selected={hit.id === selectedId} {onselect}>
      {#if hit.snippet}<p class="snippet"><Highlight html={hit.snippet} /></p>{/if}
      <p class="foot">
        {#if hit.mainTexts.length}
          <span class="refs">{#each hit.mainTexts as text, i (i)}{#if i > 0}{'; '}{/if}<ScriptureRef reference={text} />{/each}</span>
        {/if}
        {#if hit.matchedIn.length}
          <span class="matched">Found in {hit.matchedIn.map((c) => COLUMN_LABELS[c] ?? c).join(', ')}</span>
        {/if}
      </p>
    </SermonHit>
  {/each}
</ul>

<style>
  .list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
  }
  .snippet {
    margin: 0;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .foot {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-3);
    margin: var(--space-1) 0 0;
    font-size: var(--text-12);
  }
  .matched {
    color: var(--text-tertiary);
  }
</style>
