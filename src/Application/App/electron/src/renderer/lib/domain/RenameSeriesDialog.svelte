<!-- Rename a series of a managed library: its folder has its name, so that is renamed too -->
<script lang="ts">
  import { untrack } from 'svelte';
  import Button from '../components/Button.svelte';
  import Dialog from '../components/Dialog.svelte';
  import TextField from '../components/TextField.svelte';
  import PathChange from './PathChange.svelte';
  import { filesApi } from '../api';
  import { plural } from '../format';
  import { invalidate } from '../stores/app.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../stores/indexer.svelte';
  import { toast } from '../stores/toasts.svelte';
  import type { SeriesRename } from '../types';

  /** folder: its path in the library, whose last part is its name */
  let { open = $bindable(false), seriesId, folder }: { open?: boolean; seriesId: number; folder: string } = $props();

  let name = $state('');
  $effect(() => {
    if (open) name = untrack(() => folder.slice(folder.lastIndexOf('/') + 1));
  });

  let destination = $state<SeriesRename | null>(null);
  let refused = $state<string | null>(null);
  let asked = 0;
  $effect(() => {
    const mine = ++asked;
    const wanted = name.trim();
    destination = null;
    refused = null;
    if (!open || !wanted) return;
    const timer = setTimeout(async () => {
      try {
        const result = await filesApi.renameDestination(seriesId, wanted);
        if (mine === asked) destination = result;
      } catch (e) {
        if (mine === asked) refused = (e as Error).message;
      }
    }, 200);
    return () => clearTimeout(timer);
  });

  let saving = $state(false);
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!destination?.moves || saving || indexer.running) return;
    saving = true;
    try {
      const result = await filesApi.renameSeries(seriesId, name.trim());
      open = false;
      invalidate();
      toast.success(`The series is now called “${result.name}”`);
    } catch (e) {
      toast.error(`Could not rename it: ${(e as Error).message}`);
    } finally {
      saving = false;
    }
  }
</script>

<Dialog bind:open title="Rename series" width="520px">
  <form class="form" id="rename-series" onsubmit={save}>
    <TextField label="Name" bind:value={name} required />
    <div class="destination" aria-live="polite">
      {#if refused}
        <p class="refused">{refused}</p>
      {:else if destination?.moves}
        <PathChange from={destination.from} to={destination.to} />
        {#if destination.sermons}<p class="note">{plural(destination.sermons, 'sermon')} {destination.sermons === 1 ? 'moves' : 'move'} with it, and {destination.sermons === 1 ? 'keeps its' : 'keep their'} details.</p>{/if}
      {/if}
    </div>
  </form>
  {#snippet footer()}
    <Button variant="secondary" onclick={() => (open = false)}>Cancel</Button>
    <Button variant="primary" type="submit" form="rename-series" disabled={!destination?.moves || saving || indexer.running} title={indexer.running ? EDIT_BLOCKED_REASON : undefined}>{saving ? 'Renaming…' : 'Rename'}</Button>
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
