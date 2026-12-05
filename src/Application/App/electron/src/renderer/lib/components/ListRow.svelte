<!-- A row in a list: primary text, secondary meta, optional trailing content. -->
<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    href?: string;
    onclick?: () => void;
    title: string;
    meta?: Snippet;
    trailing?: Snippet;
    current?: boolean;
  }

  let { href, onclick, title, meta, trailing, current = false }: Props = $props();
</script>

{#snippet body()}
  <span class="text">
    <span class="title">{title}</span>
    {#if meta}<span class="meta">{@render meta()}</span>{/if}
  </span>
  {#if trailing}<span class="trailing">{@render trailing()}</span>{/if}
{/snippet}

{#if href}
  <a class="row" {href} aria-current={current ? 'true' : undefined}>{@render body()}</a>
{:else if onclick}
  <button type="button" class="row" aria-current={current ? 'true' : undefined} {onclick}>{@render body()}</button>
{:else}
  <div class="row">{@render body()}</div>
{/if}

<style>
  .row {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    width: 100%;
    padding: var(--space-2) var(--space-3);
    border: none;
    border-radius: var(--radius-md);
    background: none;
    color: inherit;
    text-align: left;
    text-decoration: none;
  }
  a.row:hover,
  button.row:hover {
    background: var(--bg-hover);
  }
  .row[aria-current='true'] {
    background: var(--bg-selected);
  }
  .text {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
  }
  .title {
    font-size: var(--text-13);
    font-weight: var(--weight-medium);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    font-size: var(--text-12);
    color: var(--text-tertiary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .trailing {
    flex-shrink: 0;
    color: var(--text-tertiary);
    font-size: var(--text-12);
  }
</style>
