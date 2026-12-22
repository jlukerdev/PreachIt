<!--
  Combobox: type to filter a list, ↑/↓ + Enter to pick, Esc to close.
  Single (`value`) or multiple (`values`, shown as removable chips). With
  `allowCustom`, typed text that matches no option can be kept as the value.
-->
<script lang="ts" module>
  export interface ComboOption {
    value: string;
    label: string;
    count?: number;
  }
</script>

<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import X from '@lucide/svelte/icons/x';
  import Field from './Field.svelte';

  interface Props {
    label: string;
    hideLabel?: boolean;
    options: ComboOption[];
    value?: string | null;
    values?: string[];
    multiple?: boolean;
    placeholder?: string;
    allowCustom?: boolean;
    hint?: string;
    disabled?: boolean;
    onchange?: (value: string | null) => void;
    onchangeMany?: (values: string[]) => void;
  }

  let {
    label,
    hideLabel = false,
    options,
    value = $bindable(null),
    values = $bindable([]),
    multiple = false,
    placeholder,
    allowCustom = false,
    hint,
    disabled = false,
    onchange,
    onchangeMany,
  }: Props = $props();

  const id = $props.id();
  const listId = `${id}-list`;
  const MAX_SHOWN = 100;

  let input = $state<HTMLInputElement | null>(null);
  let open = $state(false);
  let query = $state('');
  let editing = $state(false);
  let active = $state(0);

  const labelOf = (v: string | null) => (v === null ? '' : (options.find((o) => o.value === v)?.label ?? v));

  const filtered = $derived.by(() => {
    const q = editing ? query.trim().toLowerCase() : '';
    const pool = multiple ? options.filter((o) => !values.includes(o.value)) : options;
    const matches = q ? pool.filter((o) => o.label.toLowerCase().includes(q)) : pool;
    return matches.slice(0, MAX_SHOWN);
  });

  const text = $derived(editing ? query : multiple ? '' : labelOf(value));
  const customOffer = $derived(
    allowCustom && editing && query.trim() !== '' && !options.some((o) => o.label.toLowerCase() === query.trim().toLowerCase()),
  );
  const itemCount = $derived(filtered.length + (customOffer ? 1 : 0));

  $effect(() => {
    if (active >= itemCount) active = Math.max(0, itemCount - 1);
  });

  function openList() {
    if (disabled) return;
    open = true;
  }

  function close() {
    open = false;
    editing = false;
    query = '';
    active = 0;
  }

  function pick(next: string | null) {
    if (multiple) {
      if (next !== null && !values.includes(next)) {
        values = [...values, next];
        onchangeMany?.(values);
      }
      query = '';
      active = 0;
      input?.focus();
    } else {
      value = next;
      onchange?.(next);
      close();
    }
  }

  function remove(v: string) {
    values = values.filter((x) => x !== v);
    onchangeMany?.(values);
    input?.focus();
  }

  function clear() {
    if (multiple) {
      values = [];
      onchangeMany?.(values);
    } else {
      value = null;
      onchange?.(null);
    }
    close();
    input?.focus();
  }

  function commitActive() {
    if (active < filtered.length) {
      pick(filtered[active].value);
    } else if (customOffer) {
      pick(query.trim());
    }
  }

  function keydown(event: KeyboardEvent) {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (!open) openList();
        else active = Math.min(itemCount - 1, active + 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        active = Math.max(0, active - 1);
        break;
      case 'Enter':
        if (open && itemCount > 0) {
          event.preventDefault();
          commitActive();
        }
        break;
      case 'Escape':
        if (open || editing) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        break;
      case 'Backspace':
        if (multiple && query === '' && values.length) remove(values[values.length - 1]);
        break;
      case 'Tab':
        close();
        break;
    }
  }

  function oninput(event: Event) {
    editing = true;
    query = (event.currentTarget as HTMLInputElement).value;
    // With custom values, Enter keeps what was typed (as leaving the field
    // does) unless an option is chosen with the arrows
    active = customOffer ? filtered.length : 0;
    openList();
  }

  function onblur() {
    // Typed text is kept only when custom values are allowed
    if (!multiple && allowCustom && editing) {
      const typed = query.trim();
      const match = options.find((o) => o.label.toLowerCase() === typed.toLowerCase());
      const next = typed === '' ? null : (match?.value ?? typed);
      if (next !== value) {
        value = next;
        onchange?.(next);
      }
    }
    close();
  }

  const optionId = (index: number) => `${id}-opt-${index}`;

  // The list goes in the top layer (a popover), so a dialog or scrolling pane
  // around the field can't cut it off; the CSS anchors it to the field
  function showOnTop(list: HTMLElement) {
    list.showPopover();
  }

  // aria-activedescendant doesn't scroll: keep the active option in view
  $effect(() => {
    if (!open) return;
    document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  });
  const hasValue = $derived(multiple ? values.length > 0 : value !== null && value !== '');
