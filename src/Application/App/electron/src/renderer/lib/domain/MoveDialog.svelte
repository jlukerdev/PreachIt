<!--
  Move or rename a filed sermon: its title, date and series, and with them
  where its document is. Shows the old and the new path; nothing moves until
  the user says so.
-->
<script lang="ts">
  import Button from '../components/Button.svelte';
  import Dialog from '../components/Dialog.svelte';
  import InlineAlert from '../components/InlineAlert.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import TextField from '../components/TextField.svelte';
  import PlacePicker from './PlacePicker.svelte';
  import PathChange from './PathChange.svelte';
  import { filesApi } from '../api';
  import { plural } from '../format';
  import { placeIn, placeMissing, placeRequest } from '../place';
  import { invalidate } from '../stores/app.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../stores/indexer.svelte';
  import { toast } from '../stores/toasts.svelte';
  import type { MoveDestination, MoveForm, MoveRequest } from '../types';

  let { open = $bindable(false), sermonId }: { open?: boolean; sermonId: number } = $props();

  let form = $state<MoveForm | null>(null);
  let error = $state<string | null>(null);
  let title = $state('');
  let date = $state('');
  let choice = $state(placeIn(null, []));
  let dateInput = $state<HTMLInputElement | null>(null);

  let request = 0;
  $effect(() => {
    if (!open) return;
    const mine = ++request;
    form = null;
    error = null;
    filesApi.moveForm(sermonId)
      .then((result) => {
        if (mine !== request) return;
        title = result.title;
        date = result.date ?? '';
        choice = placeIn(result.seriesId, result.series);
        form = result;
      })
      .catch((e: Error) => {
        if (mine === request) error = e.message;
      });
  });

  const missing = $derived(!title.trim() ? 'Enter a title' : placeMissing(choice, form?.series ?? []));
  const wanted = $derived.by((): MoveRequest | null =>
    !open || !form || missing ? null : { id: sermonId, title: title.trim(), date, ...placeRequest(choice, form.series) });

  let destination = $state<MoveDestination | null>(null);
  let refused = $state<string | null>(null);
  let asked = 0;
  $effect(() => {
    const mine = ++asked;
    const asking = wanted;
    destination = null;
    refused = null;
    if (!asking) return;
    const timer = setTimeout(async () => {
      try {
        const result = await filesApi.moveDestination(asking);
        if (mine === asked) destination = result;
      } catch (e) {
        if (mine === asked) refused = (e as Error).message;
      }
    }, 200);
    return () => clearTimeout(timer);
  });

  const changed = $derived(!!destination && !!form && (destination.moves || title.trim() !== form.title || date !== (form.date ?? '')));

  let saving = $state(false);
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (dateInput?.validity.badInput) {
      toast.error('The date is incomplete. Finish it or clear it.');
      return;
    }
    if (!wanted || !changed || saving || indexer.running) return;
    const moves = destination?.moves;
    saving = true;
    try {
      const { document } = await filesApi.moveSermon(wanted);
      open = false;
      invalidate();
      toast.success(moves ? `Moved to ${document}` : 'Changes saved');
    } catch (e) {
      toast.error(`Could not move it: ${(e as Error).message}`);
    } finally {
      saving = false;
    }
  }
</script>

<Dialog bind:open title="Move or rename" width="560px">
  {#if error}
    <InlineAlert kind="danger" title="This sermon can’t be moved">{error}</InlineAlert>
  {:else if !form}
    <div aria-busy="true"><Skeleton lines={4} height="28px" /></div>
  {:else}
    <form class="form" id="move-sermon" onsubmit={save}>
      <TextField label="Title" bind:value={title} required />
      <TextField label="Date" type="date" bind:value={date} bind:input={dateInput} hint="A standalone sermon goes in the folder of its year. With no date it stays in the year it is in" />
      <PlacePicker bind:choice series={form.series} {date} />
      <div class="destination" aria-live="polite">
        {#if missing}
          <p class="note">{missing}.</p>
        {:else if refused}
          <p class="refused">{refused}</p>
        {:else if destination && !destination.moves}
          <p class="note">The document stays where it is: {destination.from}</p>
        {:else if destination}
          <PathChange from={destination.from} to={destination.document} />
          {#if wanted?.part && !destination.numbered}<p class="note">The title starts with a number of its own, so the part number isn’t added.</p>{/if}
          {#if destination.renamed}<p class="note">That name is taken there, so this one gets a number.</p>{/if}
          {#if destination.extras}<p class="note">{plural(destination.extras, 'other file')} {destination.extras === 1 ? 'goes' : 'go'} with it.</p>{/if}
        {/if}
      </div>
    </form>
  {/if}
  {#snippet footer()}
    <Button variant="secondary" onclick={() => (open = false)}>Cancel</Button>
    <Button variant="primary" type="submit" form="move-sermon" disabled={!changed || saving || indexer.running} title={indexer.running ? EDIT_BLOCKED_REASON : undefined}>
      {saving ? 'Moving…' : destination && !destination.moves ? 'Save' : 'Move'}
    </Button>
  {/snippet}
</Dialog>

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .destination {
    min-height: 60px;
  }
  .note,
  .refused {
    font-size: var(--text-12);
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
  .refused {
    color: var(--danger-fg);
  }
</style>
