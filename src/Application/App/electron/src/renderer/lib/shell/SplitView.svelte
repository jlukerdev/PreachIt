<!--
  A list with a detail pane on the right. The pane is resizable (drag the
  divider, or focus it and use ←/→) and remembers its width. Below 1100px it
  becomes a drawer over the list.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    /** whether the detail pane is shown */
    open: boolean;
    /** localStorage key for the pane width */
    storageKey?: string;
    label?: string;
    main: Snippet;
    detail: Snippet;
  }

  let { open, storageKey = 'preachit.detailWidth', label = 'Details', main, detail }: Props = $props();

  const MIN = 340;
  const MAX = 760;
  const DEFAULT = 440;
  // svelte-ignore state_referenced_locally
  const stored = Number(localStorage.getItem(storageKey));
  let width = $state(stored >= MIN && stored <= MAX ? stored : DEFAULT);
  let containerWidth = $state(0);
  const drawer = $derived(containerWidth > 0 && containerWidth < 1100);
  let dragging = $state(false);

  function setWidth(next: number) {
    width = Math.round(Math.max(MIN, Math.min(MAX, next)));
    localStorage.setItem(storageKey, String(width));
  }

  function pointerdown(event: PointerEvent) {
    event.preventDefault();
    const handle = event.currentTarget as HTMLElement;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = width;
    dragging = true;
    const move = (e: PointerEvent) => setWidth(startWidth + (startX - e.clientX));
    const up = () => {
      dragging = false;
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === 'ArrowLeft') setWidth(width + 24);
    else if (event.key === 'ArrowRight') setWidth(width - 24);
    else return;
    event.preventDefault();
  }
</script>

<div class="split" class:drawer class:dragging bind:clientWidth={containerWidth}>
  <div class="main">{@render main()}</div>
  {#if open}
    {#if !drawer}
      <!-- A focusable separator is a widget (←/→ resize it) -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
      <div
        class="divider"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize {label.toLowerCase()} pane"
        aria-valuenow={width}
        aria-valuemin={MIN}
        aria-valuemax={MAX}
        tabindex="0"
        onpointerdown={pointerdown}
        onkeydown={keydown}
      ></div>
    {/if}
    <aside class="detail" aria-label={label} style:width={drawer ? undefined : `${width}px`}>
      {@render detail()}
    </aside>
  {/if}
</div>

<style>
  .split {
    position: relative;
    display: flex;
    height: 100%;
    min-height: 0;
  }
  .dragging {
    cursor: col-resize;
    user-select: none;
  }
  .main {
    flex: 1;
    min-width: 0;
    min-height: 0;
  }
  .divider {
    flex-shrink: 0;
    width: 5px;
    margin: 0 -2px;
    z-index: 2;
    cursor: col-resize;
    background: linear-gradient(to right, transparent 2px, var(--border-default) 2px, var(--border-default) 3px, transparent 3px);
  }
  .divider:hover,
  .divider:focus-visible,
  .dragging .divider {
    background: linear-gradient(to right, transparent 1px, var(--accent) 1px, var(--accent) 4px, transparent 4px);
  }
  .detail {
    flex-shrink: 0;
    min-height: 0;
    overflow: hidden;
    background: var(--bg-surface);
  }
  .drawer .detail {
    position: absolute;
    z-index: 10;
    top: 0;
    right: 0;
    bottom: 0;
    width: min(var(--detail-pane-w), 92%);
    border-left: 1px solid var(--border-strong);
    box-shadow: var(--shadow-2);
  }
</style>
