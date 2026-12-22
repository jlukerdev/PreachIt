<!--
  Describe how the sermon folder is organized:
  a preset, or a role for each folder level shown on a real example path,
  the date order in the file names, the series name and whether titles come
  from file names. "I mark series folders myself" is today's behaviour and
  shows the series-folder checklist (SeriesFolders), unchanged. Choices the
  suggestion wasn't sure of are marked to check. An ambiguous date order is
  asked as a question (`needsAnswer` until it is answered).
-->
<script lang="ts">
  import Shuffle from '@lucide/svelte/icons/shuffle';
  import Folder from '@lucide/svelte/icons/folder';
  import FileText from '@lucide/svelte/icons/file-text';
  import Badge from '../components/Badge.svelte';
  import Button from '../components/Button.svelte';
  import Disclosure from '../components/Disclosure.svelte';
  import RadioGroup from '../components/RadioGroup.svelte';
  import SegmentedControl from '../components/SegmentedControl.svelte';
  import Select from '../components/Select.svelte';
  import Switch from '../components/Switch.svelte';
  import FolderTreeChecklist from './FolderTreeChecklist.svelte';
  import SeriesFolders from './SeriesFolders.svelte';
  import {
    applyPreset,
    DATE_OPTIONS,
    monthFirst,
    nextExample,
    pathSegments,
    presetOf,
    PRESETS,
    ROLE_OPTIONS,
    roleAt,
    seriesNameOptions,
    setRole,
    spokenDate,
    type PresetId,
  } from '../layout';
  import type { FolderEntry, LayoutDateOrder, LayoutPreview, LayoutRole, LayoutSuggestion, LibraryLayout } from '../types';

  interface Props {
    layout: LibraryLayout;
    /** the sermon folder (for the series-folder checklist) */
    folder: string | undefined;
    /** layout:suggest's answer: what to mark as uncertain, examples, the date question */
    suggestion?: LayoutSuggestion | null;
    /** the latest preview: its series-level folders feed the "not series" checklist */
    preview?: LayoutPreview | null;
    /** an ambiguous date order still waits for the user's answer (bindable, read-only) */
    needsAnswer?: boolean;
    /** series folders ticked or unticked and not written yet (bindable, read-only) */
    markersChanged?: boolean;
    disabled?: boolean;
    /** the folder is only read: series folders can't be marked in it, only used as they are marked */
    readOnly?: boolean;
  }

  let {
    layout = $bindable(),
    folder,
    suggestion = null,
    preview = null,
    needsAnswer = $bindable(false),
    markersChanged = $bindable(false),
    disabled = false,
    readOnly = false,
  }: Props = $props();

  // ---- Preset
  const preset = $derived(presetOf(layout));
  const presetOptions = $derived([
    ...PRESETS.filter((p) => !readOnly || p.id !== 'markers' || suggestion?.layout.mode === 'markers').map((p) => ({
      value: p.id as PresetId,
      label: readOnly && p.id === 'markers' ? 'Series folders are marked already' : p.label,
      description: readOnly && p.id === 'markers' ? 'The folders with a .library file in them are series.' : p.description,
    })),
    ...(preset === 'custom' ? [{ value: 'custom' as PresetId, label: 'Custom', description: 'The folder roles chosen below.' }] : []),
  ]);
  function choosePreset(id: PresetId) {
    if (id !== 'custom') layout = applyPreset(layout, id);
  }

  // ---- The example path
  const examples = $derived(suggestion?.examples ?? []);
  let example = $state<string | null>(null);
  $effect(() => {
    if (example === null || !examples.includes(example)) example = examples[0] ?? null;
  });
  const segments = $derived(example ? pathSegments(example) : null);

  const roleChoices = ROLE_OPTIONS;
  function changeRole(index: number, role: LayoutRole) {
    layout = setRole(layout, index, role);
  }
  // Marked "check" while it is still the suggestion's uncertain choice
  function uncertainRole(index: number): boolean {
    const suggested = suggestion?.layout;
    if (!suggested || suggested.mode !== 'levels' || layout.mode !== 'levels') return false;
    return suggestion?.confidence.levels[index] === 'low' && (layout.levels[index] ?? 'group') === (suggested.levels[index] ?? 'group');
  }

  // ---- File names
  const dateValue = $derived<LayoutDateOrder | ''>(layout.filename.date ?? '');
  function changeDate(value: LayoutDateOrder | '') {
    layout = { ...layout, filename: { ...layout.filename, date: value === '' ? null : value } };
  }
  // Choosing the order in the menu answers the question too
  function chooseDate(value: LayoutDateOrder | '') {
    answered = true;
    changeDate(value);
  }
  const uncertainDate = $derived(
    !!suggestion && suggestion.confidence.date === 'low' && layout.filename.date === suggestion.dateOrder && !needsAnswer,
  );

  // ---- The date question: no silent default when the names read both ways
  const pair = $derived(suggestion?.dateAmbiguous ? monthFirst(suggestion.dateAmbiguous) : null);
  let answered = $state(false);
  // What the layout says now, whichever way it was chosen
  const answer = $derived(
    !pair ? null : layout.filename.date === pair.month ? 'month' : layout.filename.date === pair.day ? 'day' : null,
  );
  const asking = $derived(!!pair && layout.filename.date !== null);
  $effect(() => {
    needsAnswer = asking && !answered;
  });
  function answerDate(value: 'month' | 'day') {
    if (!pair) return;
    answered = true;
    changeDate(value === 'month' ? pair.month : pair.day);
  }
  const question = $derived.by(() => {
    const ex = suggestion?.dateExample;
    if (!pair || !ex) return null;
    const month = ex[pair.month];
    const day = ex[pair.day];
    if (!month || !day) return null;
    return { name: ex.name, month: spokenDate(month), day: spokenDate(day) };
  });

  // ---- Series names, titles
  const nameOptions = $derived(seriesNameOptions(layout));
  const hasSeries = $derived(layout.mode === 'levels' && layout.levels.includes('series'));

  // ---- Folders at the series level that aren't series (notSeries)
  const seriesFolders = $derived<FolderEntry[]>(
    (preview?.series ?? []).map((s) => ({ name: s.folder, path: s.folder, relativePath: s.folder, depth: 0 })),
  );
  // From the layout itself (as resolve() compares: case ignored), not the
  // last preview, which lags behind a quick second click
  const excluded = $derived(new Set(layout.notSeries.map((f) => f.toLowerCase())));
  const ticked = $derived(
    new Set((preview?.series ?? []).map((s) => s.folder).filter((f) => !excluded.has(f.toLowerCase()))),
  );
  function changeSeries(next: Set<string>) {
    const shown = new Set((preview?.series ?? []).map((s) => s.folder.toLowerCase()));
    // Folders this preview doesn't list keep their place in notSeries
    const kept = layout.notSeries.filter((f) => !shown.has(f.toLowerCase()));
    const unticked = (preview?.series ?? []).map((s) => s.folder).filter((f) => !next.has(f));
    layout = { ...layout, notSeries: [...kept, ...unticked] };
  }

  // ---- Markers mode: the checklist writes .library files
  let markers = $state<{ apply: () => Promise<boolean> } | null>(null);
  /** Writes ticked series folders (markers mode); false if that failed. */
  export async function applyMarkers(): Promise<boolean> {
    return layout.mode !== 'markers' || !markers || markers.apply();
  }
