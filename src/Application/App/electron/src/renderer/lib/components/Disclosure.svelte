<script lang="ts">
  import type { Snippet } from 'svelte';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';

  interface Props {
    label: string;
    open?: boolean;
    /** shown after the label (e.g. a count) */
    meta?: string;
    level?: 2 | 3 | 4;
    children: Snippet;
  }

  let { label, open = $bindable(false), meta, level = 3, children }: Props = $props();
  const id = $props.id();
</script>

<div class="disclosure">
  <svelte:element this={`h${level}`} class="heading">
    <button type="button" aria-expanded={open} aria-controls={id} onclick={() => (open = !open)}>
      <span class="chevron" class:open><ChevronRight size={14} aria-hidden="true" /></span>
      {label}
      {#if meta}<span class="meta">{meta}</span>{/if}
    </button>
  </svelte:element>
  <div {id} class="panel" hidden={!open}>
    {#if open}{@render children()}{/if}
  </div>
</div>

<style>
  .heading {
    font-size: inherit;
    font-weight: inherit;
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-1) 0;
    border: none;
    background: none;
    color: var(--text-primary);
    font-size: var(--text-13);
    font-weight: var(--weight-semibold);
  }
  .chevron {
    display: inline-flex;
    color: var(--text-tertiary);
    transition: transform var(--motion-fast) var(--ease-standard);
  }
  .chevron.open {
    transform: rotate(90deg);
  }
  .meta {
    margin-left: var(--space-1);
    font-weight: var(--weight-regular);
    color: var(--text-tertiary);
  }
  .panel {
    padding-top: var(--space-2);
  }
</style>
