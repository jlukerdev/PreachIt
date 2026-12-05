<!-- Label + control + hint/error, shared by the text inputs. -->
<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    id: string;
    label: string;
    hideLabel?: boolean;
    hint?: string;
    error?: string | null;
    /** shown at the end of the label row (e.g. an "Edited" marker) */
    aside?: Snippet;
    children: Snippet;
  }

  let { id, label, hideLabel = false, hint, error, aside, children }: Props = $props();
</script>

<div class="field">
  <div class="label-row" class:visually-hidden={hideLabel}>
    <label for={id}>{label}</label>
    {#if aside}<span class="aside">{@render aside()}</span>{/if}
  </div>
  {@render children()}
  {#if error}
    <p class="message error" id="{id}-error">{error}</p>
  {:else if hint}
    <p class="message" id="{id}-hint">{hint}</p>
  {/if}
</div>

<style>
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
  }
  .label-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-2);
  }
  label {
    font-size: var(--text-12);
    font-weight: var(--weight-medium);
    color: var(--text-secondary);
  }
  .aside {
    font-size: var(--text-12);
  }
  .message {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .error {
    color: var(--danger-fg);
  }
</style>
