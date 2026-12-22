<!--
  Settings › Library layout (#/settings/layout): how the sermon folder is
  organized, changed after setup. The
  same editor and preview as first-run setup, on a draft; "Review changes"
  shows what re-applying the layout would change in the library
  (layout:diff), and Apply runs it (the indexer's reapplyLayout: no Claude,
  no documents read, a backup first, user edits kept). A library with no
  sermons yet just stores the layout.
-->
<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import TopBar from '../lib/shell/TopBar.svelte';
  import Breadcrumbs from '../lib/components/Breadcrumbs.svelte';
  import Card from '../lib/components/Card.svelte';
  import Button from '../lib/components/Button.svelte';
  import Disclosure from '../lib/components/Disclosure.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import ProgressBar from '../lib/components/ProgressBar.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import LoadError from '../lib/components/LoadError.svelte';
  import LayoutEditor from '../lib/domain/LayoutEditor.svelte';
  import LayoutPreview from '../lib/domain/LayoutPreview.svelte';
  import LibraryState from './LibraryState.svelte';
  import { untrack } from 'svelte';
  import { db } from '../lib/api';
  import { app, canQuery, invalidate } from '../lib/stores/app.svelte';
  import { indexer, EDIT_BLOCKED_REASON, startIndexing } from '../lib/stores/indexer.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { href } from '../lib/router.svelte';
  import { formatDate, plural, sentence } from '../lib/format';
  import { describeSummary } from '../lib/indexer-output';
  import { copyLayout, DEFAULT_LAYOUT, diffSummary, FIELD_LABELS, layoutKey, presetOf, PRESETS } from '../lib/layout';
  import type { LayoutDiff, LayoutField, LayoutInfo, LayoutPreview as Preview, LayoutSuggestion, LibraryLayout } from '../lib/types';

  let { active }: { active: boolean } = $props();

  const busy = $derived(indexer.running);
  const folder = $derived(app.config?.sermonFolder || undefined);

  let info = $state<LayoutInfo | null>(null);
  let suggestion = $state<LayoutSuggestion | null>(null);
  let draft = $state<LibraryLayout | null>(null);
  let preview = $state<Preview | null>(null);
  let error = $state<string | null>(null);
  let needsAnswer = $state(false);

  const storedKey = $derived(layoutKey(info?.layout));
  const changed = $derived(!!draft && layoutKey(draft) !== storedKey);

  let request = 0;
  async function load() {
    const mine = ++request;
    try {
      const [stored, suggested] = await Promise.all([
        db.getLayout(),
        folder ? db.suggestLayout(folder).catch(() => null) : Promise.resolve(null),
      ]);
      if (mine !== request) return;
      const previous = storedKey;
      info = stored;
      // A review was of the database as it was: the library (or the database) may have changed
      diff = null;
      diffFor = null;
      diffError = null;
      // Once a layout is chosen, the guesses aren't marked or asked about again
      suggestion = suggested && stored.saved
        ? {
            ...suggested,
            dateAmbiguous: null,
            dateExample: null,
            confidence: { levels: suggested.confidence.levels.map(() => 'high' as const), date: 'high' },
          }
        : suggested;
      // A reload (after applying, or a database change) keeps a draft being edited
      if (!draft || layoutKey(draft) === previous) draft = copyLayout(stored.layout ?? suggested?.layout ?? DEFAULT_LAYOUT);
      error = null;
    } catch (e) {
      if (mine === request) error = (e as Error).message;
    }
  }

  $effect(() => {
    void app.dataVersion;
    if (!active || !canQuery()) return;
    void load();
  });

  // ---- Reviewing and applying
  let diff = $state<LayoutDiff | null>(null);
  let diffFor = $state<string | null>(null);
  let reviewing = $state(false);
  let diffError = $state<string | null>(null);
  let applying = $state(false);
  let appliedHere = $state(false);

  // A review is for the draft it was made from
  const diffCurrent = $derived(!!diff && diffFor === layoutKey(draft));
  const ready = $derived(diffCurrent && !!diff);

  // Series folders (markers mode) are read from disk by the preview and the
  // review: ticked ones are written first, and writing them re-reads both
  let markersChanged = $state(false);
  let markersVersion = $state(0);
  let markersWere = false;
  $effect(() => {
    const now = markersChanged;
    if (markersWere && !now) {
      untrack(() => {
        markersVersion += 1;
        diff = null;
      });
    }
    markersWere = now;
  });

  async function review() {
    if (!draft) return;
    reviewing = true;
    appliedHere = false;
    diffError = null;
    const value = copyLayout(draft);
    try {
      diff = await db.layoutDiff(value);
      diffFor = layoutKey(value);
    } catch (e) {
      diff = null;
      diffError = (e as Error).message;
    } finally {
      reviewing = false;
    }
  }

  async function apply() {
    if (!draft || !diff || !diffCurrent) return;
    applying = true;
    try {
      if (diff.sermons === 0) {
        await db.saveLayout(copyLayout(draft));
        toast.success('Library layout saved');
        diff = null;
        invalidate();
      } else if (await startIndexing('reapply-layout', { libraryLayout: copyLayout(draft), confirmed: true })) {
        appliedHere = true;
        diff = null;
      }
    } catch (e) {
      toast.error(`Couldn’t save the layout: ${sentence((e as Error).message)}`);
    } finally {
      applying = false;
    }
  }

  function discard() {
    if (info?.layout) draft = copyLayout(info.layout);
    diff = null;
  }

  const running = $derived(busy && indexer.mode === 'reapply-layout');
  const presetLabel = (layout: LibraryLayout | null) =>
    layout ? (PRESETS.find((p) => p.id === presetOf(layout))?.label ?? 'Custom') : '—';

  function shown(field: LayoutField, value: string | number | null): string {
    if (value === null || value === '') return 'none';
    return field === 'date' ? formatDate(String(value)) : String(value);
  }
  const CHANGES_SHOWN = 100;
  // An error message on its own, as a sentence
  const said = (message: string) => sentence(message.charAt(0).toUpperCase() + message.slice(1));
</script>

{#snippet crumbs()}
  <Breadcrumbs items={[{ label: 'Settings', href: href('/settings') }, { label: 'Library', href: href('/settings/library') }, { label: 'Library layout' }]} />
{/snippet}

<div class="view">
  <TopBar title="Library layout" above={crumbs} subtitle={info?.layout && info.layout.mode !== 'managed' ? presetLabel(info.layout) : undefined} />
  <LibraryState>
    <div class="scroll">
      {#if !folder}
        <InlineAlert kind="warning">Choose your sermon folder in Settings first.</InlineAlert>
      {/if}
      {#if busy && !running}
        <InlineAlert kind="warning">{EDIT_BLOCKED_REASON}: the layout can be changed when it finishes.</InlineAlert>
      {/if}
      {#if error}
        <LoadError title="Couldn’t load the library layout" message={error} stale={!!info} />
      {/if}
      {#if info?.error}
        <InlineAlert kind="danger" title="The stored layout can’t be used">
          {said(info.error)} Choose a layout below and apply it.
        </InlineAlert>
      {/if}

      {#if info?.layout?.mode === 'managed'}
        <InlineAlert kind="info" title="Preach It keeps this library in order">
          Its folders have a fixed structure: a folder for each year, with a Series folder in it. There is no layout to set.
        </InlineAlert>
      {:else if !draft && !error}
        <div aria-busy="true"><Skeleton lines={6} height="24px" /></div>
      {:else if draft}
        <p class="intro">
          How your sermon folder is organized: which folders are places, years and series, and what the file names say.
          Indexing takes these from your folders and file names; Claude fills in only what they don’t say.
        </p>

        {#if running}
          <Card title="Applying the layout">
            <ProgressBar label="Applying the layout" value={indexer.progress?.done ?? 0} max={indexer.progress?.total ?? 0} />
            <p class="hint tabular" aria-live="polite">
              {indexer.progress?.total ? `${indexer.progress.done} of ${indexer.progress.total} sermons` : 'Starting…'}
            </p>
          </Card>
        {:else if appliedHere && indexer.status === 'complete' && indexer.mode === 'reapply-layout'}
          <InlineAlert kind="success" title="Layout applied" live>
            {indexer.summary ? `${describeSummary(indexer.summary)}.` : ''}
          </InlineAlert>
        {/if}

        <Card title="Layout" description={info?.saved ? `Now: ${presetLabel(info.layout)}` : 'No layout saved yet: series are the folders marked with a .library file.'}>
          <LayoutEditor
            bind:layout={draft}
            bind:needsAnswer
            bind:markersChanged
            {folder}
            {suggestion}
            {preview}
            disabled={busy || applying}
          />
        </Card>

        <Card title="Preview" description="What the layout reads from a sample of your documents.">
          {#if needsAnswer}
            <p class="hint">Answer the question about dates above to see the preview.</p>
          {:else if folder}
            {#key markersVersion}
              <LayoutPreview {folder} layout={draft} onpreview={(p) => (preview = p)} />
            {/key}
          {/if}
        </Card>

        {#if changed}
          <Card title="Apply the new layout">
            <!-- The outcome of Review is announced where the button that asked for it stays; never empty, so it takes no stray gap -->
            <div class="result" role="status">
              {#if diffCurrent && diff}
                {#if diff.sermons === 0}
                  <p>The library has no sermons yet: the layout is saved, and the first index run uses it.</p>
                {:else if diff.changed === 0}
                  <p>Nothing in the library changes: {plural(diff.sermons, 'sermon')} read the same way.</p>
                {:else}
                  <p><strong>{plural(diff.changed, 'sermon')} of {diff.sermons} change.</strong></p>
                  <ul class="parts">
                    {#each diffSummary(diff) as part (part)}<li>{part}</li>{/each}
                  </ul>
                {/if}
              {:else if markersChanged}
                <p class="hint">Apply the series folders you ticked first: the review reads them from the folder.</p>
              {:else}
                <p class="hint">See what changes in the library before applying it.</p>
              {/if}
            </div>
            {#if diffCurrent && diff}
              {#if diff.notInLayout}
                <p class="hint">{plural(diff.notInLayout, 'sermon')} aren’t in the library by this layout and are left as they are.</p>
              {/if}
              {#if diff.sermons}
                <p class="hint">
                  No Claude calls and no documents read. Your edits are kept: where you edited a date, place or title, your edit
                  still shows. A backup of the database is made first.
                </p>
              {/if}
              {#if diff.changes.length}
                <Disclosure label="Show the sermons that change" meta={String(diff.changed)}>
                  <ul class="changes">
                    {#each diff.changes.slice(0, CHANGES_SHOWN) as change (change.id)}
                      <li>
                        <span class="file">{change.filepath}</span>
                        {#each Object.entries(change.fields) as [field, c] (field)}
                          <span class="change">
                            {FIELD_LABELS[field as LayoutField]}: {shown(field as LayoutField, c!.from)} → {shown(field as LayoutField, c!.to)}{#if c!.edited}
                              <span class="subtle"> (your edit still shows)</span>{/if}
                          </span>
                        {/each}
                      </li>
                    {/each}
                    {#if diff.changed > CHANGES_SHOWN}<li class="subtle">and {diff.changed - CHANGES_SHOWN} more</li>{/if}
                  </ul>
                </Disclosure>
              {/if}
            {/if}
            {#if diffError}
              <InlineAlert kind="danger" title="Couldn’t work out the changes">{said(diffError)}</InlineAlert>
            {/if}
            <div class="actions">
              <!-- One button, Review then Apply, so keyboard focus stays on it -->
              <Button
                variant="primary"
                disabled={busy || applying || reviewing || needsAnswer || markersChanged}
                title={busy ? EDIT_BLOCKED_REASON : undefined}
                onclick={ready ? apply : review}
              >
                {#if ready}{diff!.sermons === 0 ? 'Save layout' : `Apply to ${plural(diff!.sermons, 'sermon')}`}{:else}{reviewing ? 'Working it out…' : 'Review changes'}{/if}
              </Button>
              <Button variant="ghost" disabled={applying || !info?.layout} onclick={discard}>Discard</Button>
            </div>
          </Card>
        {/if}
      {/if}
    </div>
  </LibraryState>
</div>

<style>
  .view {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-4) var(--space-6) var(--space-8);
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    max-width: 880px;
  }
  .result {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .intro {
    font-size: var(--text-13);
    color: var(--text-secondary);
    line-height: 1.5;
    max-width: 70ch;
  }
  .hint {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .parts {
    padding-inline-start: var(--space-4);
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  .actions {
    display: flex;
    gap: var(--space-2);
    padding-top: var(--space-2);
  }
  .changes {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    max-height: 320px;
    overflow: auto;
    font-size: var(--text-12);
  }
  .changes li {
    display: flex;
    flex-direction: column;
  }
  .file {
    font-family: var(--font-mono);
    color: var(--text-primary);
  }
  .change {
    color: var(--text-secondary);
    padding-inline-start: var(--space-4);
  }
  .subtle {
    color: var(--text-tertiary);
  }
</style>
