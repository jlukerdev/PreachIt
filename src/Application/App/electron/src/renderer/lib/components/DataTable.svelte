<!--
  Sortable table with a selected row. Keyboard: focus the table, then
  ↑/↓ (Home/End, PageUp/PageDown) move the selection, Enter activates.
  The parent sorts (onsort) and renders each cell (the `cell` snippet).
-->
<script lang="ts" module>
  export interface Column {
    key: string;
    label: string;
    sortable?: boolean;
    /** direction on the first click */
    firstDir?: 'asc' | 'desc';
    /** CSS width (e.g. '110px', '30%') */
    width?: string;
    align?: 'start' | 'end';
    /** hidden visually below this container width (px) */
    hideBelow?: number;
  }
</script>

<script lang="ts" generics="T">
  import type { Snippet } from 'svelte';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';

  type Key = string | number;

  interface Props {
    label: string;
    columns: Column[];
    rows: T[];
    rowKey: (row: T) => Key;
    sortKey?: string | null;
    sortDir?: 'asc' | 'desc';
    selected?: Key | null;
    cell: Snippet<[T, Column]>;
    empty?: Snippet;
    rowClass?: (row: T) => string;
    onsort?: (key: string, dir: 'asc' | 'desc') => void;
    onselect?: (row: T, via: 'click' | 'keyboard') => void;
    onactivate?: (row: T) => void;
    table?: HTMLTableElement | null;
  }

  let {
    label,
    columns,
    rows,
    rowKey,
    sortKey = null,
    sortDir = 'asc',
    selected = null,
    cell,
    empty,
    rowClass,
    onsort,
    onselect,
    onactivate,
    table = $bindable(null),
  }: Props = $props();

  const id = $props.id();
  let width = $state(0);

  const visibleColumns = $derived(columns.filter((c) => !c.hideBelow || width === 0 || width >= c.hideBelow));
  const selectedIndex = $derived(selected === null ? -1 : rows.findIndex((r) => rowKey(r) === selected));
  const rowId = (row: T) => `${id}-row-${rowKey(row)}`;

  function sort(column: Column) {
    if (!column.sortable) return;
    const dir = sortKey === column.key ? (sortDir === 'asc' ? 'desc' : 'asc') : (column.firstDir ?? 'asc');
    onsort?.(column.key, dir);
  }

  function select(index: number, via: 'click' | 'keyboard') {
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
    if (!row) return;
    onselect?.(row, via);
    if (via === 'keyboard') {
      requestAnimationFrame(() => document.getElementById(rowId(row))?.scrollIntoView({ block: 'nearest' }));
    }
  }

  function keydown(event: KeyboardEvent) {
    if (event.target !== table || rows.length === 0) return;
    const from = selectedIndex;
    let to: number | null = null;
    switch (event.key) {
      case 'ArrowDown':
        to = from < 0 ? 0 : from + 1;
        break;
      case 'ArrowUp':
        to = from < 0 ? 0 : from - 1;
        break;
      case 'Home':
        to = 0;
        break;
      case 'End':
        to = rows.length - 1;
        break;
      case 'PageDown':
        to = from + 10;
        break;
      case 'PageUp':
        to = from - 10;
        break;
      case 'Enter':
        if (from >= 0) {
          event.preventDefault();
          onactivate?.(rows[from]);
        }
        return;
      default:
        return;
    }
    event.preventDefault();
    select(to, 'keyboard');
  }

  const ariaSort = (column: Column) =>
    !column.sortable ? undefined : sortKey === column.key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none';
</script>

<div class="scroll" bind:clientWidth={width}>
  <table
    bind:this={table}
    role="grid"
    aria-label={label}
    aria-rowcount={rows.length + 1}
    aria-activedescendant={selectedIndex >= 0 ? rowId(rows[selectedIndex]) : undefined}
    tabindex="0"
    onkeydown={keydown}
  >
    <colgroup>
      {#each visibleColumns as column (column.key)}
        <col style:width={column.width} />
      {/each}
    </colgroup>
    <thead>
      <tr>
        {#each visibleColumns as column (column.key)}
          <th scope="col" aria-sort={ariaSort(column)} class:end={column.align === 'end'}>
            {#if column.sortable}
              <!-- Tabbable, so sorting works from the keyboard -->
              <button type="button" onclick={() => sort(column)}>
                {column.label}
                {#if sortKey === column.key}
                  {#if sortDir === 'asc'}<ArrowUp size={12} aria-hidden="true" />{:else}<ArrowDown size={12} aria-hidden="true" />{/if}
                {/if}
              </button>
            {:else}
              <span class="plain">{column.label}</span>
            {/if}
          </th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each rows as row, index (rowKey(row))}
        <tr
          id={rowId(row)}
          aria-rowindex={index + 2}
          aria-selected={rowKey(row) === selected}
          class={rowClass?.(row)}
          onclick={() => select(index, 'click')}
          ondblclick={() => onactivate?.(row)}
        >
          {#each visibleColumns as column (column.key)}
            <td class:end={column.align === 'end'}>{@render cell(row, column)}</td>
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
  {#if rows.length === 0 && empty}
    <div class="empty">{@render empty()}</div>
  {/if}
</div>

<style>
  .scroll {
    height: 100%;
    overflow: auto;
    min-width: 0;
  }
  table {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    table-layout: fixed;
    font-size: var(--text-13);
  }
  table:focus-visible {
    outline-offset: -2px;
  }
  thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    height: 34px;
    padding: 0 var(--space-3);
    background: var(--bg-app);
    border-bottom: 1px solid var(--border-default);
    text-align: left;
    font-weight: var(--weight-medium);
    color: var(--text-secondary);
    white-space: nowrap;
  }
  th button,
  th .plain {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: 0;
    border: none;
    background: none;
    color: inherit;
    font: inherit;
    font-size: var(--text-12);
  }
  th button:hover {
    color: var(--text-primary);
  }
  th[aria-sort='ascending'],
  th[aria-sort='descending'] {
    color: var(--text-primary);
  }
  td {
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--border-subtle);
    vertical-align: top;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .end {
    text-align: right;
  }
  tbody tr {
    cursor: default;
  }
  tbody tr:hover {
    background: var(--bg-hover);
  }
  tbody tr[aria-selected='true'] {
    background: var(--bg-selected);
  }
  tbody tr[aria-selected='true'] td:first-child {
    box-shadow: inset 2px 0 0 var(--accent);
  }
  .empty {
    padding: var(--space-8) var(--space-4);
  }
</style>
