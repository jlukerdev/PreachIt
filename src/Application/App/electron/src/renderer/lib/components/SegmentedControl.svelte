<!-- One choice of a few, as a row of buttons (radiogroup; ←/→ to move). -->
<script lang="ts" generics="V extends string">
  import type { IconComponent } from '../icons';

  interface Props {
    label: string;
    value?: V;
    options: Array<{ value: V; label: string; icon?: IconComponent }>;
    size?: 'sm' | 'md';
    onchange?: (value: V) => void;
  }

  let { label, value = $bindable(), options, size = 'md', onchange }: Props = $props();
  let buttons = $state<HTMLButtonElement[]>([]);

  function select(next: V) {
    if (next === value) return;
    value = next;
    onchange?.(next);
  }

  function keydown(event: KeyboardEvent, index: number) {
    const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    const next = (index + delta + options.length) % options.length;
    select(options[next].value);
    buttons[next]?.focus();
  }
</script>

<div class="segmented {size}" role="radiogroup" aria-label={label}>
  {#each options as option, index (option.value)}
    <button
      bind:this={buttons[index]}
      type="button"
      role="radio"
      aria-checked={option.value === value}
      tabindex={option.value === value || (value === undefined && index === 0) ? 0 : -1}
      onclick={() => select(option.value)}
      onkeydown={(event) => keydown(event, index)}
    >
      {#if option.icon}<option.icon size={14} aria-hidden="true" />{/if}
      {option.label}
    </button>
  {/each}
</div>

<style>
  .segmented {
    display: inline-flex;
    padding: 2px;
    gap: 2px;
    background: var(--bg-sunken);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    height: 26px;
    padding: 0 var(--space-3);
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--text-13);
    font-weight: var(--weight-medium);
  }
  .sm button {
    height: 22px;
    padding: 0 var(--space-2);
    font-size: var(--text-12);
  }
  button:hover {
    color: var(--text-primary);
  }
  button[aria-checked='true'] {
    background: var(--bg-raised);
    color: var(--text-primary);
    box-shadow: inset 0 0 0 1px var(--border-strong);
  }
</style>
