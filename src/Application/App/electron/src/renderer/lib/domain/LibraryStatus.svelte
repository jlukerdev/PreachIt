<!--
  Index status on the Overview: when the library was last indexed, and what
  changed in the sermon folder since (new, changed and missing documents,
  found the way the indexer looks: src/main/library-scan.js). Rechecked when
  the data changes; not while the indexer runs.
-->
<script lang="ts">
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import Play from '@lucide/svelte/icons/play';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Button from '../components/Button.svelte';
  import Spinner from '../components/Spinner.svelte';
  import Disclosure from '../components/Disclosure.svelte';
  import InlineAlert from '../components/InlineAlert.svelte';
  import { db } from '../api';
  import { app } from '../stores/app.svelte';
  import { indexer, startIndexing } from '../stores/indexer.svelte';
  import { href } from '../router.svelte';
  import { formatDateTime, plural } from '../format';
  import type { LibraryChanges } from '../types';

  let { active = true }: { active?: boolean } = $props();

  let changes = $state<LibraryChanges | null>(null);
  let checked = $state(false);
  let checking = $state(false);
  let error = $state<string | null>(null);
  let detailsOpen = $state(false);

  let request = 0;
  async function check() {
    const mine = ++request;
    checking = true;
    try {
      const result = await db.libraryChanges();
      if (mine !== request) return;
      changes = result;
      error = null;
    } catch (e) {
      if (mine === request) error = (e as Error).message;
    } finally {
      if (mine === request) {
        checking = false;
        checked = true;
      }
    }
  }

  // Scan when the data or the folder changed since the last scan (main sends
  // db-changed after every indexing run), or on coming back to the Overview a
  // minute or more after it; not while indexing. Each scan stats the whole
  // folder, which on OneDrive can wake placeholder files.
  let scannedKey: string | null = null;
  let scannedAt = 0;
  let wasActive = false;
  $effect(() => {
    const key = `${app.dataVersion}|${app.config?.sermonFolder ?? ''}`;
    const showing = active;
    const cameBack = showing && !wasActive;
    wasActive = showing;
    if (!showing || indexer.running) return;
    if (key === scannedKey && !(cameBack && Date.now() - scannedAt > 60_000)) return;
    scannedKey = key;
    scannedAt = Date.now();
    void check();
  });

  const pending = $derived(changes ? changes.newCount + changes.changedCount + (changes.unanalyzedCount ?? 0) : 0);
  const summary = $derived.by(() => {
    if (!changes) return '';
    const parts = [];
    if (changes.newCount) parts.push(`${plural(changes.newCount, 'new document')}`);
    if (changes.changedCount) parts.push(`${plural(changes.changedCount, 'changed document')}`);
    if (changes.missingCount) parts.push(`${plural(changes.missingCount, 'sermon')} whose document is missing`);
    return parts.join(', ');
  });
  // What a managed library holds that no run reads until it is sorted out
  const leftOut = $derived.by(() => {
    const parts = [];
    if (changes?.needsChoiceCount) parts.push(`${plural(changes.needsChoiceCount, 'folder')} where it isn’t clear which document is the sermon`);
    if (changes?.outsideCount) parts.push(`${plural(changes.outsideCount, 'document')} outside the library’s folders`);
    if (changes?.replacedCount) parts.push(`${plural(changes.replacedCount, 'sermon')} replaced by another in the same folder`);
    return parts.length ? `Needs sorting out: ${parts.join(', ')}.` : '';
  });
  const unanalyzed = $derived(changes?.unanalyzedCount ? `${plural(changes.unanalyzedCount, 'document')} indexed without Claude: the next run analyzes ${changes.unanalyzedCount === 1 ? 'it' : 'them'}.` : '');
</script>

