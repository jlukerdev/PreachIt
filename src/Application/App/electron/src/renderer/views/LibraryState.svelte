<!--
  Wraps a library view: shows why there is nothing to show (no database
  yet, it needs an upgrade) instead of the content, which renders otherwise.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Database from '@lucide/svelte/icons/database';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import Button from '../lib/components/Button.svelte';
  import Spinner from '../lib/components/Spinner.svelte';
  import { app } from '../lib/stores/app.svelte';
  import { upgradeDatabase, indexer } from '../lib/stores/indexer.svelte';

  let { children }: { children: Snippet } = $props();
</script>

{#if !app.ready}
  <div class="center"><Spinner label="Loading the library" /></div>
{:else if !app.connected}
  <EmptyState icon={Database} title="No library database yet">
    Choose your sermon folder and where the library database lives in Settings, then index your sermons.
    {#snippet actions()}
      <Button href="#/settings">Open Settings</Button>
      <Button href="#/indexing" variant="primary">Go to Indexing</Button>
    {/snippet}
  </EmptyState>
{:else if app.schema?.needsUpgrade}
  <EmptyState icon={Database} title="The library database needs an upgrade">
    This version of Preach It reads a newer database format. Upgrading makes a backup first and takes a few seconds.
    {#snippet actions()}
      <Button variant="primary" disabled={indexer.running} onclick={upgradeDatabase}>Upgrade database</Button>
    {/snippet}
  </EmptyState>
{:else}
  {@render children()}
{/if}

<style>
  .center {
    display: flex;
    justify-content: center;
    padding: var(--space-12);
  }
</style>
