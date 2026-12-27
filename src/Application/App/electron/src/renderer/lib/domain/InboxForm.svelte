<!--
  Filing one entry of the Inbox: which document is the sermon, its title,
  date and place, and whether it stands alone or belongs to a series. Filled
  in with suggestions (made on this computer, without Claude); shows where
  the files will go as the user types.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import FolderInput from '@lucide/svelte/icons/folder-input';
  import Button from '../components/Button.svelte';
  import TextField from '../components/TextField.svelte';
  import Combobox, { type ComboOption } from '../components/Combobox.svelte';
  import RadioGroup from '../components/RadioGroup.svelte';
  import PlacePicker from './PlacePicker.svelte';
  import InlineAlert from '../components/InlineAlert.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import { db, inboxApi } from '../api';
  import { app } from '../stores/app.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../stores/indexer.svelte';
  import { fileSermon, inbox } from '../stores/inbox.svelte';
  import { toast } from '../stores/toasts.svelte';
  import { plural, localToday } from '../format';
  import { placeIn, placeMissing, placeRequest, withSeries } from '../place';
  import type { InboxDestination, InboxEntry, InboxRequest, InboxSeries, InboxSuggestion } from '../types';

  interface Props {
    entry: InboxEntry;
    /** it has been filed, and is about to leave the list */
    onfiled?: () => void;
  }

  let { entry, onfiled }: Props = $props();

  // The user's choice of sermon, while the entry has it; else what its names say
  let picked = $state<string | null>(null);
  const document = $derived(picked !== null && entry.documents.includes(picked) ? picked : entry.sermon);

  let loadedFor = $state<string | null>(null);
  let error = $state<string | null>(null);
  let known = $state(false);
  let archived = $state(false);
  let editedFrom = $state<InboxSuggestion['editedFrom']>(null);
  let title = $state('');
  let date = $state('');
  let location = $state<string | null>(null);
  let choice = $state(placeIn(null, []));
  let series = $state<InboxSeries[]>([]);
  let locations = $state<ComboOption[]>([]);
  let dateInput = $state<HTMLInputElement | null>(null);

  let request = 0;
  async function load(chosen: string) {
    const mine = ++request;
    error = null;
    try {
      const [suggestion, places] = await Promise.all([
        inboxApi.suggest(entry.id, chosen),
        db.listLocations({ includeArchived: true }).catch(() => []),
      ]);
      if (mine !== request) return;
      locations = places.map((l) => ({ value: l.name, label: l.name, count: l.count }));
      series = suggestion.series;
      known = suggestion.known;
      archived = suggestion.archived;
      editedFrom = suggestion.editedFrom;
      title = suggestion.title;
      date = suggestion.date ?? '';
      location = suggestion.location;
      choice = placeIn(suggestion.seriesId, series);
      loadedFor = chosen;
    } catch (e) {
      if (mine === request) error = (e as Error).message;
    }
  }
  $effect(() => {
    const chosen = document;
    if (chosen !== null) untrack(() => void load(chosen));
  });

  // The library changed (another entry was filed, say): the series and their
  // next parts may have too. What the user filled in stays.
  async function refreshSeries(chosen: string) {
    const mine = ++request;
    try {
      const fresh = (await inboxApi.suggest(entry.id, chosen)).series;
      if (mine !== request) return;
      choice = withSeries(choice, series, fresh);
      series = fresh;
    } catch {
      // The entry is on its way out, or can't be read now: filing says so
    }
  }
  $effect(() => {
    void app.dataVersion;
    untrack(() => {
      if (document !== null && loadedFor === document) void refreshSeries(document);
    });
  });

  const ready = $derived(document !== null && loadedFor === document);
  // What is still to be filled in, in the order of the form
  const missing = $derived(
    !title.trim() ? 'Enter a title'
      : !date ? 'Enter the date: its year is the folder the sermon goes in'
        : placeMissing(choice, series),
  );

  const form = $derived.by((): InboxRequest | null => {
    if (!ready || missing || document === null) return null;
    return {
      id: entry.id,
      document,
      title: title.trim(),
      date,
      location: location?.trim() ?? '',
      ...placeRequest(choice, series),
    };
  });

  // Where it would go. Asked again when the library or the entry changes
  let destination = $state<InboxDestination | null>(null);
  let refused = $state<string | null>(null);
  let asked = 0;
  $effect(() => {
    void app.dataVersion;
    void entry.files.length;
    const wanted = form;
    const mine = ++asked;
    if (!wanted) {
      destination = null;
      refused = null;
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const result = await inboxApi.destination(wanted);
        if (mine !== asked) return;
        destination = result;
        refused = null;
      } catch (e) {
        if (mine !== asked) return;
        destination = null;
        refused = (e as Error).message;
      }
    }, 200);
    return () => clearTimeout(timer);
  });

  const extras = $derived(entry.folder ? entry.files.filter((file) => file !== document) : []);
  const blocked = $derived(
    indexer.running ? EDIT_BLOCKED_REASON : entry.problem === 'open' ? 'Close the document in Word first' : undefined,
  );

  // A document that is in the library already, unchanged, isn't analyzed again
  const afterwards = $derived(
    app.config?.enableClaudeIntegration && app.config.hasApiKey && (!known || editedFrom)
      ? 'Indexing starts automatically after filing, and Claude analyzes the sermon.'
      : 'Indexing starts automatically after filing.',
  );

  let saving = $state(false);
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (dateInput?.validity.badInput) {
      toast.error('The date is incomplete. Finish it first.');
      return;
    }
    if (!form || saving || blocked || inbox.filing) return;
    saving = true;
    try {
      await fileSermon(form);
      onfiled?.();
    } catch (e) {
      toast.error(`Could not file it: ${(e as Error).message}`);
    } finally {
      saving = false;
    }
  }
