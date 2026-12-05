<!-- Page header: title (h1), optional subtitle, page actions, and the global search trigger. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Search from '@lucide/svelte/icons/search';
  import Kbd from '../components/Kbd.svelte';
  import { href } from '../router.svelte';
  import { app } from '../stores/app.svelte';
  import { shortcutLabel } from '../format';

  interface Props {
    title: string;
    subtitle?: string;
    actions?: Snippet;
    /** above the title (breadcrumbs) */
    above?: Snippet;
    showSearch?: boolean;
  }

  let { title, subtitle, actions, above, showSearch = true }: Props = $props();
</script>

<header class="topbar">
  <div class="heading">
    {#if above}{@render above()}{/if}
    <div class="title-row">
      <h1>{title}</h1>
      {#if subtitle}<span class="subtitle tabular">{subtitle}</span>{/if}
    </div>
  </div>
  <div class="actions">
    {#if actions}{@render actions()}{/if}
    {#if showSearch}
      <a class="search-trigger" href={href('/search')} aria-label="Search sermons">
        <Search size={14} aria-hidden="true" />
        <span>Search sermons…</span>
        <Kbd keys={shortcutLabel('K', app.info?.platform)} />
      </a>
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
    font-size: var(--text-13);
    text-decoration: none;
    min-width: 220px;
  }
  .search-trigger span {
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
    .search-trigger span {
      display: none;
    }
  }
</style>
