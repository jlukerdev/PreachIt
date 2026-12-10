<!--
  Tabs (tablist; ←/→/Home/End move). The parent renders the active panel in
  `children`, which is labelled by the active tab. `onchange` is told whether
  the change came from the keyboard (moving through the tabs), so a parent
  keeping the tab in the address can replace rather than add history.
-->
<script lang="ts" generics="V extends string">
  import type { Snippet } from 'svelte';

  interface Props {
    label: string;
    tabs: Array<{ id: V; label: string; count?: number }>;
    value?: V;
    onchange?: (value: V, how: { keyboard: boolean }) => void;
    children: Snippet<[V]>;
  }

  let { label, tabs, value = $bindable(), onchange, children }: Props = $props();
  const id = $props.id();
  let buttons = $state<HTMLButtonElement[]>([]);
  const current = $derived(value ?? tabs[0]?.id);

  function select(index: number, keyboard = false) {
    const tab = tabs[(index + tabs.length) % tabs.length];
    if (!tab) return;
    value = tab.id;
    onchange?.(tab.id, { keyboard });
    buttons[(index + tabs.length) % tabs.length]?.focus();
  }

  function keydown(event: KeyboardEvent, index: number) {
    const to = event.key === 'ArrowRight' ? index + 1
      : event.key === 'ArrowLeft' ? index - 1
      : event.key === 'Home' ? 0
      : event.key === 'End' ? tabs.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    select(to, true);
  }
</script>

<div class="tabs">
  <div class="list" role="tablist" aria-label={label}>
    {#each tabs as tab, index (tab.id)}
      <button
        bind:this={buttons[index]}
        type="button"
        role="tab"
        id="{id}-tab-{tab.id}"
        aria-selected={tab.id === current}
        aria-controls="{id}-panel"
        tabindex={tab.id === current ? 0 : -1}
        onclick={() => select(index)}
        onkeydown={(event) => keydown(event, index)}
      >
        {tab.label}
        {#if tab.count !== undefined}<span class="count tabular">{tab.count}</span>{/if}
      </button>
    {/each}
  </div>
  <div role="tabpanel" id="{id}-panel" aria-labelledby="{id}-tab-{current}" class="panel">
    {#if current !== undefined}{@render children(current)}{/if}
  </div>
</div>

<style>
  .list {
    display: flex;
    gap: var(--space-4);
    border-bottom: 1px solid var(--border-default);
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    height: 34px;
    padding: 0 2px;
    margin-bottom: -1px;
    border: none;
    border-bottom: 2px solid transparent;
    background: none;
    color: var(--text-secondary);
    font-size: var(--text-13);
    font-weight: var(--weight-medium);
  }
  button:hover {
    color: var(--text-primary);
  }
  button[aria-selected='true'] {
    color: var(--text-primary);
    border-bottom-color: var(--accent);
  }
  .count {
    color: var(--text-tertiary);
    font-size: var(--text-12);
  }
  .panel {
    padding-top: var(--space-4);
  }
</style>
