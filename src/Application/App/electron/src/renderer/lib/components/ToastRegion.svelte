<!-- Renders the toast queue (stores/toasts.svelte.ts). Mounted once in App. -->
<script lang="ts">
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import Info from '@lucide/svelte/icons/info';
  import X from '@lucide/svelte/icons/x';
  import { dismissToast, holdToast, toastFocusTarget, toasts, type Toast } from '../stores/toasts.svelte';

  const ICONS = { success: CircleCheck, error: CircleAlert, warning: TriangleAlert, info: Info };

  // Closing removes the focused button: hand focus back first
  function close(t: Toast, event: Event) {
    const toastEl = (event.currentTarget as HTMLElement).closest('.toast');
    if (toastEl?.contains(document.activeElement)) toastFocusTarget(t.id)?.focus();
    dismissToast(t.id);
  }

  async function act(t: Toast, event: Event) {
    close(t, event);
    await t.action?.run();
  }
</script>

<!-- Two live regions: errors interrupt, everything else waits its turn -->
<div class="region" aria-live="polite" aria-relevant="additions" role="status">
  {#each toasts.filter((t) => t.kind !== 'error') as t (t.id)}
    {@render toast(t)}
  {/each}
</div>
<div class="region errors" aria-live="assertive" aria-relevant="additions" role="alert">
  {#each toasts.filter((t) => t.kind === 'error') as t (t.id)}
    {@render toast(t)}
  {/each}
</div>

{#snippet toast(t: Toast)}
  {@const Icon = ICONS[t.kind]}
  <div
    class="toast {t.kind}"
    role="group"
    aria-label={t.kind === 'error' ? 'Error' : 'Notification'}
    onmouseenter={() => holdToast(t.id, true, 'hover')}
    onmouseleave={() => holdToast(t.id, false, 'hover')}
    onfocusin={() => holdToast(t.id, true, 'focus')}
    onfocusout={() => holdToast(t.id, false, 'focus')}
  >
    <span class="icon"><Icon size={16} aria-hidden="true" /></span>
    <p class="message">{t.message}</p>
    {#if t.action}
      <button type="button" class="action" onclick={(event) => act(t, event)}>{t.action.label}</button>
    {/if}
    <button type="button" class="close" aria-label="Dismiss" title="Dismiss" onclick={(event) => close(t, event)}>
      <X size={14} aria-hidden="true" />
    </button>
  </div>
{/snippet}

<style>
  .region {
    position: fixed;
    z-index: 100;
    right: var(--space-5);
    bottom: var(--space-5);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    width: min(420px, calc(100vw - 2 * var(--space-5)));
    pointer-events: none;
  }
  .errors {
    bottom: auto;
    top: var(--space-5);
  }
  .toast {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-3) var(--space-3) var(--space-4);
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-2);
    pointer-events: auto;
    animation: enter var(--motion-base) var(--ease-standard);
  }
  @keyframes enter {
    from {
      opacity: 0;
      transform: translateY(6px);
    }
  }
  .icon {
    display: inline-flex;
    margin-top: 1px;
  }
  .success .icon {
    color: var(--success-fg);
  }
  .error {
    border-color: var(--danger-border);
  }
  .error .icon {
    color: var(--danger-fg);
  }
  .warning .icon {
    color: var(--warning-fg);
  }
  .info .icon {
    color: var(--info-fg);
  }
  .message {
    flex: 1;
    font-size: var(--text-13);
    line-height: var(--leading-normal);
    overflow-wrap: anywhere;
  }
  .action {
    border: none;
    background: none;
    padding: 0 var(--space-1);
    color: var(--accent-fg);
    font-size: var(--text-13);
    font-weight: var(--weight-semibold);
  }
  .action:hover {
    text-decoration: underline;
  }
  .close {
    display: inline-flex;
    border: none;
    background: none;
    padding: 2px;
    border-radius: var(--radius-sm);
    color: var(--text-tertiary);
  }
  .close:hover {
    color: var(--text-primary);
    background: var(--bg-hover);
  }
</style>
