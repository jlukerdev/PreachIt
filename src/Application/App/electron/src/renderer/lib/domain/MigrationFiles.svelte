<!--
  The files of an old library that aren't its sermons: which of them go along,
  and with what. The rest stays in the old library.
-->
<script lang="ts">
  import Button from '../components/Button.svelte';
  import Card from '../components/Card.svelte';
  import Combobox from '../components/Combobox.svelte';
  import Dialog from '../components/Dialog.svelte';
  import Disclosure from '../components/Disclosure.svelte';
  import { plural } from '../format';
  import { acceptAll, allToInbox, choiceLabel, fileGroups, nameOf } from '../migration';
  import type { MigrationChanges, MigrationFile, MigrationFileChoice, MigrationPlan } from '../types';

  let { plan, disabled, ondecide }: { plan: MigrationPlan; disabled: boolean; ondecide: (changes: MigrationChanges) => void } = $props();

  const groups = $derived(fileGroups(plan));
  const decide = (file: MigrationFile, choice: MigrationFileChoice | null) => ondecide({ files: { [file.path]: choice } });

  // ---- Choosing what a file goes with
  let assigning = $state<MigrationFile | null>(null);
  let open = $state(false);
  let chosen = $state<string | null>(null);
  const options = $derived([
    ...(assigning?.document ? [] : plan.series.filter((s) => s.to).map((s) => ({ value: `series:${s.folder}`, label: `${s.name} (series, ${s.year})` }))),
    ...plan.sermons.map((s) => ({ value: `sermon:${s.path}`, label: `${s.title || nameOf(s.path)} (${s.year ?? 'no year'})` })),
  ]);
  function assign(file: MigrationFile) {
    assigning = file;
    chosen = null;
    open = true;
  }
  function confirmAssign() {
    if (!assigning || !chosen) return;
    const at = chosen.indexOf(':');
    const key = chosen.slice(at + 1);
    decide(assigning, chosen.startsWith('series:') ? { to: 'series', series: key } : { to: 'sermon', sermon: key });
    open = false;
  }
</script>

{#snippet row(file: MigrationFile, about: string)}
  <li class="file">
    <span class="text">
      <span class="path">{file.path}</span>
      {#if about}<span class="about">{about}</span>{/if}
    </span>
    <span class="buttons">
      {#if file.to}
        {#if file.reason === 'chosen'}<Button size="sm" variant="ghost" {disabled} aria-label={`Undo for ${file.path}`} onclick={() => decide(file, null)}>Undo</Button>
        {:else}<Button size="sm" variant="ghost" {disabled} onclick={() => decide(file, { to: 'none' })} aria-label={`Leave ${file.path}`}>Leave</Button>{/if}
      {:else}
        {#if file.suggestion}
          {@const suggestion = file.suggestion}
          <Button size="sm" {disabled} onclick={() => decide(file, suggestion)} aria-label={`Accept for ${file.path}`}>Accept</Button>
          <Button size="sm" variant="ghost" {disabled} onclick={() => decide(file, { to: 'none' })} aria-label={`Leave ${file.path}`}>Leave</Button>
        {/if}
        <Button size="sm" variant={file.suggestion ? 'ghost' : 'secondary'} {disabled} onclick={() => decide(file, { to: 'inbox' })} aria-label={`Put ${file.path} in the Inbox`}>To the Inbox</Button>
        <Button size="sm" variant="ghost" {disabled} onclick={() => assign(file)} aria-label={`Choose what ${file.path} goes with`}>Choose…</Button>
      {/if}
    </span>
  </li>
{/snippet}

{#if groups.suggested.length}
  <Card title="Files that seem to belong to a sermon" description="They are left behind unless you accept.">
    <ul class="files">
      {#each groups.suggested as file (file.path)}{@render row(file, `With ${choiceLabel(file.suggestion!)}?`)}{/each}
    </ul>
    <div><Button {disabled} onclick={() => ondecide(acceptAll(groups.suggested))}>Accept all {groups.suggested.length}</Button></div>
  </Card>
{/if}

{#if groups.documents.length}
  <Card title="Documents that aren’t in your library" description="Word documents that were never indexed. Put the ones that are sermons in the Inbox, to file them there.">
    <ul class="files">
      {#each groups.documents as file (file.path)}{@render row(file, file.sameAs ? `The same document as the sermon ${file.sameAs}` : '')}{/each}
    </ul>
  </Card>
{/if}

{#if groups.taken.length || groups.left.length}
  <Card title="Other files" description="Put files in the Inbox to sort them out later. The rest stay in the old library only.">
    {#if groups.taken.length}
      <Disclosure label="Going along" meta={String(groups.taken.length)}>
        <ul class="files">{#each groups.taken as file (file.path)}{@render row(file, `To ${file.to}`)}{/each}</ul>
      </Disclosure>
    {/if}
    {#if groups.left.length}
      <Disclosure label="Staying in the old library" meta={plural(groups.left.length, 'file')}>
        <ul class="files">{#each groups.left as file (file.path)}{@render row(file, '')}{/each}</ul>
        {#if groups.left.length > 1}
          <div class="all"><Button {disabled} onclick={() => ondecide(allToInbox(groups.left))}>Put all {groups.left.length} in the Inbox</Button></div>
        {/if}
      </Disclosure>
    {/if}
  </Card>
{/if}

<Dialog bind:open title="What does this file go with?" width="520px">
  {#if assigning}
    <p class="path">{assigning.path}</p>
    <Combobox label={assigning.document ? 'Sermon' : 'Sermon or series'} {options} bind:value={chosen} placeholder="Type to search" />
  {/if}
  {#snippet footer()}
    <Button onclick={() => (open = false)}>Cancel</Button>
    <Button variant="primary" disabled={!chosen} onclick={confirmAssign}>Take it along</Button>
  {/snippet}
</Dialog>

<style>
  .files {
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .file {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .path {
    font-family: var(--font-mono);
    font-size: var(--text-12);
    overflow-wrap: anywhere;
  }
  .about {
    font-size: var(--text-12);
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
  .all {
    margin-top: var(--space-3);
  }
  .buttons {
    display: flex;
    gap: var(--space-1);
  }
</style>
