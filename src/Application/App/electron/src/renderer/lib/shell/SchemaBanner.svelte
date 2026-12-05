<!-- The open database's state, above every view: upgrade needed/failed, too new, upgrading. -->
<script lang="ts">
  import InlineAlert from '../components/InlineAlert.svelte';
  import Button from '../components/Button.svelte';
  import { app } from '../stores/app.svelte';
  import { indexer, upgradeDatabase } from '../stores/indexer.svelte';
  import { href } from '../router.svelte';

  const schema = $derived(app.schema);
</script>

{#if indexer.upgrading}
  <div class="banner">
    <InlineAlert kind="info" live title="Upgrading the library database…">
      A backup is made first. <a href={href('/indexing')}>Show progress</a>
    </InlineAlert>
  </div>
{:else if schema?.newerThanApp}
  <div class="banner">
    <InlineAlert kind="warning" live title="This database is from a newer Preach It">
      It is version {schema.version}; this app reads up to version {schema.required}. Indexing is unavailable and some
      views may not work until you update the app.
    </InlineAlert>
  </div>
{:else if schema?.needsUpgrade}
  <div class="banner">
    <InlineAlert
      kind={indexer.status === 'upgrade-failed' ? 'danger' : 'warning'}
      live
      title={indexer.status === 'upgrade-failed' ? 'The database upgrade failed' : 'Your library database needs an upgrade'}
    >
      {#if indexer.status === 'upgrade-failed'}
        {indexer.failure ?? 'Unknown error'}; the failed step was rolled back. <a href={href('/indexing')}>See the log</a>.
      {:else}
        Version {schema.version} → {schema.required}. A backup of the database is made first; it takes a few seconds.
      {/if}
      {#snippet actions()}
        <Button variant="primary" size="sm" disabled={indexer.running} onclick={upgradeDatabase}>Upgrade database</Button>
      {/snippet}
    </InlineAlert>
  </div>
{/if}

<style>
  .banner {
    padding: var(--space-3) var(--space-6) 0;
  }
</style>
