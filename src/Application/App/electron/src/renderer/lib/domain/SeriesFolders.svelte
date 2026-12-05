<!--
  The sermon folder's subfolders as a checklist: a checked folder is a series
  (a .library file is written in it). Changes apply with a button, since
  they write to disk. Used by Settings › Library and the first-run setup.
-->
<script lang="ts">
  import Button from '../components/Button.svelte';
  import InlineAlert from '../components/InlineAlert.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import FolderTreeChecklist from './FolderTreeChecklist.svelte';
  import { bridge } from '../api';
  import { updateConfig } from '../stores/app.svelte';
  import { indexer } from '../stores/indexer.svelte';
  import { toast } from '../stores/toasts.svelte';
  import { markerChanges } from '../folders';
  import type { FolderEntry } from '../types';

  interface Props {
    /** the sermon folder */
    folder: string | undefined;
    /** load only while shown */
    active?: boolean;
    /** what the toast says after Apply */
    appliedMessage?: string;
    /** after markers were written */
    onapplied?: (seriesCount: number) => void;
    /** the list is loaded: how many subfolders and series there are */
    onloaded?: (info: { folders: number; series: number }) => void;
    /** ticked or unticked folders not applied yet (bindable, read-only) */
    changed?: boolean;
  }

  let {
    folder,
    active = true,
    appliedMessage = 'Series folders updated. Index the library to pick up the change.',
    onapplied,
    onloaded,
    changed = $bindable(false),
  }: Props = $props();

  const BUSY = 'Unavailable while the indexer is running';
  const busy = $derived(indexer.running);

  let folders = $state<FolderEntry[]>([]);
  // What is on disk (folders with a .library marker) and what is ticked
  let marked = $state<string[]>([]);
  let checked = $state<Set<string>>(new Set());
  let loaded = $state(false);
  let error = $state<string | null>(null);
  let applying = $state(false);

  // A slower answer for a folder chosen earlier must not replace the current one
  let request = 0;
  async function load(dir: string | undefined) {
    const mine = ++request;
    loaded = false;
    error = null;
    try {
      const list = dir ? await bridge().getSubfolders(dir) : [];
      if (mine !== request) return;
      folders = list;
      marked = folders.filter((f) => f.isLibrary).map((f) => f.path);
      checked = new Set(marked);
      onloaded?.({ folders: folders.length, series: marked.length });
    } catch (e) {
      if (mine !== request) return;
      folders = [];
      error = (e as Error).message;
    } finally {
      if (mine === request) loaded = true;
    }
  }

  let loadedFor: string | null | undefined = undefined;
  $effect(() => {
    const dir = folder;
    if (!active || dir === loadedFor) return;
    loadedFor = dir ?? null;
    void load(dir);
  });

  const pending = $derived(markerChanges(marked, checked));
  $effect(() => {
    changed = pending.toAdd.length + pending.toRemove.length > 0;
  });

  /** Writes the pending markers; false if that failed (the list is reloaded). Setup calls it on Next. */
  export async function apply(): Promise<boolean> {
    if (!pending.toAdd.length && !pending.toRemove.length) return true;
    applying = true;
    try {
      const result = await bridge().updateLibraryMarkers(pending);
      if (!result.success) throw new Error(result.error);
      await updateConfig({ libraryFolders: [...checked] });
      marked = [...checked];
      toast.success(appliedMessage);
      onapplied?.(marked.length);
      return true;
    } catch (e) {
      toast.error(`Couldn’t update the series folders: ${(e as Error).message}`);
      // Some markers may have been written: show what is on disk now
      await load(folder);
      return false;
    } finally {
      applying = false;
    }
  }
</script>

<div class="series-folders" aria-busy={!loaded}>
  {#if !folder}
    <p class="hint">Choose a sermon folder first.</p>
  {:else if !loaded}
    <Skeleton lines={4} height="18px" />
  {:else if error}
    <InlineAlert kind="danger" title="Couldn’t read the sermon folder">
      {error}
      {#snippet actions()}<Button size="sm" onclick={() => load(folder)}>Try again</Button>{/snippet}
    </InlineAlert>
  {:else if folders.length === 0}
    <p class="hint">The sermon folder has no subfolders, so every sermon is indexed from the folder itself.</p>
  {:else}
    <p class="hint">Checked folders are series (a <code>.library</code> file is written in each). Checking a folder checks the folders inside it.</p>
    <FolderTreeChecklist label="Series folders" {folders} {checked} disabled={busy || applying} onchange={(next) => (checked = next)} />
    <div class="actions">
      <Button variant="primary" disabled={!changed || busy || applying} title={busy ? BUSY : undefined} onclick={apply}>
        {applying ? 'Applying…' : 'Apply'}
      </Button>
      <Button variant="ghost" disabled={!changed || applying} onclick={() => (checked = new Set(marked))}>Discard</Button>
      {#if changed}
        <span class="hint">{pending.toAdd.length} to add, {pending.toRemove.length} to remove</span>
      {/if}
    </div>
  {/if}
</div>

<style>
  .series-folders {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .hint {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
</style>
