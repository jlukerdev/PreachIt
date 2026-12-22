<!--
  The database backups of a library whose files the app manages, and
  Restore a backup. Shows nothing for any other library: it has none.
-->
<script lang="ts">
  import Card from '../components/Card.svelte';
  import Button from '../components/Button.svelte';
  import Select from '../components/Select.svelte';
  import LoadError from '../components/LoadError.svelte';
  import { db } from '../api';
  import { app } from '../stores/app.svelte';
  import { confirm } from '../stores/dialogs.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../stores/indexer.svelte';
  import { toast } from '../stores/toasts.svelte';
  import { formatDateTime } from '../format';
  import type { LibraryBackups } from '../types';

  let { active }: { active: boolean } = $props();

  const REASONS: Record<LibraryBackups['backups'][number]['reason'], string> = {
    daily: 'daily',
    reindex: 'before a full re-index',
    update: 'before every sermon was updated',
    files: 'before files were moved',
    restore: 'before a backup was restored',
  };

  let result = $state<LibraryBackups | null>(null);
  let error = $state<string | null>(null);
  let chosen = $state('');
  let restoring = $state(false);

  async function load() {
    try {
      result = await db.libraryBackups();
      error = null;
      if (!result.backups.some((b) => b.id === chosen)) chosen = result.backups[0]?.id ?? '';
    } catch (e) {
      error = (e as Error).message;
    }
  }

  $effect(() => {
    void app.dataVersion;
    if (active) void load();
  });

  const options = $derived(
    (result?.backups ?? []).map((b) => ({ value: b.id, label: `${formatDateTime(b.createdAt)}, ${REASONS[b.reason]}` })),
  );

  async function restore() {
    const backup = result?.backups.find((b) => b.id === chosen);
    if (!backup) return;
    const when = formatDateTime(backup.createdAt);
    const ok = await confirm({
      title: 'Restore this backup?',
      message: `The library goes back to how it was on ${when}: edits, topics and sermons added since then are lost from it. The library as it is now is kept as a backup first. Your documents aren’t changed; index the library afterwards to pick up any that were added or moved since.`,
      confirmLabel: 'Restore',
      danger: true,
    });
    if (!ok) return;
    restoring = true;
    try {
      const { problems } = await db.restoreBackup(backup.id);
      if (problems.length) toast.warning(`Backup restored, but some files need attention: ${problems.join(' ')}`);
      else toast.success(`Library restored to ${when}`);
    } catch (e) {
      toast.error(`Couldn’t restore the backup: ${(e as Error).message}`);
    } finally {
      restoring = false;
    }
  }
</script>

{#if error}
  <LoadError title="Couldn’t load the backups" message={error} retry={load} />
{:else if result?.available}
  <Card
    title="Backups"
    id="backups"
    description="The library database is backed up once a day when it has changed, and before anything that changes many sermons. The last 10 are kept in the library folder."
  >
    {#if options.length}
      <div class="row">
        <div class="grow">
          <Select label="Backup" {options} value={chosen} onchange={(id) => (chosen = id)} />
        </div>
        <Button
          disabled={restoring || indexer.running}
          title={indexer.running ? EDIT_BLOCKED_REASON : undefined}
          onclick={restore}>{restoring ? 'Restoring…' : 'Restore…'}</Button
        >
      </div>
    {:else}
      <p class="hint">No backups yet: the first is made when the library next changes.</p>
    {/if}
  </Card>
{/if}

<style>
  .row {
    display: flex;
    align-items: flex-end;
    gap: var(--space-2);
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .hint {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
</style>
