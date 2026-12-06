<script lang="ts">
  interface Props {
    checked?: boolean;
    indeterminate?: boolean;
    label: string;
    description?: string;
    disabled?: boolean;
    onchange?: (checked: boolean) => void;
  }

  let {
    checked = $bindable(false),
    indeterminate = false,
    label,
    description,
    disabled = false,
    onchange,
  }: Props = $props();
  const id = $props.id();
</script>

<div class="checkbox" class:disabled>
  <input
    {id}
    type="checkbox"
    bind:checked
    {indeterminate}
    {disabled}
    aria-describedby={description ? `${id}-desc` : undefined}
    onchange={() => onchange?.(checked)}
  />
  <div class="text">
    <label for={id}>{label}</label>
    {#if description}<p id="{id}-desc">{description}</p>{/if}
  </div>
</div>

<style>
  .checkbox {
    display: flex;
    gap: var(--space-2);
    align-items: flex-start;
  }
  input {
    margin: 2px 0 0;
    width: 15px;
    height: 15px;
    accent-color: var(--accent);
    flex-shrink: 0;
  }
  label {
    font-size: var(--text-13);
    color: var(--text-primary);
    cursor: pointer;
  }
  p {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .disabled label {
    color: var(--text-disabled);
    cursor: not-allowed;
  }
</style>
