<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLTextareaAttributes } from 'svelte/elements';
  import Field from './Field.svelte';

  interface Props extends Omit<HTMLTextareaAttributes, 'value'> {
    label: string;
    hideLabel?: boolean;
    value?: string;
    hint?: string;
    error?: string | null;
    mono?: boolean;
    aside?: Snippet;
    /** the textarea, for focusing it */
    element?: HTMLTextAreaElement | null;
  }

  let {
    label,
    hideLabel = false,
    value = $bindable(''),
    hint,
    error,
    mono = false,
    aside,
    id: givenId,
    rows = 4,
    element = $bindable(null),
    ...rest
  }: Props = $props();

  const uid = $props.id();
  const id = $derived(givenId ?? uid);
</script>

<Field {id} {label} {hideLabel} {hint} {error} {aside}>
  <textarea
    bind:this={element}
    bind:value
    {id}
    {rows}
    class:mono
    aria-invalid={error ? 'true' : undefined}
    aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
    {...rest}
  ></textarea>
</Field>

<style>
  textarea {
    width: 100%;
    padding: var(--space-2) var(--space-3);
    background: var(--bg-field);
    border: 1px solid var(--border-control);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    font-size: var(--text-13);
    line-height: var(--leading-relaxed);
    resize: vertical;
  }
  textarea:focus-visible {
    outline-offset: 0;
    border-color: var(--focus-ring);
  }
  .mono {
    font-family: var(--font-mono);
    font-size: var(--text-12);
    line-height: var(--leading-normal);
  }
</style>
