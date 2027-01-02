<!--
  Inbox (#/inbox): the sermons waiting in the library's Inbox folder, and
  starting a new one there from the template. Each
  opens a form that files it into the library; nothing is filed by itself.
  What isn't to be a sermon can be set aside, in a folder that isn't indexed.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import FilePlus from '@lucide/svelte/icons/file-plus';
  import FileIcon from '@lucide/svelte/icons/file';
  import FileText from '@lucide/svelte/icons/file-text';
  import Folder from '@lucide/svelte/icons/folder';
  import FolderOpen from '@lucide/svelte/icons/folder-open';
  import InboxIcon from '@lucide/svelte/icons/inbox';
  import TopBar from '../lib/shell/TopBar.svelte';
  import Button from '../lib/components/Button.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import LoadError from '../lib/components/LoadError.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import InboxForm from '../lib/domain/InboxForm.svelte';
  import NewSermonDialog from '../lib/domain/NewSermonDialog.svelte';
  import LibraryState from './LibraryState.svelte';
  import { inboxApi } from '../lib/api';
  import { app } from '../lib/stores/app.svelte';
  import { inbox, refreshInbox, setAside } from '../lib/stores/inbox.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../lib/stores/indexer.svelte';
  import { hasInbox } from '../lib/nav';
  import { plural } from '../lib/format';
  import type { InboxEntry } from '../lib/types';

  let { active }: { active: boolean } = $props();

  let starting = $state(false);

  // Files can arrive at any time while the page is open
  const CHECK_MS = 10_000;
  $effect(() => {
    if (!active) return;
    void refreshInbox();
    const timer = setInterval(() => void refreshInbox(), CHECK_MS);
    return () => clearInterval(timer);
  });

  let openId = $state<string | null>(null);
  // Forms opened so far stay mounted, so what was typed is there on coming back to one
  let opened = $state<Record<string, boolean>>({});

  function toggle(entry: InboxEntry) {
    openId = openId === entry.id ? null : entry.id;
    if (openId) opened[openId] = true;
  }

  const canFile = (entry: InboxEntry) => entry.problem === null || entry.problem === 'open';
  const PROBLEMS: Record<Exclude<InboxEntry['problem'], null>, string> = {
    'not-a-sermon': 'Not a sermon document. To keep it with a sermon, put both in one folder here. Otherwise, set it aside.',
    'no-document': 'There is no sermon document in this folder. Add it, and the other files are kept with it. Otherwise, set it aside.',
    syncing: 'Hasn’t finished syncing or downloading. It can be filed when it has.',
    unreadable: 'Can’t be read. Check that you have permission to open it.',
    open: 'Open in Word. Close it to file it.',
  };
  function about(entry: InboxEntry): string {
    if (entry.problem) return PROBLEMS[entry.problem];
    if (entry.sermon === null) return `${plural(entry.documents.length, 'document')}: choose which is the sermon`;
    const others = entry.files.length - 1;
    return others ? `With ${plural(others, 'other file')}` : '';
  }

  // The entry with the focus has gone: on to the next one, or the heading
  async function filed(entry: InboxEntry, index: number) {
    delete opened[entry.id];
    if (openId === entry.id) openId = null;
    await tick();
    const next = document.querySelectorAll('[data-inbox-entry]')[index]?.querySelector('button');
    const heading = document.querySelector<HTMLElement>('[data-view="inbox"] h1');
    if (heading) heading.tabIndex = -1;
    (next ?? heading)?.focus();
  }

  // Part of one that is still arriving would be left behind
  const canSetAside = (entry: InboxEntry) => entry.problem !== 'syncing' && entry.problem !== 'unreadable';
  const asideBlocked = (entry: InboxEntry) => (indexer.running ? EDIT_BLOCKED_REASON : entry.problem === 'open' ? 'Close the document in Word first' : undefined);
  async function aside(entry: InboxEntry, index: number) {
    if (inbox.filing) return;
    try {
      await setAside(entry);
      await filed(entry, index);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function show(which: 'inbox' | 'aside') {
    try {
      await inboxApi.show(which);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
</script>

<div class="view">
  <TopBar title="Inbox" subtitle={inbox.loaded ? `${inbox.entries.length} waiting` : undefined}>
    {#snippet lead()}
      {#if hasInbox(app.library)}
        <Button variant="primary" icon={FilePlus} disabled={!!app.library?.problem} onclick={() => (starting = true)}>New Sermon</Button>
      {/if}
    {/snippet}
    {#snippet actions()}
      {#if hasInbox(app.library)}
        <Button icon={FolderOpen} onclick={() => show('inbox')}>Open Inbox folder</Button>
        {#if inbox.aside}<Button variant="ghost" icon={FolderOpen} onclick={() => show('aside')}>Open Set Aside folder</Button>{/if}
      {/if}
    {/snippet}
  </TopBar>
  <LibraryState>
    <div class="scroll">
      {#if !hasInbox(app.library)}
        <EmptyState icon={InboxIcon} title="This library has no Inbox">
          The Inbox needs a library in the new structure, where Preach It keeps the files in order. This one has the older structure.
        </EmptyState>
      {:else}
        {#if inbox.waiting.length && inbox.waitingIn === app.library?.folder}
          <InlineAlert live title={`${plural(inbox.waiting.length, 'filed sermon')} waiting to be indexed`}>
            {indexer.running ? 'Indexing starts automatically when the current run finishes.' : 'Indexing starts automatically in a few seconds.'}
          </InlineAlert>
        {:else if indexer.running && indexer.filed}
          <InlineAlert live title={`Indexing ${plural(indexer.filed, 'filed sermon')}…`}>
            You can keep working. The <a href="#/indexing">Indexing page</a> shows the progress.
          </InlineAlert>
        {/if}
        {#if inbox.error}<LoadError title="Couldn’t read the Inbox" message={inbox.error} stale={inbox.loaded} />{/if}
        {#if !inbox.loaded && !inbox.error}
          <div aria-busy="true"><Skeleton lines={4} height="40px" /></div>
        {:else if inbox.loaded && !inbox.entries.length}
          <EmptyState icon={InboxIcon} title="Nothing to file">
            Start a new sermon, or put a sermon’s Word document in the Inbox folder, or a folder with the document and the files that go with it.
          </EmptyState>
        {:else}
          <ul class="entries">
            {#each inbox.entries as entry, index (entry.id)}
              {@const open = openId === entry.id && canFile(entry)}
              {@const Icon = entry.folder ? Folder : entry.documents.length ? FileText : FileIcon}
              <li class="entry" data-inbox-entry>
                <div class="row">
                  {#if canFile(entry)}
                    <button type="button" class="head" aria-expanded={open} onclick={() => toggle(entry)}>
                      <Icon size={18} aria-hidden="true" />
                      <span class="text"><span class="name">{entry.name}</span>{#if about(entry)}<span class="about">{about(entry)}</span>{/if}</span>
                      {#if open}<ChevronDown size={16} aria-hidden="true" />{:else}<ChevronRight size={16} aria-hidden="true" />{/if}
                    </button>
                  {:else}
                    <div class="head">
                      <Icon size={18} aria-hidden="true" />
                      <span class="text"><span class="name">{entry.name}</span><span class="about">{about(entry)}</span></span>
                    </div>
                  {/if}
                  {#if canSetAside(entry)}
                    <Button size="sm" variant="ghost" aria-label={`Set aside ${entry.name}`} disabled={!!asideBlocked(entry) || inbox.filing}
                      title={asideBlocked(entry) ?? 'Move it to the Set Aside folder, which isn’t indexed'} onclick={() => aside(entry, index)}>Set aside</Button>
                  {/if}
                </div>
                {#if opened[entry.id] && canFile(entry)}
                  <div class="body" hidden={!open}><InboxForm {entry} onfiled={() => filed(entry, index)} /></div>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
    </div>
  </LibraryState>
</div>
<NewSermonDialog bind:open={starting} />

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
  .entries {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .entry {
    background: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
  }
  .row {
    display: flex;
    align-items: center;
    padding-right: var(--space-3);
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    flex: 1;
    min-width: 0;
    padding: var(--space-3) var(--space-4);
    border: none;
    border-radius: var(--radius-lg);
    background: none;
    color: var(--text-secondary);
    text-align: left;
  }
  button.head:hover {
    background: var(--bg-hover);
  }
  .head :global(svg) {
    flex-shrink: 0;
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .name {
    color: var(--text-primary);
    font-size: var(--text-14);
    font-weight: var(--weight-medium);
    overflow-wrap: anywhere;
  }
  .about {
    font-size: var(--text-12);
  }
  .body {
    margin: 0 var(--space-4);
    padding-bottom: var(--space-4);
    border-top: 1px solid var(--border-subtle);
  }
  .body[hidden] {
    display: none;
  }
</style>
