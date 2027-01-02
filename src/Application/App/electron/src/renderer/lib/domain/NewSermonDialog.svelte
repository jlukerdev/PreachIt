<!-- Start a new sermon: a copy of the template in the Inbox, called what the user says, opened in Word -->
<script lang="ts">
  import { untrack } from 'svelte';
  import Button from '../components/Button.svelte';
  import Dialog from '../components/Dialog.svelte';
  import TextField from '../components/TextField.svelte';
  import { app } from '../stores/app.svelte';
  import { chooseTemplate, inbox, startSermon } from '../stores/inbox.svelte';
  import { toast } from '../stores/toasts.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../stores/indexer.svelte';

  let { open = $bindable(false) }: { open?: boolean } = $props();

  let name = $state('');
  let problem = $state<string | null>(null);
  let saving = $state(false);
  // Counts the openings: a template can take a while to read, and the dialog be closed meanwhile
  let opening = 0;
  $effect(() => {
    if (!open) return;
    opening += 1;
    untrack(() => {
      name = '';
      problem = null;
    });
  });

  const template = $derived(app.config?.sermonTemplate ?? '');
  const ready = $derived(!!name.trim() && !!template && !saving && !inbox.filing && !indexer.running);

  async function choose() {
    try {
      if (await chooseTemplate()) problem = null;
    } catch (e) {
      problem = (e as Error).message;
    }
  }

  async function start(event: SubmitEvent) {
    event.preventDefault();
    if (!ready) return;
    const mine = opening;
    const here = () => open && mine === opening;
    saving = true;
    problem = null;
    try {
      await startSermon(name.trim());
      if (here()) open = false;
    } catch (e) {
      if (here()) problem = (e as Error).message;
      else toast.error(`Could not start the sermon: ${(e as Error).message}`);
    } finally {
      saving = false;
    }
  }
</script>

<Dialog bind:open title="New Sermon" width="520px">
  <form class="form" id="new-sermon" onsubmit={start}>
    <TextField label="Sermon name" bind:value={name} hint="The document is called this. You can change the title when you file it." required />
    <div class="template">
      <p>
        {#if template}
          Template: <span class="file" title={template}>{template.split(/[\\/]/).at(-1)}</span>
        {:else}
          Choose the Word document or template that new sermons start from. You only do this once.
        {/if}
      </p>
      <Button size="sm" onclick={choose}>{template ? 'Change…' : 'Choose template…'}</Button>
    </div>
    <p class="problem" aria-live="polite">{problem ?? ''}</p>
  </form>
  {#snippet footer()}
    <Button variant="secondary" onclick={() => (open = false)}>Cancel</Button>
    <Button variant="primary" type="submit" form="new-sermon" disabled={!ready} title={indexer.running ? EDIT_BLOCKED_REASON : undefined}>{saving ? 'Creating…' : 'Create and open'}</Button>
  {/snippet}
</Dialog>

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .template {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  .file {
    color: var(--text-primary);
    overflow-wrap: anywhere;
  }
  .problem {
    font-size: var(--text-12);
    color: var(--danger-fg);
    overflow-wrap: anywhere;
  }
  .problem:empty {
    display: none;
  }
</style>
