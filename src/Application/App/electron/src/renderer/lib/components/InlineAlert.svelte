<script lang="ts">
  import type { Snippet } from 'svelte';
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import Info from '@lucide/svelte/icons/info';

  interface Props {
    kind?: 'info' | 'success' | 'warning' | 'danger';
    title?: string;
    /** role=alert for errors that appear while the user works */
    live?: boolean;
    children?: Snippet;
    actions?: Snippet;
  }

  let { kind = 'info', title, live = false, children, actions }: Props = $props();
  const ICONS = { success: CircleCheck, danger: CircleAlert, warning: TriangleAlert, info: Info };
  const Icon = $derived(ICONS[kind]);
</script>

<div class="alert {kind}" role={live ? (kind === 'danger' ? 'alert' : 'status') : undefined}>
  <span class="icon"><Icon size={16} aria-hidden="true" /></span>
  <div class="text">
    {#if title}<p class="title">{title}</p>{/if}
    {#if children}<div class="body">{@render children()}</div>{/if}
  </div>
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</div>

<style>
  .alert {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4);
    border: 1px solid var(--info-border);
    border-radius: var(--radius-md);
    background: var(--info-bg);
  }
  .icon {
    display: inline-flex;
    margin-top: 1px;
    color: var(--info-fg);
  }
  .success {
    border-color: var(--success-border);
    background: var(--success-bg);
  }
  .success .icon {
    color: var(--success-fg);
  }
  .warning {
    border-color: var(--warning-border);
    background: var(--warning-bg);
  }
  .warning .icon {
    color: var(--warning-fg);
  }
  .danger {
    border-color: var(--danger-border);
    background: var(--danger-bg);
  }
  .danger .icon {
    color: var(--danger-fg);
  }
  .text {
    flex: 1;
    min-width: 0;
    font-size: var(--text-13);
    line-height: var(--leading-normal);
  }
  .title {
    font-weight: var(--weight-semibold);
  }
  .body {
    color: var(--text-primary);
  }
  .actions {
    display: flex;
    gap: var(--space-2);
    flex-shrink: 0;
    align-self: center;
  }
</style>
