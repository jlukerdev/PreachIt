<!--
  Main navigation: links (real <a href>, keyboard-reachable), collapsible to
  icons, with a status footer (indexer, database, last indexed).
-->
<script lang="ts">
  import PanelLeftClose from '@lucide/svelte/icons/panel-left-close';
  import PanelLeftOpen from '@lucide/svelte/icons/panel-left-open';
  import { FOOTER_NAV, mainNav, type NavItem } from '../nav';
  import { route, viewHref } from '../router.svelte';
  import { app } from '../stores/app.svelte';
  import { indexer } from '../stores/indexer.svelte';
  import { inbox } from '../stores/inbox.svelte';
  import { formatDateTime, shortcutLabel } from '../format';

  let { collapsed = $bindable(false) }: { collapsed?: boolean } = $props();

  const status = $derived.by(() => {
    if (indexer.running) {
      const p = indexer.progress;
      const label = indexer.upgrading ? 'Upgrading database' : 'Indexing';
      return { tone: 'busy', text: p && p.total ? `${label} ${p.done} / ${p.total}` : `${label}…` };
    }
    if (!app.connected) return { tone: 'warn', text: 'No database' };
    if (app.schema?.needsUpgrade) return { tone: 'warn', text: 'Database needs upgrade' };
    return { tone: 'ok', text: `Indexed ${formatDateTime(app.lastIndexed)}` };
  });
</script>

{#snippet link(item: NavItem)}
  {@const current = route.name === item.name}
  <li>
    <a
      href={viewHref(item.name, item.path)}
      class="link"
      aria-current={current ? 'page' : undefined}
      title={collapsed ? item.label : item.shortcut ? `${item.label} (${shortcutLabel(item.shortcut, app.info?.platform)})` : undefined}
    >
      <item.icon size={18} aria-hidden="true" />
      <span class="text" class:visually-hidden={collapsed}>{item.label}</span>
      {#if item.name === 'indexing' && indexer.running}<span class="dot busy" aria-hidden="true"></span>{/if}
      {#if item.name === 'inbox' && inbox.entries.length}
        <span class="count tabular" class:visually-hidden={collapsed}>{inbox.entries.length} <span class="visually-hidden">waiting</span></span>
      {/if}
    </a>
  </li>
{/snippet}

<nav class="sidebar" class:collapsed aria-label="Main">
  <div class="brand">
    <span class="mark" aria-hidden="true">P</span>
    <span class="name" class:visually-hidden={collapsed}>Preach It</span>
  </div>

  <ul class="items">
    {#each mainNav(app.config, app.library) as item (item.name)}{@render link(item)}{/each}
  </ul>

  <ul class="items footer-items">
    {#each FOOTER_NAV as item (item.name)}{@render link(item)}{/each}
  </ul>

  <div class="status" title={status.text}>
    <span class="dot {status.tone}" aria-hidden="true"></span>
    <span class="status-text" class:visually-hidden={collapsed}>{status.text}</span>
  </div>

  <button
    type="button"
    class="collapse"
    aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
    title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
    aria-expanded={!collapsed}
    onclick={() => (collapsed = !collapsed)}
  >
    {#if collapsed}<PanelLeftOpen size={16} aria-hidden="true" />{:else}<PanelLeftClose size={16} aria-hidden="true" />{/if}
  </button>
</nav>

<style>
  .sidebar {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    width: var(--sidebar-w);
    height: 100%;
    padding: var(--space-3) var(--space-2);
    background: var(--bg-surface);
    border-right: 1px solid var(--border-default);
    transition: width var(--motion-base) var(--ease-standard);
    overflow: hidden;
  }
  .collapsed {
    width: var(--sidebar-w-collapsed);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    height: 36px;
    padding: 0 var(--space-2);
    margin-bottom: var(--space-3);
  }
  .mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    border-radius: var(--radius-md);
    background: var(--accent);
    color: var(--text-on-accent);
    font-family: var(--font-serif);
    font-weight: var(--weight-semibold);
    font-size: var(--text-14);
  }
  .name {
    font-size: var(--text-16);
    font-weight: var(--weight-semibold);
    white-space: nowrap;
  }
  .items {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .footer-items {
    margin-top: auto;
    padding-top: var(--space-2);
    border-top: 1px solid var(--border-subtle);
  }
  .link {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--space-3);
    height: 34px;
    padding: 0 var(--space-3);
    border-radius: var(--radius-md);
    color: var(--text-secondary);
    text-decoration: none;
    font-size: var(--text-13);
    font-weight: var(--weight-medium);
    white-space: nowrap;
  }
  .link:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .link[aria-current='page'] {
    background: var(--bg-selected);
    color: var(--text-primary);
  }
  .link[aria-current='page']::before {
    content: '';
    position: absolute;
    left: 0;
    top: 8px;
    bottom: 8px;
    width: 2px;
    border-radius: 2px;
    background: var(--accent);
  }
  .link :global(svg) {
    flex-shrink: 0;
  }
  .status {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    font-size: var(--text-11);
    color: var(--text-tertiary);
    white-space: nowrap;
  }
  .status-text {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dot {
    flex-shrink: 0;
    width: 7px;
    height: 7px;
    border-radius: var(--radius-full);
    background: var(--success);
  }
  .dot.warn {
    background: var(--warning);
  }
  .dot.busy {
    background: var(--accent);
    animation: pulse 1.2s ease-in-out infinite;
  }
  .link .dot {
    margin-left: auto;
  }
  .count {
    margin-left: auto;
    min-width: 20px;
    padding: 0 var(--space-1);
    border-radius: var(--radius-full);
    background: var(--bg-raised);
    border: 1px solid var(--border-default);
    color: var(--text-secondary);
    font-size: var(--text-11);
    text-align: center;
  }
  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .dot.busy {
      animation: none;
    }
  }
  .collapse {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    align-self: flex-start;
    width: 32px;
    height: 28px;
    margin-left: var(--space-1);
    border: none;
    border-radius: var(--radius-md);
    background: none;
    color: var(--text-tertiary);
  }
  .collapse:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
</style>
