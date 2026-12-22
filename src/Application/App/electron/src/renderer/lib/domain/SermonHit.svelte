<!--
  One sermon in a result list (search results, passage hits). The title
  button selects it (it carries data-hit for resultKeys: ↑/↓ and ⌘↵); a
  click anywhere else on the row that isn't a link selects it too. Below the
  title: date, location and series, then whatever the list adds (matched
  references, a snippet), which may hold links.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Badge from '../components/Badge.svelte';
  import { formatPreached } from '../format';
  import type { SermonRow } from '../types';

  interface Props {
    sermon: SermonRow;
    selected?: boolean;
    onselect: (id: number) => void;
    /** before the title (a role badge) */
    leading?: Snippet;
    children?: Snippet;
  }

  let { sermon, selected = false, onselect, leading, children }: Props = $props();

  function rowClick(event: MouseEvent) {
    if ((event.target as Element).closest('a, button, input, textarea, select')) return;
    if (window.getSelection()?.toString()) return;
    onselect(sermon.id);
  }
</script>

<!-- The button is the keyboard path; the row click is a larger mouse target -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<li class="hit" class:selected onclick={rowClick}>
  <button type="button" class="head" data-hit={sermon.id} aria-current={selected ? 'true' : undefined} onclick={() => onselect(sermon.id)}>
    <span class="title-row">
      {#if leading}{@render leading()}{/if}
      <span class="title">{sermon.title || sermon.filename}</span>
      {#if sermon.planned}<Badge kind="info" title="Its date is still to come">Planned</Badge>{/if}
      {#if sermon.archived}<Badge kind="warning">Archived</Badge>{/if}
      <span class="date tabular">{formatPreached(sermon.preachedDate, sermon.year, 'Undated')}</span>
    </span>
    {#if sermon.preachedLocation || sermon.seriesName}
      <span class="meta">
        {#if sermon.preachedLocation}<span>{sermon.preachedLocation}</span>{/if}
        {#if sermon.preachedLocation && sermon.seriesName}<span aria-hidden="true"> · </span>{/if}
        {#if sermon.seriesName}<span>{sermon.seriesName}{#if sermon.seriesOrder !== null}{` · part ${sermon.seriesOrder}`}{/if}</span>{/if}
      </span>
    {/if}
  </button>
  {#if children}<div class="body">{@render children()}</div>{/if}
</li>

<style>
  .hit {
    list-style: none;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    border: 1px solid transparent;
    cursor: default;
  }
  .hit:hover {
    background: var(--bg-hover);
  }
  .hit.selected {
    background: var(--bg-selected);
    border-color: var(--border-default);
  }
  .head {
    display: flex;
    flex-direction: column;
    gap: 2px;
    width: 100%;
    padding: 0;
    border: none;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    border-radius: var(--radius-sm);
  }
  .title-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }
  .title {
    flex: 1;
    min-width: 0;
    font-size: var(--text-14);
    font-weight: var(--weight-medium);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .date {
    flex-shrink: 0;
    font-size: var(--text-12);
    color: var(--text-secondary);
  }
  .meta {
    font-size: var(--text-12);
    color: var(--text-tertiary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .body {
    margin-top: var(--space-1);
    font-size: var(--text-13);
    color: var(--text-secondary);
    line-height: var(--leading-normal);
  }
</style>
