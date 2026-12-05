<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';

  let { items }: { items: Array<{ label: string; href?: string }> } = $props();
</script>

<nav aria-label="Breadcrumb">
  <ol>
    {#each items as item, index (index)}
      <li>
        {#if index > 0}<ChevronRight size={12} aria-hidden="true" />{/if}
        {#if item.href && index < items.length - 1}
          <a href={item.href}>{item.label}</a>
        {:else}
          <span aria-current={index === items.length - 1 ? 'page' : undefined}>{item.label}</span>
        {/if}
      </li>
    {/each}
  </ol>
</nav>

<style>
  ol {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
    list-style: none;
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  li {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
  }
  a {
    color: var(--text-secondary);
    text-decoration: none;
  }
  a:hover {
    color: var(--text-primary);
    text-decoration: underline;
  }
  [aria-current='page'] {
    color: var(--text-primary);
  }
</style>
