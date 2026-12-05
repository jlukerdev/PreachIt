<script lang="ts" generics="V extends string | number">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Field from './Field.svelte';

  interface Props {
    label: string;
    hideLabel?: boolean;
    value?: V;
    options: Array<{ value: V; label: string; disabled?: boolean }>;
    hint?: string;
    disabled?: boolean;
    id?: string;
    onchange?: (value: V) => void;
  }

  let {
    label,
    hideLabel = false,
    value = $bindable(),
    options,
    hint,
    disabled = false,
    id: givenId,
    onchange,
  }: Props = $props();

  const uid = $props.id();
  const id = $derived(givenId ?? uid);

  function change(event: Event) {
    const index = (event.currentTarget as HTMLSelectElement).selectedIndex;
    const option = options[index];
    if (option) {
      value = option.value;
      onchange?.(option.value);
    }
  }
</script>

<Field {id} {label} {hideLabel} {hint}>
  <div class="wrap">
    <select {id} {disabled} onchange={change} aria-describedby={hint ? `${id}-hint` : undefined}>
      {#each options as option (option.value)}
        <option value={String(option.value)} selected={option.value === value} disabled={option.disabled}>
          {option.label}
        </option>
      {/each}
    </select>
    <span class="chevron" aria-hidden="true"><ChevronDown size={14} /></span>
  </div>
</Field>

<style>
  .wrap {
    position: relative;
    display: flex;
  }
  .chevron {
    position: absolute;
    right: var(--space-2);
    top: 50%;
    transform: translateY(-50%);
    display: inline-flex;
    color: var(--text-tertiary);
    pointer-events: none;
  }
  select {
    appearance: none;
    flex: 1;
    height: 32px;
    padding: 0 var(--space-6) 0 var(--space-3);
    background: var(--bg-field);
    border: 1px solid var(--border-control);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    font-size: var(--text-13);
    min-width: 0;
  }
  select:focus-visible {
    outline-offset: 0;
    border-color: var(--focus-ring);
  }
</style>