</script>

<Field {id} {label} {hideLabel} {hint}>
  <div class="combo" class:open class:disabled>
    {#if multiple}
      {#each values as v (v)}
        <span class="chip">
          {labelOf(v)}
          <button type="button" aria-label="Remove {labelOf(v)}" onclick={() => remove(v)}><X size={12} aria-hidden="true" /></button>
        </span>
      {/each}
    {/if}
    <input
      bind:this={input}
      {id}
      type="text"
      role="combobox"
      aria-expanded={open}
      aria-controls={listId}
      aria-autocomplete="list"
      aria-activedescendant={open && itemCount > 0 ? optionId(active) : undefined}
      aria-describedby={hint ? `${id}-hint` : undefined}
      autocomplete="off"
      spellcheck="false"
      value={text}
      placeholder={multiple && values.length ? '' : (placeholder ?? 'Any')}
      {disabled}
      onfocus={() => input?.select()}
      onclick={openList}
      {oninput}
      onkeydown={keydown}
      {onblur}
    />
    {#if hasValue && !disabled}
      <button type="button" class="icon" aria-label="Clear {label}" title="Clear" onclick={clear}>
        <X size={14} aria-hidden="true" />
      </button>
    {:else}
      <span class="icon" aria-hidden="true"><ChevronDown size={14} /></span>
    {/if}
    {#if open}
      <ul class="list" popover="manual" use:showOnTop id={listId} role="listbox" aria-label={label} aria-multiselectable={multiple || undefined}>
        {#each filtered as option, index (option.value)}
          <!-- Options are chosen from the keyboard through the input (aria-activedescendant) -->
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <li
            id={optionId(index)}
            role="option"
            aria-selected={multiple ? false : option.value === value}
            class:active={index === active}
            onmousedown={(event) => event.preventDefault()}
            onclick={() => pick(option.value)}
            onmousemove={() => (active = index)}
          >
            <span class="option-label">{option.label}</span>
            {#if option.count !== undefined}<span class="count tabular">{option.count}</span>{/if}
          </li>
        {/each}
        {#if customOffer}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <li
            id={optionId(filtered.length)}
            role="option"
            aria-selected="false"
            class:active={active === filtered.length}
            onmousedown={(event) => event.preventDefault()}
            onclick={() => pick(query.trim())}
          >
            Use “{query.trim()}”
          </li>
        {/if}
        {#if itemCount === 0}
          <li class="empty" role="presentation">No matches</li>
        {/if}
      </ul>
    {/if}
  </div>
</Field>

<style>
  .combo {
    anchor-name: --combo;
    anchor-scope: --combo;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
    min-height: 32px;
    padding: 2px var(--space-1) 2px var(--space-3);
    background: var(--bg-field);
    border: 1px solid var(--border-control);
    border-radius: var(--radius-md);
  }
  .combo:focus-within {
    border-color: var(--focus-ring);
  }
  .disabled {
    opacity: 0.6;
  }
  input {
    flex: 1;
    min-width: 60px;
    height: 26px;
    border: none;
    background: none;
    color: var(--text-primary);
    font-size: var(--text-13);
  }
  input::placeholder {
    color: var(--text-tertiary);
  }
  input:focus-visible {
    outline: none;
  }
  .icon {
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
  button.icon:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 22px;
    padding: 0 2px 0 var(--space-2);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    border: 1px solid var(--border-default);
    font-size: var(--text-12);
  }
  .chip button {
    display: inline-flex;
    border: none;
    background: none;
    color: var(--text-tertiary);
    padding: 2px;
    border-radius: var(--radius-sm);
  }
  .chip button:hover {
    color: var(--text-primary);
  }
  .list {
    /* Below the field and as wide as it, or above when it doesn't fit there */
    position: fixed;
    position-anchor: --combo;
    position-area: bottom;
    position-try-fallbacks: flip-block;
    position-visibility: anchors-visible;
    inset: auto;
    width: anchor-size(width);
    max-height: 280px;
    overflow-y: auto;
    list-style: none;
    margin: 4px 0;
    color: var(--text-primary);
    padding: var(--space-1);
    background: var(--bg-raised);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-2);
  }
  li {
    display: flex;
    justify-content: space-between;
    gap: var(--space-3);
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    font-size: var(--text-13);
    cursor: pointer;
  }
  li.active {
    background: var(--bg-hover);
  }
  li[aria-selected='true'] {
    color: var(--accent-fg);
  }
  .option-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .count {
    color: var(--text-tertiary);
    font-size: var(--text-12);
  }
  .empty {
    color: var(--text-tertiary);
    cursor: default;
  }
</style>