<div class="status">
  <p class="line">
    Last indexed <strong class="tabular">{formatDateTime(app.lastIndexed)}</strong>
    {#if indexer.running}· <a href={href('/indexing')}>indexing now…</a>{/if}
  </p>

  {#if indexer.running}
    <!-- the Indexing page shows the run -->
  {:else if error}
    <InlineAlert kind="danger" title="Couldn’t check the sermon folder">
      {error}
      {#snippet actions()}<Button size="sm" onclick={check}>Try again</Button>{/snippet}
    </InlineAlert>
  {:else if !checked}
    <p class="line subtle"><Spinner size={14} label="Checking the sermon folder" /> Checking the sermon folder…</p>
  {:else if !changes}
    <p class="line subtle">Choose your sermon folder in <a href={href('/settings/library')}>Settings</a> to see what’s new in it.</p>
  {:else if !summary && !unanalyzed && !leftOut}
    <p class="line ok">
      <CircleCheck size={16} aria-hidden="true" />
      Up to date: all {plural(changes.documents, 'document')} in the sermon folder are indexed.
      <Button size="sm" variant="ghost" icon={RefreshCw} iconOnly label="Check again" disabled={checking} onclick={check} />
    </p>
  {:else}
    {#if summary}<p class="line">{summary} since the last run.</p>{/if}
    {#if unanalyzed}<p class="line">{unanalyzed}</p>{/if}
    {#if leftOut}<p class="line">{leftOut}</p>{/if}
    <div class="actions">
      {#if pending}
        <Button variant="primary" size="sm" icon={Play} onclick={() => startIndexing('normal')}>Index now</Button>
      {/if}
      <Button size="sm" variant="ghost" icon={RefreshCw} disabled={checking} onclick={check}>{checking ? 'Checking…' : 'Check again'}</Button>
    </div>
    <Disclosure label="Which documents" bind:open={detailsOpen} level={3}>
      <div class="files">
        {#each [{ title: 'New', files: changes.newFiles, count: changes.newCount }, { title: 'Changed', files: changes.changedFiles, count: changes.changedCount }, { title: 'Not analyzed by Claude yet', files: changes.unanalyzedFiles ?? [], count: changes.unanalyzedCount ?? 0 }, { title: 'Missing', files: changes.missingFiles, count: changes.missingCount }, { title: 'Which document is the sermon?', files: changes.needsChoiceFolders ?? [], count: changes.needsChoiceCount ?? 0 }, { title: 'Outside the library’s folders', files: changes.outsideFiles ?? [], count: changes.outsideCount ?? 0 }, { title: 'Replaced by another sermon in the folder', files: changes.replacedFiles ?? [], count: changes.replacedCount ?? 0 }] as group (group.title)}
          {#if group.count}
            <p class="group-title">{group.title}</p>
            <ul>
              {#each group.files as file (file)}<li class="mono">{file}</li>{/each}
              {#if group.count > group.files.length}<li class="subtle">and {group.count - group.files.length} more</li>{/if}
            </ul>
          {/if}
        {/each}
        {#if changes.needsChoiceCount}
          <p class="subtle small">Give the sermon the same name as its folder. The folder’s other files are then kept with it.</p>
        {/if}
        {#if changes.replacedCount}
          <p class="subtle small">Another document has the folder’s name, so it is the sermon now. Delete the old sermon from the library if you don’t need it; its file stays.</p>
        {/if}
        {#if changes.missingCount}
          <p class="subtle small">A renamed or moved document keeps its sermon at the next run when its contents haven’t changed. Otherwise the old sermon stays until you delete it.</p>
        {/if}
      </div>
    </Disclosure>
  {/if}
</div>

<style>
  .status {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .line {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
    font-size: var(--text-13);
  }
  .ok {
    color: var(--text-secondary);
  }
  .ok :global(svg) {
    color: var(--success-fg);
  }
  .actions {
    display: flex;
    gap: var(--space-2);
  }
  .files {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: var(--space-2) 0;
  }
  .group-title {
    font-size: var(--text-12);
    font-weight: var(--weight-medium);
    color: var(--text-secondary);
    margin-top: var(--space-1);
  }
  ul {
    list-style: none;
  }
  li {
    font-size: var(--text-12);
    overflow-wrap: anywhere;
  }
  .mono {
    font-family: var(--font-mono);
  }
  .small {
    font-size: var(--text-12);
  }
</style>
