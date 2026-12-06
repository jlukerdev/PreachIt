<!--
  Renders a search snippet: escaped text whose only markup is <mark>…</mark>
  (src/main/db/fts.js). Parsed into text and mark segments and rendered as
  text nodes, so no HTML from the database is ever interpreted.
-->
<script lang="ts">
  import { highlightSegments } from '../highlight';

  let { html }: { html: string } = $props();
  const segments = $derived(highlightSegments(html));
</script>

<span class="highlight">{#each segments as segment, index (index)}{#if segment.mark}<mark>{segment.text}</mark>{:else}{segment.text}{/if}{/each}</span>

<style>
  mark {
    background: var(--accent-subtle);
    color: var(--accent-fg);
    border-radius: 2px;
    padding: 0 1px;
  }
</style>
