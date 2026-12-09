<!--
  What a library layout makes of the sermon folder (layout:preview): a
  sample of documents with what each field reads, a summary line, and the
  documents a field missed. Re-runs (debounced) as the layout changes. A
  missed field is marked with an icon and words, not by colour alone.
-->
<script lang="ts">
  import CircleHelp from '@lucide/svelte/icons/circle-help';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import Disclosure from '../components/Disclosure.svelte';
  import LoadError from '../components/LoadError.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import { db } from '../api';
  import { formatDate } from '../format';
  import { FIELD_LABELS, fallbackFor, previewSummary } from '../layout';
  import type { LayoutField, LayoutPreview, LayoutPreviewRow, LibraryLayout } from '../types';

  interface Props {
    /** the sermon folder */
    folder: string | undefined;
    layout: LibraryLayout;
    sample?: number;
    /** each new preview (null while there is none) */
    onpreview?: (preview: LayoutPreview | null) => void;
    /** show this instead of asking (the kitchen sink) */
    data?: LayoutPreview | null;
  }

  let { folder, layout, sample = 12, onpreview, data = null }: Props = $props();

  const DEBOUNCE_MS = 200;
  const COLUMNS: LayoutField[] = ['location', 'year', 'date', 'series', 'order', 'title'];

  let loaded = $state<LayoutPreview | null>(null);
  const preview = $derived(data ?? loaded);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let request = 0;

  async function load(dir: string, value: LibraryLayout, size: number) {
    const mine = ++request;
    loading = true;
    try {
      const result = await db.previewLayout(dir, value, { sample: size });
      if (mine !== request) return;
      loaded = result;
      error = null;
      onpreview?.(result);
    } catch (e) {
      if (mine !== request) return;
      error = (e as Error).message;
    } finally {
      if (mine === request) loading = false;
    }
  }

  // Keyed on the layout's contents: a new object with the same rules doesn't re-run
  const key = $derived(JSON.stringify([folder, layout, sample]));
  let loadedKey: string | null = null;
  $effect(() => {
    const current = key;
    if (data || !folder || current === loadedKey) return;
    const dir = folder;
    const value = JSON.parse(current)[1] as LibraryLayout;
    const size = sample;
    const timer = setTimeout(() => {
      loadedKey = current;
      void load(dir, value, size);
    }, loadedKey === null ? 0 : DEBOUNCE_MS);
    return () => clearTimeout(timer);
  });

  const summary = $derived(preview ? previewSummary(preview) : []);
  const unmatched = $derived(
    preview ? COLUMNS.filter((f) => preview!.fields[f].asked && preview!.fields[f].unmatched > 0) : [],
  );
  const missedCount = $derived(
    preview ? unmatched.reduce((n, f) => n + preview!.fields[f].unmatched, 0) + preview.notIndexed : 0,
  );

  function cellText(row: LayoutPreviewRow, field: LayoutField): string | null {
    const value = row[field];
    if (value === null || value === undefined || value === '') return null;
    if (field === 'date') return formatDate(String(value));
    return String(value);
  }

  const asked = (field: LayoutField) => !!preview?.fields[field].asked;
  // A field the layout looks for and didn't find. Not order: a series without
  // numbers goes in date order, which is no miss
  const missed = (row: LayoutPreviewRow, field: LayoutField) =>
    field !== 'order' && asked(field) && cellText(row, field) === null;
</script>

