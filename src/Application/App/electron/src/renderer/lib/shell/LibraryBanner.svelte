<!--
  Above every view: the sermon folder of an older library is missing, or the
  library has the older structure (until dismissed on this computer). A
  managed library that is missing is shown by LibraryState instead.
-->
<script lang="ts">
  import InlineAlert from '../components/InlineAlert.svelte';
  import Button from '../components/Button.svelte';
  import { app } from '../stores/app.svelte';
  import { href } from '../router.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../stores/indexer.svelte';
  import { migration, organizeFolder } from '../stores/migration.svelte';

  const DISMISSED = 'preachit.oldLibraryNoticeDismissed';
  let dismissed = $state(localStorage.getItem(DISMISSED) === '1');
  function dismiss() {
    dismissed = true;
    localStorage.setItem(DISMISSED, '1');
  }

  const organizing = $derived(!!migration.status && migration.status.step !== 'done');

  const old = $derived(app.connected && app.library?.kind === 'old' ? app.library : null);
</script>

{#if old?.problem === 'folder-missing'}
  <div class="banner">
    <InlineAlert kind="warning" live title="Your sermon folder isn’t there">
      {old.folder} can’t be found, so documents can’t be opened or indexed. If it is synced or on another disk, it may not be ready yet.
      {#snippet actions()}<Button size="sm" href={href('/settings/library')}>Open Settings</Button>{/snippet}
    </InlineAlert>
  </div>
{:else if old && organizing}
  <div class="banner">
    <InlineAlert kind="info" title="This library is being reorganized">
      {migration.status?.running === 'copy' ? 'Its files are being copied. Until that is done, it can’t be edited or indexed.' : 'It isn’t finished yet. This library stays as it is.'}
      {#snippet actions()}<Button size="sm" href="#/organize">Continue</Button>{/snippet}
    </InlineAlert>
  </div>
{:else if old && !dismissed}
  <div class="banner">
    <InlineAlert kind="info" title="This library has the older structure">
      You can browse, search and index it as before. The Inbox, where Preach It files new sermons for you, needs a library in the new structure. Preach It can copy this one into it.
      {#snippet actions()}
        <Button size="sm" disabled={indexer.running || migration.starting} title={indexer.running ? EDIT_BLOCKED_REASON : undefined} onclick={() => organizeFolder()}>Reorganize library…</Button>
        <Button size="sm" variant="ghost" onclick={dismiss}>Dismiss</Button>
      {/snippet}
    </InlineAlert>
  </div>
{/if}

<style>
  .banner {
    padding: var(--space-3) var(--space-6) 0;
  }
</style>
