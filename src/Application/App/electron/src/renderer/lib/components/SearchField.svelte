<!-- A search/filter box with a clear button and an optional shortcut hint. -->
<script lang="ts">
  import SearchIcon from '@lucide/svelte/icons/search';
  import X from '@lucide/svelte/icons/x';
  import Kbd from './Kbd.svelte';

  interface Props {
    value?: string;
    label: string;
    placeholder?: string;
    shortcut?: string;
    input?: HTMLInputElement | null;
    oninput?: (value: string) => void;
    onkeydown?: (event: KeyboardEvent) => void;
  }

  let {
    value = $bindable(''),
    label,
    placeholder,
    shortcut,
    input = $bindable(null),
    oninput,
    onkeydown,
  }: Props = $props();

  function clear() {
    value = '';
    oninput?.('');
    input?.focus();
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && value) {
      event.preventDefault();
      event.stopPropagation();
      clear();
      return;
    }
    onkeydown?.(event);
  }
</script>

<div class="search">
  <SearchIcon size={15} aria-hidden="true" />
  <input
    bind:this={input}
    bind:value
    type="search"
    aria-label={label}
    placeholder={placeholder ?? label}
    oninput={() => oninput?.(value)}
    onkeydown={keydown}
    spellcheck="false"
    autocomplete="off"
  />
  {#if value}
    <button type="button" class="clear" aria-label="Clear" title="Clear" onclick={clear}>
      <X size={14} aria-hidden="true" />
    </button>
  {:else if shortcut}
    <Kbd keys={shortcut} />
  {/if}
</div>

<style>
  .search {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    height: 32px;
    padding: 0 var(--space-2) 0 var(--space-3);
    background: var(--bg-field);
    border: 1px solid var(--border-control);
    border-radius: var(--radius-md);
    color: var(--text-tertiary);
    min-width: 0;
  }
  .search:focus-within {
    border-color: var(--focus-ring);
  }
  input {
    flex: 1;
    min-width: 0;
    height: 100%;
    background: none;
    border: none;
    color: var(--text-primary);
    font-size: var(--text-13);
  }
  input::placeholder {
    color: var(--text-tertiary);
  }
  input:focus-visible {
    outline: none;
  }
  input::-webkit-search-cancel-button {
    display: none;
  }
  .clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border: none;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-tertiary);
  }
  .clear:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
</style>
