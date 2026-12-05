<!--
  Chip / tag in an entity hue (scripture, topic, series, location) or
  neutral. Clickable with `onclick` or `href`; removable with `onremove`.
-->
<script lang="ts">
  import X from '@lucide/svelte/icons/x';

  interface Props {
    label: string;
    hue?: 'scripture' | 'topic' | 'series' | 'location' | 'neutral';
    count?: number;
    href?: string;
    title?: string;
    selected?: boolean;
    onclick?: () => void;
    onremove?: () => void;
  }

  let { label, hue = 'neutral', count, href, title, selected = false, onclick, onremove }: Props = $props();
</script>

{#snippet content()}
  <span class="label">{label}</span>
  {#if count !== undefined}<span class="count tabular">{count}</span>{/if}
{/snippet}

<span class="chip {hue}" class:selected class:interactive={!!(href || onclick)}>
  {#if href}
    <a class="main" {href} {title}>{@render content()}</a>
  {:else if onclick}
    <button type="button" class="main" {title} aria-pressed={selected || undefined} {onclick}>{@render content()}</button>
  {:else}
    <span class="main" {title}>{@render content()}</span>
  {/if}
  {#if onremove}
    <button type="button" class="remove" aria-label="Remove {label}" title="Remove" onclick={onremove}>
      <X size={12} aria-hidden="true" />
    </button>
  {/if}
</span>

<style>
  .chip {
    --hue: var(--text-secondary);
    --hue-bg: var(--bg-raised);
    display: inline-flex;
    align-items: center;
    max-width: 100%;
    height: 22px;
    border-radius: var(--radius-full);
    background: var(--hue-bg);
    color: var(--hue);
    font-size: var(--text-12);
    font-weight: var(--weight-medium);
    line-height: 1;
    border: 1px solid transparent;
  }
  .neutral {
    border-color: var(--border-default);
    --hue: var(--text-secondary);
  }
  .scripture {
    --hue: var(--scripture);
    --hue-bg: var(--scripture-bg);
  }
  .topic {
    --hue: var(--topic);
    --hue-bg: var(--topic-bg);
  }
  .series {
    --hue: var(--series);
    --hue-bg: var(--series-bg);
  }
  .location {
    --hue: var(--location);
    --hue-bg: var(--location-bg);
  }
  .main {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    min-width: 0;
    height: 100%;
    padding: 0 var(--space-2);
    border: none;
    border-radius: inherit;
    background: none;
    color: inherit;
    font: inherit;
    text-decoration: none;
  }
  .label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .count {
    /* full strength: the chip tones pass AA only at full opacity */
    font-weight: var(--weight-regular);
  }
  .interactive .main:hover {
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .selected {
    border-color: var(--hue);
  }
  .remove {
    display: inline-flex;
    align-items: center;
    margin-right: 2px;
    padding: 2px;
    border: none;
    border-radius: var(--radius-full);
    background: none;
    color: inherit;
  }
  .remove:hover {
    background: var(--bg-hover);
  }
</style>
