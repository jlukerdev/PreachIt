<!--
  Modal dialog on the native <dialog> (top layer, the rest of the page
  inert, Esc closes). Focus moves into it on open and returns on close.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import X from '@lucide/svelte/icons/x';

  interface Props {
    open?: boolean;
    title: string;
    description?: string;
    /** 'alertdialog' for confirmations */
    role?: 'dialog' | 'alertdialog';
    width?: string;
    onclose?: () => void;
    children: Snippet;
    footer?: Snippet;
  }

  let {
    open = $bindable(false),
    title,
    description,
    role = 'dialog',
    width = '460px',
    onclose,
    children,
    footer,
  }: Props = $props();

  const id = $props.id();
  let dialog = $state<HTMLDialogElement | null>(null);
  let returnFocus: HTMLElement | null = null;

  $effect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      returnFocus = document.activeElement as HTMLElement | null;
      dialog.showModal();
      // Autofocus: an element marked [data-autofocus], else the first control
      const target =
        dialog.querySelector<HTMLElement>('[data-autofocus]') ??
        dialog.querySelector<HTMLElement>('.body input, .body textarea, .body select, .footer button');
      target?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  });

  // Unmounted while open (e.g. a confirm answered with its buttons): close
  // it first, since the page stays inert until then, and hand focus back
  // now, before whoever opened it carries on
  $effect(() => {
    const element = dialog;
    return () => {
      if (!element?.open) return;
      element.close();
      returnFocus?.focus?.();
      returnFocus = null;
    };
  });

  function handleClose() {
    open = false;
    onclose?.();
    returnFocus?.focus?.();
    returnFocus = null;
  }

  // Click on the backdrop (the dialog element itself, outside the panel).
  // Only when the press started there too: a text selection dragged out of
  // the panel also ends with a click on the dialog element.
  let pressedOnBackdrop = false;
  function backdrop(event: MouseEvent) {
    if (event.target === dialog && pressedOnBackdrop) open = false;
    pressedOnBackdrop = false;
  }
</script>

<dialog
  bind:this={dialog}
  {role}
  aria-labelledby="{id}-title"
  aria-describedby={description ? `${id}-desc` : undefined}
  onclose={handleClose}
  onmousedown={(event) => (pressedOnBackdrop = event.target === dialog)}
  onclick={backdrop}
  style:--dialog-w={width}
>
  {#if open}
    <div class="panel">
      <!-- a div, not <header>: inside <dialog> a header is announced as the page's banner -->
      <div class="head">
        <h2 id="{id}-title">{title}</h2>
        <button type="button" class="close" aria-label="Close" title="Close" onclick={() => (open = false)}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      {#if description}<p class="description" id="{id}-desc">{description}</p>{/if}
      <div class="body">{@render children()}</div>
      {#if footer}<footer class="footer">{@render footer()}</footer>{/if}
    </div>
  {/if}
</dialog>

<style>
  dialog {
    width: min(var(--dialog-w), calc(100vw - 48px));
    max-height: calc(100vh - 96px);
    padding: 0;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    background: var(--bg-raised);
    color: var(--text-primary);
    box-shadow: var(--shadow-2);
  }
  dialog::backdrop {
    background: var(--scrim);
  }
  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--space-5);
  }
  .head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-4);
  }
  h2 {
    font-size: var(--text-16);
  }
  .close {
    display: inline-flex;
    padding: 4px;
    margin: -4px -4px 0 0;
    border: none;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-tertiary);
  }
  .close:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .description {
    font-size: var(--text-13);
    color: var(--text-secondary);
    line-height: var(--leading-relaxed);
  }
  .footer {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-2);
    padding-top: var(--space-2);
  }
</style>
