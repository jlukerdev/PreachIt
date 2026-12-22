<!--
  The other files kept with a sermon (slides, handouts) or with a series, read
  from the folder each time. Shows nothing for a library whose files the app
  doesn't keep, or for a series without any.
-->
<script lang="ts">
  import FolderOpen from '@lucide/svelte/icons/folder-open';
  import Plus from '@lucide/svelte/icons/plus';
  import Button from '../components/Button.svelte';
  import { filesApi } from '../api';
  import { hasInbox } from '../nav';
  import { formatSize, plural, revealLabel } from '../format';
  import { app, invalidate } from '../stores/app.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../stores/indexer.svelte';
  import { toast } from '../stores/toasts.svelte';
  import type { ExtraFiles, ExtrasOf } from '../types';

  /** blocked: why files can't be added just now */
  let { of: kind, id, blocked }: { of: ExtrasOf; id: number; blocked?: string } = $props();
  const reason = $derived(indexer.running ? EDIT_BLOCKED_REASON : blocked);

  let found = $state<ExtraFiles | null>(null);
  let error = $state<string | null>(null);
  let foundFor = '';
  let request = 0;

  async function load() {
    const mine = ++request;
    const key = `${kind} ${id}`;
    if (key !== foundFor) found = null;
    foundFor = key;
    try {
      const result = await filesApi.list(kind, id);
      if (mine !== request) return;
      found = result;
      error = null;
    } catch (e) {
      if (mine === request) error = (e as Error).message;
    }
  }
  $effect(() => {
    void [kind, id, app.dataVersion];
    if (hasInbox(app.library)) void load();
    else found = null;
  });

  async function act(action: Promise<unknown>, what: string) {
    try {
      await action;
    } catch (e) {
      toast.error(`Could not ${what}: ${(e as Error).message}`);
      void load();
    }
  }

  let adding = $state(false);
  async function add() {
    if (adding) return;
    adding = true;
    try {
      const result = await filesApi.addToSermon(id);
      if (!result) return;
      invalidate();
      toast.success(`Added ${plural(result.added, 'file')} to the sermon’s folder`);
    } catch (e) {
      toast.error(`Could not add the file: ${(e as Error).message}`);
    } finally {
      adding = false;
    }
  }
</script>

<svelte:window onfocus={() => found && load()} />

{#if error}
  <section><h3>Files</h3><p class="note">Couldn’t read the folder: {error}</p></section>
{:else if found?.available && (found.files.length || kind === 'sermon')}
  <section aria-label="Other files">
    <div class="head">
      <h3>{kind === 'series' ? 'Files for the series' : 'Other files'}</h3>
      {#if found.canAdd}
        <Button variant="ghost" size="sm" icon={Plus} disabled={adding || !!reason} title={reason ?? 'Copies files into the sermon’s folder'} onclick={add}>Add files…</Button>
      {/if}
    </div>
    {#if found.files.length}
      <ul>
        {#each found.files as file (file.name)}
          <li>
            <button type="button" class="file" title="Open {file.name}" onclick={() => act(filesApi.open(kind, id, file.name), 'open the file')}>{file.name}</button>
            <span class="size tabular">{formatSize(file.size)}</span>
            <Button variant="ghost" size="sm" icon={FolderOpen} iconOnly label="{revealLabel(app.info?.platform)}: {file.name}" onclick={() => act(filesApi.reveal(kind, id, file.name), 'show the file')} />
          </li>
        {/each}
      </ul>
    {:else}
      <p class="note">None. Slides, handouts and notes can be kept with the sermon.</p>
    {/if}
  </section>
{/if}

<style>
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
  }
  h3 {
    font-size: var(--text-12);
    color: var(--text-tertiary);
    font-weight: var(--weight-semibold);
  }
  ul {
    list-style: none;
  }
  li {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .file {
    flex: 1;
    min-width: 0;
    padding: var(--space-1) 0;
    border: none;
    background: none;
    color: var(--text-primary);
    font-size: var(--text-13);
    text-align: left;
    overflow-wrap: anywhere;
  }
  .file:hover {
    text-decoration: underline;
  }
  .size,
  .note {
    font-size: var(--text-12);
    color: var(--text-secondary);
  }
</style>
