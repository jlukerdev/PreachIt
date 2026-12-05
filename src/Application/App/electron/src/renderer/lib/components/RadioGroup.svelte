<script lang="ts" generics="V extends string">
  interface Props {
    legend: string;
    hideLegend?: boolean;
    value?: V;
    options: Array<{ value: V; label: string; description?: string; disabled?: boolean }>;
    disabled?: boolean;
    onchange?: (value: V) => void;
  }

  let { legend, hideLegend = false, value = $bindable(), options, disabled = false, onchange }: Props = $props();
  const name = $props.id();
</script>

<fieldset {disabled}>
  <legend class:visually-hidden={hideLegend}>{legend}</legend>
  {#each options as option (option.value)}
    <label class="option" class:selected={option.value === value}>
      <input
        type="radio"
        {name}
        value={option.value}
        checked={option.value === value}
        disabled={option.disabled}
        onchange={() => {
          value = option.value;
          onchange?.(option.value);
        }}
      />
      <span class="text">
        <span class="label">{option.label}</span>
        {#if option.description}<span class="description">{option.description}</span>{/if}
      </span>
    </label>
  {/each}
</fieldset>

<style>
  fieldset {
    border: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
  }
  legend {
    padding: 0;
    margin-bottom: var(--space-2);
    font-size: var(--text-12);
    font-weight: var(--weight-medium);
    color: var(--text-secondary);
  }
  .option {
    display: flex;
    gap: var(--space-3);
    align-items: flex-start;
    padding: var(--space-2) var(--space-3);
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    cursor: pointer;
  }
  .option:hover {
    background: var(--bg-hover);
  }
  .option.selected {
    border-color: var(--border-default);
    background: var(--bg-raised);
  }
  input {
    margin: 3px 0 0;
    accent-color: var(--accent);
    flex-shrink: 0;
  }
  .text {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
  }
  .label {
    font-size: var(--text-13);
    font-weight: var(--weight-medium);
  }
  .description {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  fieldset:disabled .option {
    cursor: not-allowed;
    opacity: 0.6;
  }
</style>
