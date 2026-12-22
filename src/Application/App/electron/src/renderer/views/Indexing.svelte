<!--
  Indexing: run the indexer in one of its modes, watch progress and the log,
  stop it. The run itself lives in stores/indexer.svelte.ts.
-->
<script lang="ts">
  import Play from '@lucide/svelte/icons/play';
  import Square from '@lucide/svelte/icons/square';
  import TopBar from '../lib/shell/TopBar.svelte';
  import Card from '../lib/components/Card.svelte';
  import Button from '../lib/components/Button.svelte';
  import RadioGroup from '../lib/components/RadioGroup.svelte';
  import ProgressBar from '../lib/components/ProgressBar.svelte';
  import Badge from '../lib/components/Badge.svelte';
  import Disclosure from '../lib/components/Disclosure.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import LogConsole from '../lib/domain/LogConsole.svelte';
  import { app } from '../lib/stores/app.svelte';
  import { indexer, INDEX_MODES, startIndexing, stopIndexing, type IndexMode, type RunStatus } from '../lib/stores/indexer.svelte';
  import { describeSummary } from '../lib/indexer-output';
  import { formatDateTime } from '../lib/format';
  import { href } from '../lib/router.svelte';

  const COMMON_MODES = INDEX_MODES.filter((m) => !m.advanced);
  // A managed library's layout is fixed: there is none to apply again
  const advancedModes = $derived(INDEX_MODES.filter((m) => m.advanced && (!m.olderOnly || app.library?.kind === 'old')));
  const isAdvanced = (value: IndexMode) => advancedModes.some((m) => m.value === value);

  let mode = $state<IndexMode>(indexer.mode);
  // The last run's mode may not be there for the library that is open now
  $effect(() => {
    if (!COMMON_MODES.some((m) => m.value === mode) && !isAdvanced(mode)) mode = 'normal';
  });
  let logOpen = $state(false);
  // Open from the start when the chosen mode is an advanced one (the last run's, say)
  let advancedOpen = $state(isAdvanced(indexer.mode));

  // Show the log as soon as a run starts or fails
  $effect(() => {
    if (indexer.running || indexer.status === 'failed' || indexer.status === 'upgrade-failed') logOpen = true;
  });

  const STATUS: Record<RunStatus, { label: string; kind: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' }> = {
    idle: { label: 'Ready', kind: 'neutral' },
    running: { label: 'Indexing', kind: 'accent' },
    complete: { label: 'Complete', kind: 'success' },
    failed: { label: 'Failed', kind: 'danger' },
    stopped: { label: 'Stopped', kind: 'warning' },
    upgrading: { label: 'Upgrading database', kind: 'accent' },
    upgraded: { label: 'Database upgraded', kind: 'success' },
    'upgrade-failed': { label: 'Upgrade failed', kind: 'danger' },
  };

  const config = $derived(app.config);
  const claudeOn = $derived(!!config?.enableClaudeIntegration);
  const selected = $derived(INDEX_MODES.find((m) => m.value === mode));
  const callsClaude = $derived(selected?.claude === 'always' || (selected?.claude === 'when-on' && claudeOn));
  const blocked = $derived(
    !config?.sermonFolder ? 'Choose your library folder in Settings first.'
      : app.schema?.newerThanApp ? 'This database was made by a newer version of Preach It.'
      : mode === 'reanalyze-roles' && !claudeOn ? 'Turn on Enable Claude integration in Settings → AI to use this mode.'
      : null,
  );
  const progress = $derived(indexer.progress);
  const status = $derived(STATUS[indexer.status]);
</script>

<div class="view">
  <TopBar title="Indexing" />
  <div class="scroll">
    <Card title="Status">
      {#snippet actions()}<Badge kind={status.kind}>{status.label}</Badge>{/snippet}
      {#if indexer.running}
        <ProgressBar
          label={indexer.upgrading ? 'Database upgrade' : 'Indexing progress'}
          value={progress?.done ?? 0}
          max={progress?.total ?? 0}
        />
        <p class="line tabular">
          {#if progress && progress.total}
            {progress.done} of {progress.total} documents{#if progress.file}{' · '}<span class="file">{progress.file}</span>{/if}
          {:else}
            {indexer.upgrading ? 'Upgrading the database…' : 'Starting…'}
          {/if}
        </p>
      {:else if indexer.summary && (indexer.status === 'complete' || indexer.status === 'stopped')}
        <p class="line">Last run: {describeSummary(indexer.summary)}</p>
      {:else if indexer.failure}
        <InlineAlert kind="danger" title={indexer.status === 'upgrade-failed' ? 'The upgrade failed' : 'The last run failed'}>
          {indexer.failure}. The log below has the details.
        </InlineAlert>
      {/if}
      <dl class="facts">
        <dt>Last indexed</dt>
        <dd>{formatDateTime(app.lastIndexed)}</dd>
        <dt>{app.library?.kind === 'old' ? 'Sermon folder' : 'Library folder'}</dt>
        <dd class="path">{config?.sermonFolder || 'Not set'}</dd>
        <dt>Claude</dt>
        <dd>
          {#if claudeOn}
            On · <code>{config?.claudeModel}</code>{#if !config?.hasApiKey}{' · '}<span class="warn">no API key</span>{/if}
          {:else}
            Off
          {/if}
          · <a href={href('/settings/ai')}>Settings</a>
        </dd>
      </dl>
    </Card>

    <Card title="Run">
      <RadioGroup legend="Mode" hideLegend options={COMMON_MODES} bind:value={mode} disabled={indexer.running} />
      <Disclosure label="Advanced" meta={!advancedOpen && isAdvanced(mode) ? `${selected?.label} chosen` : undefined} bind:open={advancedOpen}>
        <div class="advanced">
          <RadioGroup legend="Advanced modes" hideLegend options={advancedModes} bind:value={mode} disabled={indexer.running} />
        </div>
      </Disclosure>
      {#if callsClaude && !indexer.running}
        <InlineAlert kind="info">This mode calls Claude ({config?.claudeModel}); API usage is billed to your key.</InlineAlert>
      {/if}
      <div class="buttons">
        <Button
          variant="primary"
          icon={Play}
          disabled={indexer.running || !!blocked}
          title={blocked ?? undefined}
          onclick={() => startIndexing(mode)}
        >
          Start
        </Button>
        <Button variant="danger" icon={Square} disabled={!indexer.running || indexer.stopRequested || indexer.upgrading} onclick={stopIndexing}>
          {indexer.stopRequested ? 'Stopping…' : 'Stop'}
        </Button>
        {#if blocked && !indexer.running}<span class="blocked">{blocked}</span>{/if}
      </div>
    </Card>

    <Card>
      <Disclosure label="Log" meta={indexer.lines.length ? `${indexer.lines.length} lines` : undefined} bind:open={logOpen}>
        <LogConsole lines={indexer.lines} />
      </Disclosure>
    </Card>
  </div>
</div>

<style>
  .view {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .scroll {
    flex: 1;
    overflow-y: auto;
    padding: var(--space-6);
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    max-width: 880px;
  }
  .line {
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  .file {
    font-family: var(--font-mono);
    font-size: var(--text-12);
  }
  .facts {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--space-2) var(--space-4);
    font-size: var(--text-13);
  }
  dt {
    color: var(--text-tertiary);
  }
  .path {
    overflow-wrap: anywhere;
  }
  .warn {
    color: var(--warning-fg);
  }
  .advanced {
    padding-top: var(--space-2);
  }
  .buttons {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .blocked {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
</style>
