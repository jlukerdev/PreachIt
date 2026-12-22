<!--
  The plan for a reorganized library: totals, what needs a decision, and
  every folder of the new library. Each has an answer already, so the user can
  go on without deciding anything. Decisions are saved as they are made.
-->
<script lang="ts">
  import Button from '../components/Button.svelte';
  import Card from '../components/Card.svelte';
  import Checkbox from '../components/Checkbox.svelte';
  import Disclosure from '../components/Disclosure.svelte';
  import InlineAlert from '../components/InlineAlert.svelte';
  import RadioGroup from '../components/RadioGroup.svelte';
  import TextField from '../components/TextField.svelte';
  import MigrationFiles from './MigrationFiles.svelte';
  import { plural } from '../format';
  import { describeTotals, keepOnly, planTree, typedYear, undated } from '../migration';
  import type { MigrationChanges, MigrationPlan, MigrationSeries } from '../types';

  let { plan, disabled, ondecide }: { plan: MigrationPlan; disabled: boolean; ondecide: (changes: MigrationChanges) => void } = $props();

  // ---- Sermons with no year
  const noYear = $derived(undated(plan));
  let selected = $state<Record<string, boolean>>({});
  let year = $state('');
  const chosen = $derived(noYear.filter((s) => selected[s.path]));
  const bulkYear = $derived(typedYear(year));
  function setYears(value: number | null) {
    ondecide({ sermons: Object.fromEntries(chosen.map((s) => [s.path, value === null ? null : { year: value }])) });
    selected = {};
  }

  // ---- Series
  const single = $derived(plan.series.filter((s) => s.single));
  const several = $derived(plan.series.filter((s) => !s.single));
  let wrongYear = $state<Record<string, boolean>>({});
  const decideSeries = (s: MigrationSeries, change: { name?: string | null; year?: number | null; standalone?: boolean }) =>
    ondecide({ series: { [s.folder]: change } });
  function changeYear(s: MigrationSeries, text: string) {
    const value = typedYear(text);
    // Emptied: the year it starts in, again
    wrongYear[s.folder] = value === null && text.trim() !== '';
    if (!wrongYear[s.folder] && value !== s.year) decideSeries(s, { year: value });
  }

  const tree = $derived(planTree(plan));
</script>