<section class="preview" aria-label="Preview" aria-busy={loading}>
  {#if error && !preview}
    <LoadError title="Couldn’t preview the layout" message={error} compact retry={() => folder && load(folder, layout, sample)} />
  {:else if !preview}
    <Skeleton lines={4} />
  {:else}
    {#if error}
      <LoadError title="Couldn’t update the preview" message={error} stale retry={() => folder && load(folder, layout, sample)} />
    {/if}
    <div class="summary" role="status">
      {#each summary as line, i (i)}<p>{line}</p>{/each}
    </div>
    {#if preview.rows.length}
      <div class="scroll">
        <table>
          <caption class="visually-hidden">A sample of {preview.rows.length} documents and what the layout reads from each</caption>
          <thead>
            <tr>
              <th scope="col">Document</th>
              {#each COLUMNS as field (field)}<th scope="col" class:muted={!asked(field)}>{FIELD_LABELS[field]}</th>{/each}
            </tr>
          </thead>
          <tbody>
            {#each preview.rows as row (row.relative)}
              <tr>
                <th scope="row" class="file" title={row.relative}>
                  {row.relative.split('/').pop()}
                  {#if row.warnings.includes('yearMismatch')}
                    <span class="warn" title="The year in its name isn’t its year folder’s: the name’s date is used">
                      <TriangleAlert size={12} aria-hidden="true" /><span class="visually-hidden">Year differs from its folder</span>
                    </span>
                  {/if}
                </th>
                {#each COLUMNS as field (field)}
                  {@const text = cellText(row, field)}
                  <td class:muted={!asked(field)}>
                    {#if text !== null}
                      {text}
                    {:else if missed(row, field)}
                      <span class="miss"><CircleHelp size={12} aria-hidden="true" />none</span>
                    {:else}
                      <span class="none" aria-hidden="true">–</span><span class="visually-hidden">nothing</span>
                    {/if}
                  </td>
                {/each}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
    {#if missedCount}
      <Disclosure label="Show unmatched" meta={String(missedCount)}>
        <div class="lists">
          {#each unmatched as field (field)}
            {@const count = preview.fields[field]}
            <div>
              <h4>{FIELD_LABELS[field]}: {count.unmatched} <span class="why">({fallbackFor(field)})</span></h4>
              <ul>
                {#each count.unmatchedFiles as file (file)}<li>{file}</li>{/each}
                {#if count.unmatched > count.unmatchedFiles.length}<li class="more">and {count.unmatched - count.unmatchedFiles.length} more</li>{/if}
              </ul>
            </div>
          {/each}
          {#if preview.notIndexed}
            <div>
              <h4>Not indexed: {preview.notIndexed} <span class="why">(outside the series folders, or in hidden folders)</span></h4>
              <ul>
                {#each preview.notIndexedFiles as file (file)}<li>{file}</li>{/each}
                {#if preview.notIndexed > preview.notIndexedFiles.length}<li class="more">and {preview.notIndexed - preview.notIndexedFiles.length} more</li>{/if}
              </ul>
            </div>
          {/if}
        </div>
      </Disclosure>
    {/if}
  {/if}
</section>

<style>
  .preview {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .summary {
    font-size: var(--text-13);
    color: var(--text-secondary);
    line-height: 1.5;
  }
  .scroll {
    overflow-x: auto;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--text-12);
  }
  th,
  td {
    text-align: start;
    padding: var(--space-1) var(--space-2);
    border-bottom: 1px solid var(--border-subtle);
    white-space: nowrap;
    max-width: 220px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  thead th {
    background: var(--bg-sunken);
    color: var(--text-secondary);
    font-weight: var(--weight-semibold);
  }
  tbody tr:last-child th,
  tbody tr:last-child td {
    border-bottom: none;
  }
  .file {
    font-weight: var(--weight-regular);
    color: var(--text-primary);
  }
  .muted {
    color: var(--text-tertiary);
  }
  .miss {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    color: var(--text-secondary);
    font-style: italic;
  }
  .warn {
    display: inline-flex;
    margin-inline-start: var(--space-1);
    color: var(--warning-fg);
    vertical-align: middle;
  }
  .none {
    color: var(--text-tertiary);
  }
  .lists {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding-top: var(--space-2);
  }
  h4 {
    font-size: var(--text-13);
    font-weight: var(--weight-semibold);
  }
  .why {
    font-weight: var(--weight-regular);
    color: var(--text-tertiary);
  }
  ul {
    list-style: none;
    max-height: 160px;
    overflow: auto;
    font-family: var(--font-mono);
    font-size: var(--text-12);
    color: var(--text-secondary);
  }
  .more {
    font-family: inherit;
    color: var(--text-tertiary);
  }
</style>
