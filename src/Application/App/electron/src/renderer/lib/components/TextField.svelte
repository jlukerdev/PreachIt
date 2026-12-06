<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLInputAttributes } from 'svelte/elements';
  import Field from './Field.svelte';

  interface Props extends Omit<HTMLInputAttributes, 'value' | 'children'> {
    label: string;
    hideLabel?: boolean;
    value?: string;
    hint?: string;
    error?: string | null;
    mono?: boolean;
    input?: HTMLInputElement | null;
    aside?: Snippet;
    /** controls after the input (e.g. a Browse button) */
    trailing?: Snippet;
  }

  let {
    label,
    hideLabel = false,
    value = $bindable(''),
    hint,
    error,
    mono = false,
    input = $bindable(null),
    aside,
    trailing,
    id: givenId,
    type = 'text',
    ...rest
  }: Props = $props();

  const uid = $props.id();
  const id = $derived(givenId ?? uid);
</script>

<Field {id} {label} {hideLabel} {hint} {error} {aside}>
  <div class="row">
    <input
      bind:this={input}
      bind:value
      {id}
      {type}
      class:mono
      aria-invalid={error ? 'true' : undefined}
      aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
      {...rest}
    />
    {#if trailing}{@render trailing()}{/if}
  </div>
</Field>

<style>
  .row {
    display: flex;
    gap: var(--space-2);
    align-items: center;
  }
  input {
    flex: 1;
    min-width: 0;
    height: 32px;
    padding: 0 var(--space-3);
    background: var(--bg-field);
    border: 1px solid var(--border-control);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    font-size: var(--text-13);
  }
  input::placeholder {
    color: var(--text-tertiary);
  }
  input:focus-visible {
    outline-offset: 0;
    border-color: var(--focus-ring);
  }
  input:read-only,
  input:disabled {
    color: var(--text-secondary);
  }
  input[aria-invalid='true'] {
    border-color: var(--danger);
  }
  .mono {
    font-family: var(--font-mono);
    font-size: var(--text-12);
  }
</style>
