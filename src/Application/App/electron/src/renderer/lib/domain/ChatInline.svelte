<!-- The inline parts of a chat answer (lib/chat.ts parseInline): text, bold, italics, code and sermon links. -->
<script lang="ts">
  import type { Inline } from '../chat';
  import SermonLink from './SermonLink.svelte';
  import Self from './ChatInline.svelte';

  let { parts }: { parts: Inline[] } = $props();
</script>

{#each parts as part, i (i)}
  {#if part.type === 'text'}{part.text}{:else if part.type === 'strong'}<strong><Self parts={part.children} /></strong>{:else if part.type === 'em'}<em><Self parts={part.children} /></em>{:else if part.type === 'code'}<code>{part.text}</code>{:else if part.type === 'sermon'}<SermonLink id={part.id} />{/if}
{/each}

<style>
  code {
    font-family: var(--font-mono);
    font-size: 0.92em;
    padding: 0 var(--space-0-5);
    background: var(--bg-sunken);
    border-radius: var(--radius-sm);
  }
  strong {
    font-weight: var(--weight-semibold);
  }
</style>
