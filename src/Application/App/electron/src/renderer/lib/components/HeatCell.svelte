<!--
  A cell shaded by value/max (a heat map): the accent mixed into the surface
  at 12–100% of the theme's --heat-max, which keeps text-primary on it at
  AA contrast. Zero is dimmed. Clickable with href/onclick.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    value: number;
    max: number;
    label: string;
    href?: string;
    onclick?: () => void;
    title?: string;
    /** the page or item being shown (aria-current) */
    current?: boolean;
    /** take part in a roving-focus group (lib/roving.ts) */
    roving?: boolean;
    children?: Snippet;
  }

  let { value, max, label, href, onclick, title, current = false, roving = false, children }: Props = $props();
  const ariaCurrent = $derived(current ? (href ? 'page' : 'true') : undefined);
  const level = $derived(value <= 0 || max <= 0 ? 0 : 0.12 + (Math.min(value, max) / max) * 0.88);
</script>

{#snippet body()}
  {#if children}{@render children()}{:else}<span class="label">{label}</span><span class="value tabular">{value}</span>{/if}
{/snippet}

{#if href}
  <a class="cell" class:zero={value <= 0} class:current {href} {title} aria-current={ariaCurrent} data-roving={roving ? '' : undefined} style:--heat-level={level.toFixed(3)}>{@render body()}</a>
{:else if onclick}
  <button type="button" class="cell" class:zero={value <= 0} class:current {title} {onclick} aria-current={ariaCurrent} data-roving={roving ? '' : undefined} style:--heat-level={level.toFixed(3)}>{@render body()}</button>
{:else}
  <div class="cell" class:zero={value <= 0} {title} style:--heat-level={level.toFixed(3)}>{@render body()}</div>
{/if}

<style>
  .cell {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: var(--space-1);
    min-height: 48px;
    padding: var(--space-2);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background: color-mix(in srgb, var(--accent) calc(var(--heat-level) * var(--heat-max)), var(--bg-surface));
    color: var(--text-primary);
    font: inherit;
    text-align: left;
    text-decoration: none;
  }
  .zero {
    background: var(--bg-surface);
    color: var(--text-tertiary);
  }
  a.cell:hover,
  button.cell:hover {
    border-color: var(--text-secondary);
  }
  .current {
    outline: 2px solid var(--text-primary);
    outline-offset: 1px;
  }
  .label {
    font-size: var(--text-12);
    font-weight: var(--weight-medium);
  }
  .value {
    font-size: var(--text-13);
  }
</style>
