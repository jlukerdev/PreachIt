<!--
  A chat answer: the Markdown Claude writes, as paragraphs, headings, lists
  and quotes built from components (lib/chat.ts parseAnswer), never as HTML.
  [[sermon:123]] becomes a link to the sermon showing its title. While the
  answer streams, half-written Markdown shows as plain text until it closes.
-->
<script lang="ts">
  import { parseAnswer } from '../chat';
  import ChatInline from './ChatInline.svelte';

  let { text, streaming = false }: { text: string; streaming?: boolean } = $props();

  const blocks = $derived(parseAnswer(text));
</script>

<div class="answer" aria-busy={streaming ? 'true' : undefined}>
  {#each blocks as block, i (i)}
    {#if block.type === 'p'}
      <p><ChatInline parts={block.children} /></p>
    {:else if block.type === 'h'}
      <svelte:element this={`h${block.level}`} class="heading"><ChatInline parts={block.children} /></svelte:element>
    {:else if block.type === 'quote'}
      <blockquote><ChatInline parts={block.children} /></blockquote>
    {:else if block.type === 'rule'}
      <hr />
    {:else if block.ordered}
      <ol start={block.start}>
        {#each block.items as item, j (j)}<li><ChatInline parts={item} /></li>{/each}
      </ol>
    {:else}
      <ul>
        {#each block.items as item, j (j)}<li><ChatInline parts={item} /></li>{/each}
      </ul>
    {/if}
  {/each}
</div>

<style>
  .answer {
    font-size: var(--text-14);
    line-height: var(--leading-relaxed);
    color: var(--text-primary);
    overflow-wrap: anywhere;
  }
  .answer > :first-child {
    margin-top: 0;
  }
  .answer > :last-child {
    margin-bottom: 0;
  }
  p,
  ul,
  ol,
  blockquote {
    margin: 0 0 var(--space-3);
  }
  ul,
  ol {
    padding-left: var(--space-5);
  }
  li + li {
    margin-top: var(--space-1);
  }
  .heading {
    margin: var(--space-4) 0 var(--space-2);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-tight);
  }
  h2.heading {
    font-size: var(--text-16);
  }
  h3.heading,
  h4.heading {
    font-size: var(--text-14);
  }
  hr {
    border: none;
    border-top: 1px solid var(--border-default);
    margin: var(--space-4) 0;
  }
  blockquote {
    padding-left: var(--space-3);
    border-left: 3px solid var(--border-strong);
    color: var(--text-secondary);
    font-family: var(--font-serif);
  }
</style>