{#snippet seriesRow(s: MigrationSeries)}
  <li class="series">
    <span class="path">{s.folder} <span class="about">({plural(s.sermons, 'sermon')})</span></span>
    <div class="fields">
      {#if !s.standalone}
        <div class="grow">
          <TextField label={`Name of the series in ${s.folder}`} hideLabel value={s.name} {disabled}
            onchange={(e) => decideSeries(s, { name: e.currentTarget.value.trim() || null })} />
        </div>
        <div class="year">
          <TextField label={`Year ${s.name} started, in ${s.folder}`} hideLabel value={s.year === null ? '' : String(s.year)} inputmode="numeric" placeholder="Year" {disabled}
            error={wrongYear[s.folder] ? 'Four digits' : null} onchange={(e) => changeYear(s, e.currentTarget.value)} />
        </div>
      {/if}
      <Checkbox label="Keep as a series" checked={!s.standalone} {disabled} onchange={(on) => decideSeries(s, { standalone: !on })} />
    </div>
    {#if s.to}<span class="about">To {s.to}{#if s.renamed}: that year has another series with this name{/if}</span>
    {:else if !s.standalone}<span class="about warn">No sermon in it has a date: give it a year, or they go to the Inbox</span>{/if}
  </li>
{/snippet}

<div class="review">
  <p class="totals"><strong>{describeTotals(plan)}.</strong> {#if plan.totals.left}{plural(plan.totals.left, 'file')} stay{plan.totals.left === 1 ? 's' : ''} in the old library only.{/if}</p>

  {#if plan.arriving.length || plan.unreadable.length}
    <InlineAlert kind="warning" title="Not everything could be read">
      {#if plan.arriving.length}{plural(plan.arriving.length, 'file')} still {plan.arriving.length === 1 ? 'has' : 'have'} to be downloaded or synced: {plan.arriving.slice(0, 5).join(', ')}.{/if}
      {#if plan.unreadable.length}{plural(plan.unreadable.length, 'folder')} can’t be opened: {plan.unreadable.slice(0, 5).join(', ')}.{/if}
      They are left out unless you read the library again once they are there.
    </InlineAlert>
  {/if}
  {#if plan.missing.length}
    <InlineAlert kind="warning" title={`${plural(plan.missing.length, 'sermon')} can’t come along`}>
      {plan.missing.length === 1 ? 'Its document isn’t' : 'Their documents aren’t'} in the old library, or not of a type Preach It reads, so what is known about {plan.missing.length === 1 ? 'it' : 'them'} stays there too:
      {plan.missing.slice(0, 10).map((s) => s.path).join(', ')}{plan.missing.length > 10 ? '…' : ''}
    </InlineAlert>
  {/if}

  {#if noYear.length}
    <Card title="Sermons with no year" description="A sermon is filed under its year. Without one it goes to the Inbox, where you can file it later.">
      <ul class="list">
        {#each noYear as s (s.path)}
          <li>
            <Checkbox label={s.title || s.path} description={`${s.path}${s.archived ? ', archived' : ''}. ${s.given ? `You gave it ${s.given}` : 'To the Inbox'}`} {disabled}
              checked={!!selected[s.path]} onchange={(on) => (selected[s.path] = on)} />
          </li>
        {/each}
      </ul>
      <form class="fields" onsubmit={(e) => { e.preventDefault(); if (bulkYear !== null && chosen.length) setYears(bulkYear); }}>
        <Button size="sm" variant="ghost" {disabled} onclick={() => (selected = chosen.length === noYear.length ? {} : Object.fromEntries(noYear.map((s) => [s.path, true])))}>
          {chosen.length === noYear.length ? 'Select none' : 'Select all'}
        </Button>
        <div class="year"><TextField label="Year for the selected sermons" hideLabel bind:value={year} inputmode="numeric" placeholder="Year" {disabled} /></div>
        <Button type="submit" disabled={disabled || !chosen.length || bulkYear === null}>Set year</Button>
        {#if chosen.some((s) => s.given)}<Button variant="ghost" {disabled} onclick={() => setYears(null)}>Clear year</Button>{/if}
      </form>
    </Card>
  {/if}

  {#if plan.duplicates.length}
    <Card title="Identical documents" description="These sermons have exactly the same document. One you leave behind, and what is known about it, stays in the old library.">
      {#each plan.duplicates as group (group[0].path)}
        <RadioGroup legend={group[0].title || group[0].path} {disabled}
          value={group.some((s) => s.left) ? (group.find((s) => !s.left)?.path ?? '') : ''}
          options={[{ value: '', label: group.length === 2 ? 'Keep both' : `Keep all ${group.length}` }, ...group.map((s) => ({ value: s.path, label: `Keep only ${s.path}`, description: s.archived ? 'Archived' : undefined }))]}
          onchange={(path) => ondecide(keepOnly(group, path || null))} />
      {/each}
    </Card>
  {/if}

  {#if single.length}
    <Card title="Series with one sermon" description="Often a folder for a topic, so these sermons are filed by themselves unless you keep the series.">
      <ul class="list">{#each single as s (s.folder)}{@render seriesRow(s)}{/each}</ul>
    </Card>
  {/if}

  {#if several.length}
    <Card title="Series" description="Each goes in the year it started.">
      <ul class="list">{#each several as s (s.folder)}{@render seriesRow(s)}{/each}</ul>
    </Card>
  {/if}

  <MigrationFiles {plan} {disabled} {ondecide} />

  <Card title="The new library" description="Every folder, with where each file is now.">
    {#each tree as { folder, files } (folder)}
      <Disclosure label={folder} meta={plural(files.length, 'file')}>
        <ul class="list">
          {#each files as file (file.name)}
            <li><span class="path">{file.name}</span>{#if file.from !== file.name}<br /><span class="about">from {file.from}</span>{/if}</li>
          {/each}
        </ul>
      </Disclosure>
    {/each}
  </Card>
</div>

<style>
  .review {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .totals {
    font-size: var(--text-14);
  }
  .list {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .series {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  .fields {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .year {
    width: 90px;
  }
  .path {
    font-family: var(--font-mono);
    font-size: var(--text-12);
    overflow-wrap: anywhere;
  }
  .about {
    font-size: var(--text-12);
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
  .warn {
    color: var(--warning-fg);
  }
</style>
