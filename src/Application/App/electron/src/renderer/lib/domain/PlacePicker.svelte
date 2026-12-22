<!--
  Standalone, an existing series (with the part number, when it numbers its
  files) or a new one: the part of a form that says where a sermon belongs.
-->
<script lang="ts">
  import TextField from '../components/TextField.svelte';
  import Combobox from '../components/Combobox.svelte';
  import SegmentedControl from '../components/SegmentedControl.svelte';
  import { chosenSeries, type PlaceChoice } from '../place';
  import type { InboxSeries } from '../types';

  interface Props {
    choice: PlaceChoice;
    series: InboxSeries[];
    /** the sermon's date, '' for none */
    date: string;
  }

  let { choice = $bindable(), series, date }: Props = $props();

  const selected = $derived(chosenSeries(choice, series));
  function chooseSeries(id: string | null) {
    choice.seriesId = id;
    const next = chosenSeries(choice, series)?.nextPart;
    choice.part = next ? String(next) : '';
  }

  const seriesOptions = $derived(series.map((s) => ({ value: String(s.id), label: `${s.name} (${s.year})` })));
  const placeOptions = $derived([
    { value: 'standalone' as const, label: 'Standalone' },
    ...(series.length ? [{ value: 'existing' as const, label: 'Existing series' }] : []),
    { value: 'new' as const, label: 'New series' },
  ]);
</script>

<div class="place">
  <SegmentedControl label="Where it belongs" options={placeOptions} bind:value={choice.place} />
  {#if choice.place === 'existing'}
    <div class="row">
      <Combobox label="Series" options={seriesOptions} value={choice.seriesId} placeholder="Choose a series" onchange={chooseSeries} />
      {#if selected?.numbered}
        <TextField label="Part number" type="number" min="1" max="999" step="1" bind:value={choice.part as string} hint="For the file name. Leave empty for none" />
      {/if}
    </div>
    {#if selected && date && Number(date.slice(0, 4)) !== selected.year}
      <p class="note">A series stays in the year it started, so this goes in {selected.year}.</p>
    {/if}
  {:else if choice.place === 'new'}
    <TextField label="Name of the series" bind:value={choice.newSeries} required />
  {/if}
</div>

<style>
  .place {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--space-4);
  }
  .place :global(.segmented) {
    align-self: flex-start;
  }
  .row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: var(--space-3);
    align-items: start;
  }
  .note {
    font-size: var(--text-12);
    color: var(--text-secondary);
  }
</style>