</script>

<form class="form" onsubmit={save}>
  {#if entry.documents.length > 1}
    <RadioGroup
      legend="Which document is the sermon?"
      value={document ?? undefined}
      options={entry.documents.map((name) => ({ value: name, label: name }))}
      onchange={(value) => (picked = value)}
    />
  {/if}
  {#if error}
    <InlineAlert kind="danger" live title="Couldn’t read this entry">
      {error}
      {#snippet actions()}<Button size="sm" onclick={() => document !== null && load(document)}>Try again</Button>{/snippet}
    </InlineAlert>
  {:else if document === null}
    <p class="note">Choose the sermon first. The other files are kept with it.</p>
  {:else if !ready}
    <div aria-busy="true"><Skeleton lines={4} height="28px" /></div>
  {:else}
    {#if editedFrom}
      <p class="note">Its text is mostly that of “{editedFrom.title ?? editedFrom.document}”, whose document ({editedFrom.document}) is gone. Filing it moves that sermon here, with its summary, topics and edits.{#if archived}{' '}It is archived now, and filing it takes it out of the archive.{/if}</p>
    {:else if known}
      <p class="note">This sermon is in your library already: it keeps its summary, topics and edits.{#if archived}{' '}It is archived now, and filing it takes it out of the archive.{/if}</p>
    {/if}
    <TextField label="Title" bind:value={title} required />
    <div class="row">
      <TextField label="Date" type="date" bind:value={date} bind:input={dateInput} required hint="When it is, or was, preached" />
      <Combobox label="Location" options={locations} bind:value={location} allowCustom placeholder="None" />
    </div>
    {#if date > localToday()}<p class="note">This date is still to come: the sermon shows as planned, and counts as preached from that day.</p>{/if}
    <PlacePicker bind:choice {series} {date} />

    <div class="destination" aria-live="polite">
      {#if missing}
        <p class="note">{missing}.</p>
      {:else if refused}
        <p class="refused">{refused}</p>
      {:else if destination}
        <p class="note">Goes to</p>
        <p class="path">{destination.document}</p>
        {#if form?.part && !destination.numbered}<p class="note">The title starts with a number of its own, so the part number isn’t added.</p>{/if}
        {#if destination.renamed}<p class="note">That name is taken there, so this one gets a number.</p>{/if}
        {#if extras.length}<p class="note">{plural(extras.length, 'other file')} in the folder {extras.length === 1 ? 'goes' : 'go'} with it: {extras.slice(0, 5).join(', ')}{extras.length > 5 ? '…' : ''}</p>{/if}
      {/if}
    </div>

    <div class="actions">
      <Button type="submit" variant="primary" icon={FolderInput} disabled={saving || !destination || !!blocked} title={blocked}>
        {saving ? 'Filing…' : 'File sermon'}
      </Button>
      <span class="note">{blocked ? `${blocked}.` : afterwards}</span>
    </div>
  {/if}
</form>

<style>
  .form {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--space-4);
    padding-top: var(--space-4);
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
    overflow-wrap: anywhere;
  }
  .destination {
    min-height: 40px;
  }
  .path {
    font-family: var(--font-mono);
    font-size: var(--text-12);
    overflow-wrap: anywhere;
  }
  .refused {
    font-size: var(--text-12);
    color: var(--danger-fg);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }
</style>
