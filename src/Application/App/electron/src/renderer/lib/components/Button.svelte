<!--
  Button. Variants: primary (the one main action), secondary, ghost, danger.
  An icon-only button must have a `label` (its aria-label and tooltip).
  With `href` it renders a link styled as a button.
-->
<script lang="ts">
  import type { IconComponent } from '../icons';
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';

  interface Props extends Omit<HTMLButtonAttributes, 'children'> {
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
    size?: 'sm' | 'md';
    icon?: IconComponent;
    /** icon only: `label` is required and becomes the aria-label */
    iconOnly?: boolean;
    label?: string;
    href?: string;
    pressed?: boolean;
    element?: HTMLButtonElement | HTMLAnchorElement | null;
    children?: Snippet;
  }

  let {
    variant = 'secondary',
    size = 'md',
    icon: Icon,
    iconOnly = false,
    label,
    href,
    pressed,
    type = 'button',
    element = $bindable(null),
    children,
    title,
    ...rest
  }: Props = $props();

  const iconSize = $derived(size === 'sm' ? 14 : 16);
  const tooltip = $derived(title ?? (iconOnly ? label : undefined));
</script>

{#if href}
  <a
    bind:this={element}
    {href}
    class="button {variant} {size}"
    class:icon-only={iconOnly}
    aria-label={iconOnly ? label : undefined}
    title={tooltip}
  >
    {#if Icon}<Icon size={iconSize} aria-hidden="true" />{/if}
    {#if !iconOnly}{#if children}{@render children()}{:else}{label}{/if}{/if}
  </a>
{:else}
  <button
    bind:this={element}
    {type}
    class="button {variant} {size}"
    class:icon-only={iconOnly}
    aria-label={iconOnly ? label : undefined}
    aria-pressed={pressed}
    title={tooltip}
    {...rest}
  >
    {#if Icon}<Icon size={iconSize} aria-hidden="true" />{/if}
    {#if !iconOnly}{#if children}{@render children()}{:else}{label}{/if}{/if}
  </button>
{/if}

<style>
  .button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    height: 32px;
    padding: 0 var(--space-3);
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    font-size: var(--text-13);
    font-weight: var(--weight-medium);
    line-height: 1;
    white-space: nowrap;
    text-decoration: none;
    transition:
      background-color var(--motion-fast) var(--ease-standard),
      border-color var(--motion-fast) var(--ease-standard),
      color var(--motion-fast) var(--ease-standard);
  }
  .sm {
    height: 26px;
    padding: 0 var(--space-2);
    font-size: var(--text-12);
    gap: var(--space-1);
  }
  .icon-only {
    width: 32px;
    padding: 0;
  }
  .icon-only.sm {
    width: 26px;
  }

  .primary {
    background: var(--accent);
    color: var(--text-on-accent);
  }
  .primary:hover:not(:disabled) {
    background: var(--accent-hover);
  }

  .secondary {
    background: var(--bg-raised);
    border-color: var(--border-strong);
    color: var(--text-primary);
  }
  .secondary:hover:not(:disabled) {
    background: var(--bg-hover);
  }

  .ghost {
    background: transparent;
    color: var(--text-secondary);
  }
  .ghost:hover:not(:disabled),
  .ghost[aria-pressed='true'] {
    background: var(--bg-hover);
    color: var(--text-primary);
  }

  .danger {
    background: var(--danger-bg);
    border-color: var(--danger-border);
    color: var(--danger-fg);
  }
  .danger:hover:not(:disabled) {
    border-color: var(--danger);
  }

  .button:disabled {
    opacity: 0.5;
  }
</style>
