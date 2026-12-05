<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    title?: string;
    description?: string;
    /** heading level of the title */
    level?: 2 | 3;
    actions?: Snippet;
    children: Snippet;
    id?: string;
  }

  let { title, description, level = 2, actions, children, id }: Props = $props();
</script>

<section class="card" {id} aria-labelledby={title && id ? `${id}-title` : undefined}>
  {#if title || actions}
    <header>
      <div>
        {#if title}
          <svelte:element this={`h${level}`} class="title" id={id ? `${id}-title` : undefined}>{title}</svelte:element>
        {/if}
        {#if description}<p class="description">{description}</p>{/if}
      </div>
      {#if actions}<div class="actions">{@render actions()}</div>{/if}
    </header>
  {/if}
  {@render children()}
</section>

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    padding: var(--space-5);
    background: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-1);
    min-width: 0;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--space-4);
  }
  .title {
    font-size: var(--text-16);
  }
  .description {
    margin-top: var(--space-1);
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  .actions {
    display: flex;
    gap: var(--space-2);
    flex-shrink: 0;
  }
</style>
