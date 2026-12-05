<script lang="ts">
  interface Props {
    label: string;
    value: number | string;
    hint?: string;
    href?: string;
  }

  let { label, value, hint, href }: Props = $props();
  const shown = $derived(typeof value === 'number' ? value.toLocaleString('en-US') : value);
</script>

{#if href}
  <a class="tile link" {href}>
    <span class="value tabular">{shown}</span>
    <span class="label">{label}</span>
    {#if hint}<span class="hint">{hint}</span>{/if}
  </a>
{:else}
  <div class="tile">
    <span class="value tabular">{shown}</span>
    <span class="label">{label}</span>
    {#if hint}<span class="hint">{hint}</span>{/if}
  </div>
{/if}

<style>
  .tile {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
    padding: var(--space-4);
    background: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-1);
    color: inherit;
    text-decoration: none;
  }
  .link:hover {
    border-color: var(--border-strong);
    background: var(--bg-raised);
  }
  .value {
    font-size: var(--text-28);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-tight);
  }
  .label {
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  .hint {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
</style>
