<!--
  Settings › Locations (#/settings/locations): where sermons were preached,
  one name per place. Footers write one church several ways ("OGBC", "Oak
  Grove Baptist Church", "OGBC (online service)"); merging them shows every
  sermon under one name in lists, filters and counts. Nothing in the sermons
  or the documents changes: the names merged are kept as aliases (so
  re-indexing keeps them merged) and can be separated again.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import Merge from '@lucide/svelte/icons/merge';
  import Pencil from '@lucide/svelte/icons/pencil';
  import MapPin from '@lucide/svelte/icons/map-pin';
  import TopBar from '../lib/shell/TopBar.svelte';
  import Breadcrumbs from '../lib/components/Breadcrumbs.svelte';
  import Card from '../lib/components/Card.svelte';
  import Button from '../lib/components/Button.svelte';
  import Dialog from '../lib/components/Dialog.svelte';
  import Combobox from '../lib/components/Combobox.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import LoadError from '../lib/components/LoadError.svelte';
  import LibraryState from './LibraryState.svelte';
  import { db } from '../lib/api';
  import { app, canQuery, invalidate } from '../lib/stores/app.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../lib/stores/indexer.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { confirm } from '../lib/stores/dialogs.svelte';
  import { href } from '../lib/router.svelte';
  import { plural } from '../lib/format';
  import type { LocationEntry, LocationMergeSuggestion, LocationVocabulary } from '../lib/types';

  let { active }: { active: boolean } = $props();

  let vocabulary = $state<LocationVocabulary | null>(null);
  let error = $state<string | null>(null);
  const busy = $derived(indexer.running);

  let request = 0;
  async function load(): Promise<LocationVocabulary | null> {
    const mine = ++request;
    try {
      const v = await db.locationVocabulary();
      if (mine !== request) return null;
      vocabulary = v;
      error = null;
      return v;
    } catch (e) {
      if (mine === request) error = (e as Error).message;
      return null;
    }
  }

  $effect(() => {
    void app.dataVersion;
    if (!active || !canQuery()) return;
    void load();
  });

  /** Runs a write, then reloads the list (and tells the other views); the write's result, or undefined if it failed */
  async function write<T>(action: () => Promise<T>, done: (result: T) => string): Promise<{ result: T } | undefined> {
    if (busy) {
      toast.error(`${EDIT_BLOCKED_REASON}.`);
      return undefined;
    }
    try {
      const result = await action();
      await load();
      invalidate();
      toast.success(done(result));
      return { result };
    } catch (e) {
      toast.error((e as Error).message);
      return undefined;
    }
  }

  // A merge removes the row (or suggestion) whose button had focus: put it
  // on the location the names now show under
  async function focusLocation(name: string) {
    await tick();
    const button = [...document.querySelectorAll<HTMLElement>('[data-location-edit]')].find((b) => b.dataset.locationEdit === name);
    button?.focus();
  }

  const sermons = (n: number) => plural(n, 'sermon');
  const countOf = (name: string) => {
    const entry = vocabulary?.locations.find((l) => l.name === name);
    return entry ? entry.count + entry.archivedCount : 0;
  };
  // what the location's sermon link counts (archived left out), for the suggestions
  const shownCountOf = (name: string) => vocabulary?.locations.find((l) => l.name === name)?.count ?? 0;

  async function acceptSuggestion(s: LocationMergeSuggestion) {
    const done = await write(() => db.mergeLocations(s.names, s.into), (r) => `Merged into ${r.into}`);
    if (done) void focusLocation(done.result.into);
  }

  async function dismissSuggestion(s: LocationMergeSuggestion) {
    if (await write(() => db.dismissLocationSuggestion([s.into, ...s.names]), () => 'Suggestion dismissed')) {
      void focusLocation(s.into);
    }
  }

  // ---- rename or merge one location
  let editing = $state<LocationEntry | null>(null);
  let dialogOpen = $state(false);
  let target = $state<string | null>(null);

  function openLocation(location: LocationEntry) {
    editing = location;
    target = location.name;
    dialogOpen = true;
  }

  const targetOptions = $derived(
    (vocabulary?.locations ?? [])
      .filter((l) => l.name !== editing?.name)
      .map((l) => ({ value: l.name, label: l.name, count: l.count + l.archivedCount })),
  );
  // Where the typed name leads: another location of that name (any case), or
  // the location it is already an alias of; else it's a new name (a rename)
  const mergeTarget = $derived.by(() => {
    const typed = target?.trim().toLowerCase();
    if (!typed || !vocabulary || !editing) return null;
    const others = vocabulary.locations.filter((l) => l.name !== editing!.name);
    return others.find((l) => l.name.toLowerCase() === typed)?.name
      ?? others.find((l) => l.aliases.some((a) => a.trim().toLowerCase() === typed))?.name
      ?? null;
  });
  const targetIsExisting = $derived(mergeTarget !== null);
  const unchanged = $derived(!target?.trim() || target.trim() === editing?.name);

  async function saveLocation(event: SubmitEvent) {
    event.preventDefault();
    if (!editing || !target || unchanged) return;
    const typed = target.trim();
    const name = mergeTarget ?? typed;
    const from = editing.name;
    if (mergeTarget) {
      const viaAlias = mergeTarget.toLowerCase() !== typed.toLowerCase();
      const ok = await confirm({
        title: `Merge “${from}” into “${name}”?`,
        message: `${viaAlias ? `“${typed}” is already another way of writing ${name}. ` : ''}The ${sermons(countOf(from))} at ${from} show under ${name}. “${from}” is kept as another way of writing it, and can be separated again.`,
        confirmLabel: 'Merge',
      });
      if (!ok) return;
    }
    const done = await write(() => db.mergeLocations([from], name), (r) => (mergeTarget ? `Merged into ${r.into}` : `Renamed to ${r.into}`));
    if (done) {
      dialogOpen = false;
      void focusLocation(done.result.into);
    }
  }

  async function separate(alias: string) {
    if (!editing) return;
    const location = editing.name;
    if (await write(() => db.separateLocation(alias), () => `“${alias}” is its own location again`)) {
      // The dialog shows the location as it is now (write reloaded the list);
      // a location with no sermons and no names left is gone
      const fresh = vocabulary?.locations.find((l) => l.name === location);
      if (fresh) editing = fresh;
      else dialogOpen = false;
    }
  }
</script>

{#snippet crumbs()}
  <Breadcrumbs items={[{ label: 'Settings', href: href('/settings') }, { label: 'Library', href: href('/settings/library') }, { label: 'Locations' }]} />
{/snippet}

<div class="view">
  <TopBar title="Locations" above={crumbs} subtitle={vocabulary ? plural(vocabulary.locations.length, 'location') : undefined} />
  <LibraryState>
    <div class="scroll">
      {#if busy}
        <InlineAlert kind="warning">{EDIT_BLOCKED_REASON}: locations can be changed when it finishes.</InlineAlert>
      {/if}
      {#if error}
        <LoadError title="Couldn’t load the locations" message={error} stale={!!vocabulary} />
      {/if}
      {#if !vocabulary && !error}
        <div aria-busy="true"><Skeleton lines={6} height="28px" /></div>
      {:else if vocabulary}
        <p class="intro">
          Merging names shows every sermon at them under one name. The sermons and documents aren’t changed, and a merged name can be separated again.
        </p>

        {#if vocabulary.suggestions.length}
          <Card title="Suggested merges" description="Names that look like the same place. Check each one: only you know.">
            <ul class="suggestions">
              {#each vocabulary.suggestions as s (s.key)}
                <li>
                  <div class="suggestion-text">
                    <p>
                      {#each s.names as name, i (name)}{#if i}{', '}{/if}<strong>{name}</strong> <span class="subtle tabular">({shownCountOf(name)})</span>{/each}
                      → <strong>{s.into}</strong> <span class="subtle tabular">({shownCountOf(s.into)})</span>
                    </p>
                  </div>
                  <div class="row-actions">
                    <Button size="sm" variant="primary" icon={Merge} disabled={busy} onclick={() => acceptSuggestion(s)}>Merge</Button>
                    <Button size="sm" variant="ghost" disabled={busy} onclick={() => dismissSuggestion(s)}>Not the same place</Button>
                  </div>
                </li>
              {/each}
            </ul>
          </Card>
        {/if}

        {#if vocabulary.locations.length === 0}
          <EmptyState icon={MapPin} title="No locations yet">
            Locations come from the “preached at” line in each document’s footer, or from editing a sermon.
          </EmptyState>
        {:else}
          <Card title="All locations">
            <ul class="locations">
              {#each vocabulary.locations as location (location.name)}
                <li>
                  <div class="location-text">
                    <p class="name">{location.name}</p>
                    <p class="subtle small">
                      <a href={href('/sermons', { location: location.name })}>{sermons(location.count)}</a>{#if location.archivedCount}{' · '}{location.archivedCount} archived{/if}{#if location.variants.length}{' · also written '}{#each location.variants as v, i (v.name)}{#if i}{', '}{/if}“{v.name}” ({v.count}){/each}{/if}
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" icon={Pencil} disabled={busy} title={busy ? EDIT_BLOCKED_REASON : undefined} data-location-edit={location.name} onclick={() => openLocation(location)}>
                    Rename or merge…
                  </Button>
                </li>
              {/each}
            </ul>
          </Card>
        {/if}
      {/if}
    </div>
  </LibraryState>
</div>

<Dialog bind:open={dialogOpen} title={editing ? `“${editing.name}”` : 'Location'} width="520px">
  {#if editing}
    <form id="location-form" class="form" onsubmit={saveLocation}>
      <Combobox
        label="Name"
        options={targetOptions}
        bind:value={target}
        allowCustom
        placeholder="A new name, or a location to merge into"
        hint={targetIsExisting
          ? `Its ${sermons(countOf(editing.name))} show under ${target}.`
          : 'Type a new name, or choose another location to merge this one into.'}
      />
    </form>
    {#if editing.aliases.length}
      <div class="aliases">
        <p class="label">Merged into it</p>
        <ul>
          {#each editing.aliases as alias (alias)}
            <li>
              <span>{alias}</span>
              <Button size="sm" variant="ghost" disabled={busy} onclick={() => separate(alias)}>Separate</Button>
            </li>
          {/each}
        </ul>
      </div>
    {/if}
  {/if}
  {#snippet footer()}
    <Button variant="secondary" onclick={() => (dialogOpen = false)}>Cancel</Button>
    <Button variant="primary" type="submit" form="location-form" disabled={busy || unchanged}>
      {targetIsExisting ? 'Merge' : 'Rename'}
    </Button>
  {/snippet}
</Dialog>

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
  .intro {
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  ul {
    list-style: none;
  }
  .suggestions li,
  .locations li {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) 0;
    border-top: 1px solid var(--border-subtle);
  }
  .suggestions li:first-child,
  .locations li:first-child {
    border-top: none;
  }
  .suggestion-text,
  .location-text {
    flex: 1;
    min-width: 0;
    font-size: var(--text-13);
  }
  .name {
    font-weight: var(--weight-medium);
  }
  .small {
    font-size: var(--text-12);
  }
  .row-actions {
    display: flex;
    gap: var(--space-2);
  }
  .form {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .aliases {
    margin-top: var(--space-4);
  }
  .aliases .label {
    font-size: var(--text-12);
    font-weight: var(--weight-medium);
    color: var(--text-secondary);
    margin-bottom: var(--space-1);
  }
  .aliases li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    font-size: var(--text-13);
    padding: var(--space-1) 0;
  }
</style>