</script>

<div class="editor">
  {#if asking && question}
    <fieldset class="question" {disabled}>
      <legend>How are dates written in your file names?</legend>
      <p>Is “{question.name}” from <strong>{question.month}</strong> or <strong>{question.day}</strong>?</p>
      <SegmentedControl
        label="Date order in file names"
        value={answered ? (answer ?? undefined) : undefined}
        options={[
          { value: 'month', label: `Month first (${question.month})` },
          { value: 'day', label: `Day first (${question.day})` },
        ]}
        onchange={(v) => answerDate(v as 'month' | 'day')}
      />
    </fieldset>
  {/if}

  <RadioGroup legend="How is your library organized?" options={presetOptions} value={preset} onchange={choosePreset} {disabled} />

  {#if layout.mode === 'markers' && !readOnly}
    <SeriesFolders bind:this={markers} bind:changed={markersChanged} {folder} appliedMessage="Series folders saved" />
  {/if}

  {#if segments}
    <div class="example">
      <div class="example-head">
        <h3>{layout.mode === 'levels' ? 'What each folder means' : 'File names'}</h3>
        {#if examples.length > 1}
          <Button size="sm" variant="ghost" icon={Shuffle} onclick={() => (example = nextExample(examples, example))}>Show another example</Button>
        {/if}
      </div>
      <p class="hint">An example from your folder:</p>
      <ol class="segments" aria-label="Example document path">
        {#if layout.mode === 'levels'}
          {#each segments.folders as name, index (index)}
            <li class="segment">
              <span class="name" title={name}><Folder size={14} aria-hidden="true" />{name}</span>
              <Select
                label={`Role of the folder “${name}”`}
                hideLabel
                value={roleAt(layout, index)}
                options={roleChoices}
                {disabled}
                onchange={(role) => changeRole(index, role)}
              />
              {#if uncertainRole(index)}<Badge kind="warning" title="A guess: check it against your folders">Check</Badge>{/if}
            </li>
          {/each}
        {:else if segments.folders.length}
          <li class="segment"><span class="name plain"><Folder size={14} aria-hidden="true" />{segments.folders.join(' / ')}</span></li>
        {/if}
        <li class="segment">
          <span class="name" title={segments.file}><FileText size={14} aria-hidden="true" />{segments.file}</span>
          <Select label="Date in the file names" hideLabel value={dateValue} options={DATE_OPTIONS} {disabled} onchange={chooseDate} />
          {#if uncertainDate}<Badge kind="warning" title="A guess: check it against your file names">Check</Badge>{/if}
        </li>
      </ol>
    </div>
  {/if}

  {#if hasSeries && nameOptions.length > 1}
    <RadioGroup
      legend="Series names"
      options={nameOptions}
      value={layout.seriesName}
      onchange={(seriesName) => (layout = { ...layout, seriesName })}
      {disabled}
    />
  {/if}

  <Switch
    label="Title from the file name"
    description="When Claude is off or gives no title: the file name without its date or part number."
    checked={layout.filename.title}
    {disabled}
    onchange={(title) => (layout = { ...layout, filename: { ...layout.filename, title } })}
  />

  {#if hasSeries && seriesFolders.length}
    <Disclosure label="Folders at the series level that aren’t series" meta={layout.notSeries.length ? `${layout.notSeries.length} not series` : undefined}>
      <p class="hint">Untick a folder of standalone sermons (“Misc”, “Guest speakers”): its documents are indexed, but not as a series.</p>
      <FolderTreeChecklist label="Series-level folders" folders={seriesFolders} checked={ticked} {disabled} onchange={changeSeries} />
    </Disclosure>
  {/if}
</div>

<style>
  .editor {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .question {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-md);
    background: var(--bg-raised);
  }
  .question legend {
    font-size: var(--text-14);
    font-weight: var(--weight-semibold);
    padding: 0 var(--space-1);
  }
  .question p {
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  .example {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .example-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
  }
  h3 {
    font-size: var(--text-14);
    font-weight: var(--weight-semibold);
  }
  .hint {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .segments {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .segment {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 220px) auto;
    align-items: center;
    gap: var(--space-2);
  }
  .segment:nth-child(2) .name {
    padding-inline-start: var(--space-4);
  }
  .segment:nth-child(3) .name {
    padding-inline-start: var(--space-8);
  }
  .segment:nth-child(n + 4) .name {
    padding-inline-start: var(--space-12);
  }
  .name {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
    font-family: var(--font-mono);
    font-size: var(--text-12);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name :global(svg) {
    flex: none;
    color: var(--text-tertiary);
  }
  .plain {
    grid-column: 1 / -1;
  }
</style>
