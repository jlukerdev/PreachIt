<script lang="ts">
  import type { IconComponent } from '../icons';
  import type { Snippet } from 'svelte';

  interface Props {
    icon?: IconComponent;
    title: string;
    children?: Snippet;
    actions?: Snippet;
    compact?: boolean;
  }

  let { icon: Icon, title, children, actions, compact = false }: Props = $props();
</script>

<div class="empty" class:compact>
  {#if Icon}<span class="icon"><Icon size={compact ? 20 : 28} aria-hidden="true" /></span>{/if}
  <p class="title">{title}</p>
  {#if children}<div class="description">{@render children()}</div>{/if}
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</div>

<style>
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--space-2);
    padding: var(--space-12) var(--space-6);
    max-width: 480px;
    margin: 0 auto;
  }
  .compact {
    padding: var(--space-6) var(--space-4);
  }
  .icon {
    display: inline-flex;
    color: var(--text-tertiary);
    margin-bottom: var(--space-1);
  }
  .title {
    font-size: var(--text-16);
    font-weight: var(--weight-semibold);
  }
  .compact .title {
    font-size: var(--text-14);
  }
  .description {
    font-size: var(--text-13);
    color: var(--text-secondary);
    line-height: var(--leading-relaxed);
  }
  .actions {
    display: flex;
    gap: var(--space-2);
    margin-top: var(--space-2);
  }
</style>
