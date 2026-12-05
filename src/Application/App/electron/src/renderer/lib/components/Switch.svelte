<script lang="ts">
  interface Props {
    checked?: boolean;
    label: string;
    description?: string;
    disabled?: boolean;
    onchange?: (checked: boolean) => void;
  }

  let { checked = $bindable(false), label, description, disabled = false, onchange }: Props = $props();
  const id = $props.id();

  function toggle() {
    checked = !checked;
    onchange?.(checked);
  }
</script>

<div class="switch-row">
  <div class="text">
    <span class="label" id="{id}-label">{label}</span>
    {#if description}<span class="description" id="{id}-desc">{description}</span>{/if}
  </div>
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-labelledby="{id}-label"
    aria-describedby={description ? `${id}-desc` : undefined}
    {disabled}
    class="switch"
    onclick={toggle}
  >
    <span class="thumb"></span>
  </button>
</div>

<style>
  .switch-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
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
  .switch {
    position: relative;
    flex-shrink: 0;
    width: 34px;
    height: 20px;
    padding: 0;
    border: 1px solid var(--border-control);
    border-radius: var(--radius-full);
    background: var(--bg-sunken);
    transition: background-color var(--motion-fast) var(--ease-standard);
  }
  .thumb {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 14px;
    height: 14px;
    border-radius: var(--radius-full);
    background: var(--text-secondary);
    transition: transform var(--motion-fast) var(--ease-standard);
  }
  .switch[aria-checked='true'] {
    background: var(--accent);
    border-color: var(--accent);
  }
  .switch[aria-checked='true'] .thumb {
    transform: translateX(14px);
    background: var(--text-on-accent);
  }
  .switch:disabled {
    opacity: 0.5;
  }
</style>
