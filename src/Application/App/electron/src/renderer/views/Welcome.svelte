<!--
  First-run setup (#/welcome), shown instead of the app shell: open the
  library in a folder, or make a new one in an empty folder, then say whether
  Claude analyzes sermons. Finishing or skipping sets `setupComplete`, after
  which the app opens normally.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import FolderOpen from '@lucide/svelte/icons/folder-open';
  import Check from '@lucide/svelte/icons/check';
  import Button from '../lib/components/Button.svelte';
  import Switch from '../lib/components/Switch.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import ApiKeyField from '../lib/domain/ApiKeyField.svelte';
  import { app, updateConfig } from '../lib/stores/app.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../lib/stores/indexer.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { navigate } from '../lib/router.svelte';
  import { chooseLibraryFolder, type ChosenLibrary } from '../lib/library-folder';
  import { plural } from '../lib/format';
  import { migration, organizeFolder } from '../lib/stores/migration.svelte';

  type Step = 1 | 2;
  const STEPS: Array<{ step: Step; label: string }> = [
    { step: 1, label: 'Library folder' },
    { step: 2, label: 'Claude' },
  ];
  let step = $state<Step>(1);
  let heading = $state<HTMLElement | null>(null);
  const config = $derived(app.config);

  // ---- Step 1: the library folder
  let choosing = $state(false);
  let chosen = $state<ChosenLibrary | null>(null);

  async function choose() {
    choosing = true;
    chosen = null;
    try {
      chosen = await chooseLibraryFolder();
    } finally {
      choosing = false;
    }
    if (!chosen || chosen.kind === 'refused') return;
    step = 2;
    await tick();
    heading?.focus();
  }

  // ---- Step 2: Claude
  // From the config, which may load after the page mounts
  let claudeOn = $state(false);
  $effect(() => {
    claudeOn = config?.enableClaudeIntegration ?? false;
  });

  async function setClaude(on: boolean) {
    try {
      await updateConfig({ enableClaudeIntegration: on });
    } catch (e) {
      claudeOn = !on;
      toast.error(`Couldn’t save: ${(e as Error).message}`);
    }
  }

  async function finish(target = '/overview') {
    try {
      await updateConfig({ setupComplete: true });
    } catch {
      // not fatal: setup is offered again next time
    }
    void navigate(target, { replace: true });
  }
</script>

<div class="welcome">
  <main class="panel" aria-labelledby="welcome-title">
    <header class="head">
      <p class="brand">Preach It</p>
      <h1 id="welcome-title">Set up your sermon library</h1>
      <ol class="steps" aria-label="Setup steps">
        {#each STEPS as s (s.step)}
          <li class:done={s.step < step} class:current={s.step === step} aria-current={s.step === step ? 'step' : undefined}>
            <span class="dot" aria-hidden="true">{#if s.step < step}<Check size={12} />{:else}{s.step}{/if}</span>
            {s.label}
          </li>
        {/each}
      </ol>
    </header>

    {#if step === 1}
      <section class="step" aria-labelledby="step-1">
        <h2 id="step-1" tabindex="-1" bind:this={heading}>Where is your library?</h2>
        <p class="lead">
          Your library is one folder. It holds your sermon documents and everything Preach It knows about them. Choose the
          folder of a library you already have, an empty folder to start a new one, or a folder of sermons to copy into a new library.
        </p>
        <p class="hint">In a synced folder such as OneDrive, you can open the same library on another computer.</p>
        {#if chosen?.kind === 'refused'}
          <InlineAlert kind="warning" live title={chosen.title}>
            {chosen.message}
            {#snippet actions()}
              {#if chosen?.kind === 'refused' && chosen.organize}
                {@const folder = chosen.organize}
                <Button size="sm" disabled={migration.starting} onclick={() => organizeFolder(folder)}>{migration.starting ? 'Looking at it…' : 'Copy into a new library…'}</Button>
              {/if}
            {/snippet}
          </InlineAlert>
        {/if}
        {#if migration.status && migration.status.step !== 'done'}
          <InlineAlert kind="info" title="A library is being reorganized">
            {migration.status.folder}
            {#snippet actions()}<Button size="sm" href="#/organize">Continue</Button>{/snippet}
          </InlineAlert>
        {/if}
        <footer class="actions">
          <Button variant="ghost" disabled={choosing} onclick={() => finish()}>Skip setup</Button>
          <span class="grow"></span>
          <Button variant="primary" icon={FolderOpen} disabled={choosing || indexer.running} title={indexer.running ? EDIT_BLOCKED_REASON : undefined} onclick={choose}>
            Choose folder…
          </Button>
        </footer>
      </section>
    {:else}
      <section class="step" aria-labelledby="step-2">
        <h2 id="step-2" tabindex="-1" bind:this={heading}>
          {chosen?.kind === 'opened' ? 'Your library is open' : 'Your library is ready'}
        </h2>
        <p class="lead">
          {#if chosen?.kind === 'opened'}
            It has {plural(chosen.sermons, 'sermon')}.
          {:else}
            It has an Inbox folder, where new sermons go.
          {/if}
          Claude can analyze sermons as they are added.
        </p>
        <Switch
          label="Analyze sermons with Claude"
          description="Adds a summary, topics, the main texts and application points. One API call per new or changed document, billed to your Anthropic API key. You can turn it on later with Enable Claude integration in Settings › AI."
          bind:checked={claudeOn}
          onchange={setClaude}
        />
        {#if claudeOn}
          <ApiKeyField />
        {/if}
        <footer class="actions">
          <span class="grow"></span>
          <Button variant="primary" disabled={claudeOn && !config?.hasApiKey} title={claudeOn && !config?.hasApiKey ? 'Save an API key, or turn Claude off' : undefined} onclick={() => finish()}>
            Go to Overview
          </Button>
        </footer>
      </section>
    {/if}
  </main>
</div>

<style>
  .welcome {
    height: 100%;
    overflow-y: auto;
    background: var(--bg-app);
    display: flex;
    justify-content: center;
    padding: var(--space-12) var(--space-6);
  }
  .panel {
    width: 100%;
    max-width: 640px;
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }
  .brand {
    font-size: var(--text-13);
    font-weight: var(--weight-semibold);
    color: var(--accent-fg);
  }
  h1 {
    font-size: var(--text-28);
    font-weight: var(--weight-semibold);
    margin: var(--space-1) 0 var(--space-4);
  }
  .steps {
    list-style: none;
    display: flex;
    gap: var(--space-6);
    font-size: var(--text-13);
    color: var(--text-tertiary);
  }
  .steps li {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .steps .current {
    color: var(--text-primary);
    font-weight: var(--weight-medium);
  }
  .steps .done {
    color: var(--text-secondary);
  }
  .dot {
    display: inline-grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: var(--radius-full);
    border: 1px solid var(--border-strong);
    font-size: var(--text-11);
  }
  .current .dot {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--text-on-accent);
  }
  .step {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    padding: var(--space-6);
    background: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
  }
  h2 {
    font-size: var(--text-18);
    font-weight: var(--weight-semibold);
  }
  h2:focus {
    outline: none;
  }
  .lead {
    font-size: var(--text-14);
    color: var(--text-secondary);
    line-height: 1.5;
  }
  .hint {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding-top: var(--space-2);
  }
  .grow {
    flex: 1;
  }
</style>
