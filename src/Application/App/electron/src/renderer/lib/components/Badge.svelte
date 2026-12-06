<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    kind?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';
    title?: string;
    children: Snippet;
  }

  let { kind = 'neutral', title, children }: Props = $props();
</script>

<span class="badge {kind}" {title}>{@render children()}</span>

<style>
  .badge {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    height: 20px;
    padding: 0 var(--space-2);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-default);
    background: var(--bg-raised);
    color: var(--text-secondary);
    font-size: var(--text-11);
    font-weight: var(--weight-semibold);
    white-space: nowrap;
  }
  .accent {
    background: var(--accent-subtle);
    border-color: transparent;
    color: var(--accent-fg);
  }
  .success {
    background: var(--success-bg);
    border-color: var(--success-border);
    color: var(--success-fg);
  }
  .warning {
    background: var(--warning-bg);
    border-color: var(--warning-border);
    color: var(--warning-fg);
  }
  .danger {
    background: var(--danger-bg);
    border-color: var(--danger-border);
    color: var(--danger-fg);
  }
  .info {
    background: var(--info-bg);
    border-color: var(--info-border);
    color: var(--info-fg);
  }
</style>
