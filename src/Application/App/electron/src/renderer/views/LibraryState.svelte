<!--
  Wraps a library view: shows why there is nothing to show (the app couldn't
  start, no library yet, its folder or database missing, its status
  unreadable, it needs an upgrade)
  instead of the content, which renders otherwise.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Database from '@lucide/svelte/icons/database';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import Button from '../lib/components/Button.svelte';
  import Spinner from '../lib/components/Spinner.svelte';
  import { app, retryDatabase } from '../lib/stores/app.svelte';
  import { upgradeDatabase, indexer } from '../lib/stores/indexer.svelte';
  import { sentence } from '../lib/format';

  let { children }: { children: Snippet } = $props();

  // An older library whose database is open can still be browsed without its folder (LibraryBanner says so)
  const missing = $derived(app.library?.problem && (app.library.kind === 'managed' || !app.connected) ? app.library : null);
</script>

{#if app.initError}
  <div role="alert">
    <EmptyState icon={CircleAlert} title="Preach It couldn’t start">
      {app.initError}
      {#snippet actions()}<Button variant="primary" onclick={() => location.reload()}>Reload</Button>{/snippet}
    </EmptyState>
  </div>
{:else if !app.ready}
  <div class="center"><Spinner label="Loading the library" /></div>
{:else if missing}
  <div role="alert">
    <EmptyState icon={CircleAlert} title={missing.problem === 'folder-missing' ? 'Your library folder isn’t there' : 'Your library’s database isn’t there'}>
      {missing.problem === 'folder-missing' ? missing.folder : app.config?.databaseLocation} can’t be found. If it is synced, for
      example by OneDrive, it may not have arrived yet: Preach It opens it as soon as it does.
      {#snippet actions()}
        <Button variant="primary" onclick={retryDatabase}>Try again</Button>
        <Button href="#/welcome">Choose another library</Button>
      {/snippet}
    </EmptyState>
  </div>
{:else if app.databaseError || (app.connected && !app.schema) || (!app.connected && app.library?.folder)}
  <div role="alert">
    <EmptyState icon={CircleAlert} title="Couldn’t read the library database">
      {sentence(app.databaseError ?? 'Its status couldn’t be read')} If it lives in a synced folder, it may still be syncing.
      {#snippet actions()}
        <Button variant="primary" onclick={retryDatabase}>Try again</Button>
        <Button href="#/settings/library">Open Settings</Button>
      {/snippet}
    </EmptyState>
  </div>
{:else if !app.connected || !app.schema}
  <EmptyState icon={Database} title="No library yet">
    Choose your library folder, or an empty folder for a new library.
    {#snippet actions()}
      <Button href="#/welcome" variant="primary">Set up your library</Button>
      <Button href="#/settings/library">Open Settings</Button>
    {/snippet}
  </EmptyState>
{:else if app.schema.needsUpgrade}
  <EmptyState icon={Database} title="The library database needs an upgrade">
    This version of Preach It reads a newer database format. Upgrading makes a backup first and takes a few seconds.
    {#snippet actions()}
      <Button variant="primary" disabled={indexer.running} onclick={upgradeDatabase}>
        {indexer.upgrading ? 'Upgrading…' : 'Upgrade database'}
      </Button>
    {/snippet}
  </EmptyState>
  {#if indexer.status === 'upgrade-failed'}
    <div class="alert">
      <InlineAlert kind="danger" title="The upgrade failed" live>
        {indexer.failure ? `${indexer.failure}. ` : ''}Nothing was changed: the failed step was rolled back. The log is on the <a href="#/indexing">Indexing page</a>.
      </InlineAlert>
    </div>
  {/if}
{:else}
  {@render children()}
{/if}

<style>
  .center {
    display: flex;
    justify-content: center;
    padding: var(--space-12);
  }
  .alert {
    max-width: 560px;
    margin: 0 auto;
    padding: 0 var(--space-6);
  }
</style>
