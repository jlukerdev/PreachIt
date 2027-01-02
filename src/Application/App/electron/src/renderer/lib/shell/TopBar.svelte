<!-- Page header: title (h1), optional subtitle and main action beside it, page actions, and the global search trigger. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Search from '@lucide/svelte/icons/search';
  import Kbd from '../components/Kbd.svelte';
  import { openPalette } from '../stores/palette.svelte';
  import { app } from '../stores/app.svelte';
  import { isMac, shortcutLabel } from '../format';

  interface Props {
    title: string;
    subtitle?: string;
    /** the page's main action, beside the title */
    lead?: Snippet;
    actions?: Snippet;
    /** above the title (breadcrumbs) */
    above?: Snippet;
    showSearch?: boolean;
  }

  let { title, subtitle, lead, actions, above, showSearch = true }: Props = $props();
</script>

<header class="topbar" class:with-lead={!!lead}>
  <div class="heading">
    {#if above}{@render above()}{/if}
    <div class="title-row">
      <h1>{title}</h1>
      {#if subtitle}<span class="subtitle tabular">{subtitle}</span>{/if}
    </div>
  </div>
  {#if lead}<div class="lead">{@render lead()}</div>{/if}
  <div class="actions">
    {#if actions}{@render actions()}{/if}
    {#if showSearch}
      <!-- named by its visible text (WCAG 2.5.3); the shortcut is announced through aria-keyshortcuts -->
      <button type="button" class="search-trigger" aria-haspopup="dialog" aria-keyshortcuts={isMac(app.info?.platform) ? 'Meta+K' : 'Control+K'} onclick={openPalette}>
        <Search size={14} aria-hidden="true" />
        <span class="label">Search sermons…</span>
        <span class="shortcut" aria-hidden="true"><Kbd keys={shortcutLabel('K', app.info?.platform)} /></span>
      </button>
    {/if}
  </div>
</header>

<style>
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    min-height: var(--header-h);
    padding: var(--space-2) var(--space-6);
    border-bottom: 1px solid var(--border-default);
    background: var(--bg-app);
  }
  /* In a narrow window the other actions go below, and the title stays whole */
  .with-lead {
    flex-wrap: wrap;
    row-gap: var(--space-2);
  }
  .heading {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .title-row {
    display: flex;
    align-items: baseline;
    gap: var(--space-3);
    min-width: 0;
  }
  h1 {
    font-size: var(--text-18);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .subtitle {
    font-size: var(--text-13);
    color: var(--text-tertiary);
    white-space: nowrap;
  }
  .lead {
    flex-shrink: 0;
    margin-right: auto;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex-shrink: 0;
  }
  .search-trigger {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    height: 30px;
    padding: 0 var(--space-2) 0 var(--space-3);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background: var(--bg-surface);
    color: var(--text-tertiary);
    font: inherit;
    font-size: var(--text-13);
    text-align: left;
    text-decoration: none;
    cursor: pointer;
    min-width: 220px;
  }
  .label {
    flex: 1;
  }
  .search-trigger:hover {
    border-color: var(--border-strong);
    color: var(--text-secondary);
  }
  @media (max-width: 1000px) {
    .search-trigger {
      min-width: 0;
    }
    /* icon and shortcut only; the label still names the button */
    .label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      white-space: nowrap;
    }
  }
</style>
