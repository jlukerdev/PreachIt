<!--
  Reorganize library (#/organize), shown instead of the app shell: an older
  library, or a folder of sermons, copied into a new one in the structure
  Preach It keeps. The main process does it and knows the step
  (src/main/migration), so the page can be left at any time and come back to.
-->
<script lang="ts">
  import { tick, untrack } from 'svelte';
  import FolderOpen from '@lucide/svelte/icons/folder-open';
  import Button from '../lib/components/Button.svelte';
  import Card from '../lib/components/Card.svelte';
  import Disclosure from '../lib/components/Disclosure.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import LoadError from '../lib/components/LoadError.svelte';
  import ProgressBar from '../lib/components/ProgressBar.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import Switch from '../lib/components/Switch.svelte';
  import ApiKeyField from '../lib/domain/ApiKeyField.svelte';
  import LayoutEditor from '../lib/domain/LayoutEditor.svelte';
  import LayoutPreview from '../lib/domain/LayoutPreview.svelte';
  import MigrationReview from '../lib/domain/MigrationReview.svelte';
  import { bridge, db, migrationApi } from '../lib/api';
  import { app, updateConfig } from '../lib/stores/app.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../lib/stores/indexer.svelte';
  import { confirm } from '../lib/stores/dialogs.svelte';
  import { migration } from '../lib/stores/migration.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { navigate } from '../lib/router.svelte';
  import { formatSize, plural, sentence } from '../lib/format';
  import { copyLayout } from '../lib/layout';
  import type { LayoutPreview as Preview, LayoutSuggestion, LibraryLayout, MigrationChanges, MigrationPlan } from '../lib/types';

  const status = $derived(migration.status);
  const step = $derived(status?.step ?? null);
  const TITLES = {
    layout: 'How is this folder organized now?',
    prepare: 'Read your library',
    review: 'Look at the plan',
    copy: 'Copy to the new library',
    done: 'Your new library is open',
  };

  // The step's heading takes the focus when the step changes
  let heading = $state<HTMLElement | null>(null);
  let shownStep: string | null = null;
  $effect(() => {
    const now = step;
    if (shownStep && now && now !== shownStep) void tick().then(() => heading?.focus());
    shownStep = now;
  });

  // One request at a time; what goes wrong is said here
  let working = $state(false);
  async function act<T>(action: () => Promise<T>): Promise<T | null> {
    if (working) return null;
    working = true;
    try {
      return await action();
    } catch (e) {
      toast.error(sentence((e as Error).message));
      return null;
    } finally {
      working = false;
    }
  }
  const blocked = $derived(working || indexer.running);
  const why = $derived(indexer.running ? EDIT_BLOCKED_REASON : undefined);

  const home = () => void navigate(app.config?.setupComplete ? '/overview' : '/welcome');
  async function cancel() {
    const ok = await confirm({
      title: 'Stop reorganizing this library?',
      message: status?.finished
        ? 'The new library is finished and stays where it is. You can open it from Settings.'
        : 'What you decided here is forgotten, and files copied so far are removed from the new folder. Your old library isn’t changed.',
      confirmLabel: 'Stop reorganizing',
      danger: true,
    });
    if (!ok) return;
    await act(async () => {
      const { left } = await migrationApi.discard();
      if (left.length) toast.warning(`Some copies couldn’t be removed from the new folder. ${sentence(left[0])}`);
      home();
    });
  }

  // ---- layout
  let suggestion = $state<LayoutSuggestion | null>(null);
  let layout = $state<LibraryLayout | null>(null);
  let preview = $state<Preview | null>(null);
  let needsAnswer = $state(false);
  let layoutError = $state<string | null>(null);
  async function loadLayout() {
    if (!status) return;
    layoutError = null;
    try {
      const chosen = status.layout;
      suggestion = await db.suggestLayout(status.folder);
      layout = copyLayout(chosen ?? suggestion.layout);
    } catch (e) {
      layoutError = (e as Error).message;
    }
  }
  $effect(() => {
    if (step === 'layout' && !layout) untrack(() => void loadLayout());
  });

  // ---- prepare
  const toRead = $derived(status?.counts?.toRead ?? 0);
  const toAnalyze = $derived(status?.counts?.toAnalyze ?? 0);
  const sermons = $derived(status?.counts?.sermons ?? 0);
  // As in Settings until the user says otherwise: saving a key here changes the settings too
  let claudeChoice = $state<boolean | null>(null);
  const claudeOn = $derived(claudeChoice ?? (!!app.config?.enableClaudeIntegration && !!app.config.hasApiKey));
  const useClaude = $derived(claudeOn && toAnalyze > 0);
  const prepare = () => act(async () => {
    if (useClaude && !app.config?.enableClaudeIntegration) await updateConfig({ enableClaudeIntegration: true });
    await migrationApi.prepare(useClaude);
  });

  // ---- review
  let plan = $state.raw<MigrationPlan | null>(null);
  let planError = $state<string | null>(null);
  let reading = $state(false);
  let space = $state<number | null>(null);
  let request = 0;
  async function loadPlan() {
    const mine = ++request;
    reading = true;
    planError = null;
    try {
      const result = await migrationApi.plan();
      if (mine === request) plan = result;
    } catch (e) {
      if (mine === request) planError = (e as Error).message;
    } finally {
      if (mine === request) reading = false;
    }
  }
  // Again after a copy that was refused: the library had changed
  $effect(() => {
    void status?.failure;
    if (step === 'review' && !status?.running) untrack(() => void loadPlan());
  });
  async function decide(changes: MigrationChanges) {
    const mine = ++request;
    try {
      const result = await migrationApi.decide(changes);
      if (mine === request) plan = result;
    } catch (e) {
      toast.error(sentence((e as Error).message));
    }
  }
  const chooseTarget = () => act(async () => {
    const folder = await bridge().selectFolder('Choose an empty folder for the new library');
    if (!folder) return;
    const mine = ++request;
    const result = await migrationApi.setTarget(folder);
    space = result.space;
    if (mine === request) plan = result.plan;
  });
  const copy = () => act(async () => {
    if (plan) await migrationApi.copy(plan.signature);
  });

  // ---- done
  const finish = () => act(async () => {
    await migrationApi.discard();
    void navigate('/overview', { replace: true });
  });
  const show = (which: 'old' | 'new') => act(() => migrationApi.show(which));
</script>

{#snippet progress(label: string)}
  {@const p = status?.progress}
  <ProgressBar {label} value={p?.done ?? 0} max={p?.total ?? 0} />
  <p class="hint tabular" aria-live="polite">
    {#if status?.stopping}Stopping…{:else if p?.phase === 'check'}Checking…{:else if p?.total}{p.done} of {p.total}{p.file ? `: ${p.file}` : ''}{:else}Starting…{/if}
  </p>
{/snippet}

{#snippet failed()}
  {#if status?.changed && !status.running}
    <InlineAlert kind="warning" live title="Your old library was changed since it was read">
      Reading it again brings those changes along, but {plural(status.changed, 'document')} that Claude analyzed here would have to be analyzed, and billed, again. Going on leaves the changes behind, in the old library.
      {#snippet actions()}
        <Button size="sm" disabled={blocked} title={why} onclick={() => act(() => migrationApi.refresh(true))}>Go on without them</Button>
        <Button size="sm" variant="ghost" disabled={blocked} title={why} onclick={() => act(() => migrationApi.refresh(false))}>Read again</Button>
      {/snippet}
    </InlineAlert>
  {:else if status?.failure && !status.running}
    {#if status.failure === 'Stopped'}<InlineAlert kind="info" live title="Stopped">What was done so far is kept.</InlineAlert>
    {:else}<InlineAlert kind="danger" live title="This didn’t finish">{sentence(status.failure)}</InlineAlert>{/if}
  {/if}
{/snippet}

{#snippet back()}
  <Button variant="ghost" disabled={blocked} title={why} onclick={() => act(() => migrationApi.back())}>Back</Button>
{/snippet}

{#snippet stop()}
  <Button disabled={status?.stopping} onclick={() => act(() => migrationApi.stop())}>Stop</Button>
{/snippet}

<div class="organize">
  <main class="panel" aria-labelledby="organize-title">
    <header>
      <p class="brand">Reorganize library</p>
      <h1 id="organize-title" tabindex="-1" bind:this={heading}>{step ? TITLES[step] : 'Reorganize library'}</h1>
      {#if status && step !== 'done'}<p class="hint folder">{status.folder}</p>{/if}
    </header>

    {#if !status}
      <EmptyState title="Nothing is being reorganized">
        Start from Library settings, or by choosing a folder of sermons when you set up the app.
        {#snippet actions()}<Button variant="primary" onclick={home}>Go back to the app</Button>{/snippet}
      </EmptyState>

    {:else if step === 'layout'}
      <p class="lead">Preach It reads places, years, series and dates from your folders and file names as they are now, then puts copies in its own structure. This folder isn’t changed.</p>
      {#if layoutError}<LoadError title="Couldn’t read the folder" message={layoutError} retry={loadLayout} />
      {:else if !layout}<div aria-busy="true"><Skeleton lines={6} height="24px" /></div>
      {:else}
        <Card title="Now"><LayoutEditor bind:layout bind:needsAnswer folder={status.folder} {suggestion} {preview} readOnly disabled={working} /></Card>
        <Card title="Preview" description="What is read from a sample of your documents.">
          {#if needsAnswer}<p class="hint">Answer the question about dates above to see the preview.</p>
          {:else}<LayoutPreview folder={status.folder} {layout} onpreview={(p) => (preview = p)} />{/if}
        </Card>
      {/if}

    {:else if step === 'prepare'}
      {@render failed()}
      <Card>
        {#if status.running}
          {@render progress('Reading your library')}
        {:else}
          <p class="lead">
            {#if toRead}
              {sermons ? `${plural(sermons, 'sermon')} ${sermons === 1 ? 'has' : 'have'} been read already. ` : ''}{plural(toRead, 'document')} {toRead === 1 ? 'is' : 'are'} new or changed, and {toRead === 1 ? 'has' : 'have'} to be read.
            {:else}
              {sermons === 1 ? 'The one sermon' : `All ${sermons} sermons`} in your library {sermons === 1 ? 'is' : 'are'} up to date. {toAnalyze ? '' : 'Nothing has to be analyzed again.'}
            {/if}
            {#if toAnalyze > toRead}{plural(toAnalyze - toRead, 'sermon')} {toAnalyze - toRead === 1 ? 'hasn’t' : 'haven’t'} been analyzed with Claude.{/if}
          </p>
          {#if toAnalyze}
            <Switch
              label="Analyze them with Claude"
              description={`Adds a summary, topics, dates and the main texts. ${plural(toAnalyze, 'API call')}, billed to your Anthropic API key. Without it they are read for search, and can be analyzed later. A sermon with no date goes to the Inbox.`}
              bind:checked={() => claudeOn, (on) => (claudeChoice = on)}
            />
            {#if claudeOn && !app.config?.hasApiKey}<ApiKeyField />{/if}
          {/if}
        {/if}
      </Card>

    {:else if step === 'review'}
      {@render failed()}
      {#if status.running}
        <Card>{@render progress('Checking your library')}</Card>
      {:else}
        <p class="lead">Nothing has been copied yet. You can go on with the plan as it is: years, series and names can also be changed in the new library. Files that stay behind can be added to a sermon there.</p>
        {#if status.prepared?.errors}
          <InlineAlert kind="warning" title={`${plural(status.prepared.errors, 'document')} couldn’t be read or analyzed`}>
            Go back to try again. New ones are listed below as documents that aren’t in your library.
          </InlineAlert>
        {/if}
        {#if planError}<LoadError title="Couldn’t make the plan" message={planError} retry={loadPlan} stale={!!plan} />{/if}
        {#if plan}
          <MigrationReview {plan} disabled={blocked || reading} ondecide={decide} />
          <Card title="Where the new library goes" description="An empty folder, outside the old library. It can be in a synced folder such as OneDrive.">
            {#if status.target}<p class="folder">{status.target}</p>{/if}
            <div><Button icon={FolderOpen} disabled={blocked || reading} onclick={chooseTarget}>{status.target ? 'Choose another folder…' : 'Choose folder…'}</Button></div>
            {#if status.target}
              <p class="hint">{formatSize(plan.totals.bytes)} will be copied{space !== null ? `; ${formatSize(space)} is free there` : ''}.</p>
            {/if}
            {#if plan.totals.online}
              <InlineAlert kind="info" title={`${plural(plan.totals.online, 'file')} ${plan.totals.online === 1 ? 'is' : 'are'} only in the cloud`}>They are downloaded to be copied, which can take a while and needs a connection.</InlineAlert>
            {/if}
          </Card>
        {:else if !planError}
          <div aria-busy="true"><Skeleton lines={8} height="24px" /></div>
        {/if}
      {/if}

    {:else if step === 'copy'}
      {@render failed()}
      <Card>
        <p class="folder">{status.target}</p>
        {#if status.running}
          {@render progress('Copying your library')}
          <p class="hint">Each copy is compared with its original. You can stop, or close the app, and go on later.</p>
        {:else}
          <p class="lead">{#if status.finished}Everything is copied and checked. The new library only has to be opened.{:else}The copy isn’t finished. Going on skips the files that are there already. Going back removes them, and keeps what you decided.{/if}</p>
        {/if}
      </Card>

    {:else if step === 'done' && status.report}
      {@const report = status.report}
      <Card>
        <p class="lead">
          {plural(report.totals.sermons, 'sermon')} and {plural(report.totals.extras, 'other file')} were copied and checked.
          {#if report.totals.inbox}{plural(report.totals.inbox, 'sermon')} without a year {report.totals.inbox === 1 ? 'waits' : 'wait'} in the Inbox.{/if}
        </p>
        <dl>
          <dt>New library</dt>
          <dd class="folder">{report.target}</dd>
          <dt>Old library</dt>
          <dd class="folder">{report.source}</dd>
        </dl>
        <p class="hint">The old library is as it was. Keep it until you are sure nothing is missing; Preach It doesn’t need it any more.</p>
        <div class="row">
          <Button icon={FolderOpen} disabled={working} onclick={() => show('new')}>Show new library</Button>
          <Button variant="ghost" disabled={working} onclick={() => show('old')}>Show old library</Button>
        </div>
      </Card>
      {#if report.leftSermons.length || report.leftFiles.length || report.arriving.length || report.unreadable.length}
        <Card title="Left in the old library only">
          {#if report.leftSermons.length}
            <Disclosure label="Sermons" meta={String(report.leftSermons.length)} open>
              <ul>{#each report.leftSermons as s (s.path)}<li>{s.path} <span class="hint">{s.reason === 'duplicate' ? 'identical to another' : s.reason === 'missing' ? 'its document is missing' : 'not a type Preach It reads'}</span></li>{/each}</ul>
            </Disclosure>
          {/if}
          {#if report.leftFiles.length}
            <Disclosure label="Files" meta={String(report.leftFiles.length)}><ul>{#each report.leftFiles as file (file)}<li>{file}</li>{/each}</ul></Disclosure>
          {/if}
          {#if report.arriving.length || report.unreadable.length}
            <Disclosure label="Couldn’t be read" meta={String(report.arriving.length + report.unreadable.length)} open>
              <ul>{#each [...report.arriving, ...report.unreadable] as file (file)}<li>{file}</li>{/each}</ul>
            </Disclosure>
          {/if}
        </Card>
      {/if}
    {/if}

    {#if status}
      <footer class="row actions">
        {#if step === 'done'}
          <span class="grow"></span>
          <Button variant="primary" disabled={working} onclick={finish}>Go to Overview</Button>
        {:else}
          <Button variant="ghost" onclick={home}>{status.running ? 'Leave this running' : 'Come back later'}</Button>
          {#if !status.running}<Button variant="ghost" disabled={blocked} title={why} onclick={cancel}>Cancel…</Button>{/if}
          <span class="grow"></span>
          {#if status.running}
            {@render stop()}
          {:else if step === 'layout'}
            <Button variant="primary" disabled={blocked || !layout || needsAnswer} title={why} onclick={() => act(() => migrationApi.setLayout(layout!))}>Continue</Button>
          {:else if step === 'prepare'}
            {#if !status.indexed}{@render back()}{/if}
            <Button variant="primary" disabled={blocked || !!status.changed || (useClaude && !app.config?.hasApiKey)} title={why} onclick={prepare}>{useClaude ? `Analyze ${plural(toAnalyze, 'document')}` : toRead ? `Read ${plural(toRead, 'document')}` : 'Continue'}</Button>
          {:else if step === 'review'}
            {@render back()}
            <Button disabled={blocked || reading} onclick={loadPlan}>{reading ? 'Reading…' : 'Read again'}</Button>
            <Button variant="primary" disabled={blocked || reading || !plan || !status.target || !!status.changed} title={why ?? (status.changed ? 'Your old library was changed: say what to do first' : status.target ? undefined : 'Choose a folder for the new library')} onclick={copy}>Copy {plan ? plural(plan.totals.files, 'file') : ''}</Button>
          {:else if step === 'copy'}
            {#if !status.finished}{@render back()}{/if}
            <Button variant="primary" disabled={blocked} title={why} onclick={() => act(() => migrationApi.copy())}>{status.finished ? 'Open the new library' : 'Go on copying'}</Button>
          {/if}
        {/if}
      </footer>
    {/if}
  </main>
</div>

<style>
  .organize {
    height: 100%;
    overflow-y: auto;
    background: var(--bg-app);
    display: flex;
    justify-content: center;
    padding: var(--space-8) var(--space-6) 0;
  }
  .panel {
    width: 100%;
    max-width: 820px;
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .brand {
    font-size: var(--text-13);
    font-weight: var(--weight-semibold);
    color: var(--accent-fg);
  }
  h1 {
    font-size: var(--text-28);
    font-weight: var(--weight-semibold);
    margin: var(--space-1) 0;
  }
  h1:focus {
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
    overflow-wrap: anywhere;
  }
  .folder,
  li {
    font-family: var(--font-mono);
    font-size: var(--text-12);
    overflow-wrap: anywhere;
  }
  ul {
    list-style: none;
  }
  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--space-1) var(--space-3);
    font-size: var(--text-13);
  }
  dt {
    color: var(--text-secondary);
  }
  dd {
    margin: 0;
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .grow {
    flex: 1;
  }
  .actions {
    position: sticky;
    bottom: 0;
    padding: var(--space-3) 0;
    background: var(--bg-app);
    border-top: 1px solid var(--border-default);
  }
</style>
