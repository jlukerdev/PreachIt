<!--
  The indexer's log. Follows new lines while scrolled to the bottom; stays
  put when the user has scrolled up to read.
-->
<script lang="ts">
  import type { LogLine } from '../indexer-output';

  let { lines, label = 'Indexer log' }: { lines: LogLine[]; label?: string } = $props();

  let box = $state<HTMLDivElement | null>(null);
  let follow = true;

  function onscroll() {
    if (!box) return;
    follow = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
  }

  // On the last line's id, not the count: once the log is full a new line
  // replaces the oldest and the count stays the same
  $effect(() => {
    void lines.at(-1)?.id;
    if (box && follow) box.scrollTop = box.scrollHeight;
  });
</script>

<!-- Focusable so the log can be scrolled from the keyboard -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="console" bind:this={box} {onscroll} role="log" aria-label={label} aria-live="off" tabindex="0">
  {#each lines as line (line.id)}
    <div class="line {line.level}">{line.text}</div>
  {:else}
    <div class="line empty">No output yet.</div>
  {/each}
</div>

<style>
  .console {
    height: 320px;
    overflow: auto;
    padding: var(--space-3);
    background: var(--bg-sunken);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    font-family: var(--font-mono);
    font-size: var(--text-12);
    line-height: 1.55;
  }
  .line {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--text-secondary);
  }
  .debug {
    color: var(--text-tertiary);
  }
  .warning {
    color: var(--warning-fg);
  }
  .error {
    color: var(--danger-fg);
  }
  .success {
    color: var(--success-fg);
  }
  .empty {
    color: var(--text-tertiary);
  }
</style>
