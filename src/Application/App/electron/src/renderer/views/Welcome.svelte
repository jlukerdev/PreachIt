<!--
  First-run setup (#/welcome), shown instead of the app shell: choose the
  sermon folder and where the library database lives, say how the library
  is organized (its layout, stored in the database; or series folders
  marked by hand), index, then land on the Overview. Each choice is saved
  as it is made, so leaving halfway keeps what was chosen. Finishing or
  skipping sets `setupComplete`, after which the app opens normally.
-->
<script lang="ts" module>
  // Survives leaving the page (a shortcut, Back) while the first run goes on
  let firstRunStarted = $state(false);
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import FolderOpen from '@lucide/svelte/icons/folder-open';
  import FileSearch from '@lucide/svelte/icons/file-search';
  import FilePlus from '@lucide/svelte/icons/file-plus';
  import Play from '@lucide/svelte/icons/play';
  import Check from '@lucide/svelte/icons/check';
  import Button from '../lib/components/Button.svelte';
  import TextField from '../lib/components/TextField.svelte';
  import RadioGroup from '../lib/components/RadioGroup.svelte';
  import Switch from '../lib/components/Switch.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import ProgressBar from '../lib/components/ProgressBar.svelte';
  import Spinner from '../lib/components/Spinner.svelte';
  import LayoutEditor from '../lib/domain/LayoutEditor.svelte';
  import LayoutPreview from '../lib/domain/LayoutPreview.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import SeriesFolders from '../lib/domain/SeriesFolders.svelte';
  import ApiKeyField from '../lib/domain/ApiKeyField.svelte';
  import { bridge, db } from '../lib/api';
  import { app, updateConfig } from '../lib/stores/app.svelte';
  import { indexer, startIndexing, stopIndexing, storeLibraryLayout } from '../lib/stores/indexer.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { navigate } from '../lib/router.svelte';
  import { chooseExistingDatabase, chooseNewDatabase, refusal } from '../lib/database-files';
  import { joinPath, plural, sentence } from '../lib/format';
  import { describeSummary } from '../lib/indexer-output';
  import { copyLayout, DEFAULT_LAYOUT, describeSources, presetOf, PRESETS } from '../lib/layout';
  import type { DatabaseInfo, LayoutPreview as Preview, LayoutSuggestion, LibraryLayout, SermonFolderInfo } from '../lib/types';

  type Step = 1 | 2 | 3;
  const STEPS: Array<{ step: Step; label: string }> = [
    { step: 1, label: 'Sermon folder' },
    { step: 2, label: 'Layout' },
    { step: 3, label: 'Index' },
  ];
  // Back on the page during or after the first run: its step
  let step = $state<Step>(firstRunStarted || indexer.running ? 3 : 1);
  let heading = $state<HTMLElement | null>(null);

  function go(next: Step) {
    step = next;
    void tick().then(() => heading?.focus());
  }

  // ---- Step 1: the sermon folder and the database
  const config = $derived(app.config);
  let folderInfo = $state<SermonFolderInfo | null>(null);
  let inspecting = $state(false);
  let folderError = $state<string | null>(null);
  // Where the database goes: in the sermon folder, the location in the
  // settings (on this computer unless changed), or a file chosen here
  type DbChoice = 'found' | 'folder' | 'settings' | 'chosen';
  let dbChoice = $state<DbChoice>('folder');
  let chosenDatabase = $state<string | null>(null);
  let chosenInfo = $state<DatabaseInfo | null>(null);
  // The database already in the sermon folder, and why it can't be used
  let foundInfo = $state<DatabaseInfo | null>(null);
  const foundProblem = $derived(foundInfo ? refusal(foundInfo) : null);
  // The location in the settings when setup started (the app's default);
  // read once the config has loaded (the page can mount before it)
  let initialDatabase = $state<string | null>(null);
  $effect(() => {
    if (initialDatabase === null && app.config) initialDatabase = app.config.databaseLocation ?? '';
  });

  let inspectRequest = 0;
  async function inspectFolder(folder: string) {
    const mine = ++inspectRequest;
    inspecting = true;
    folderError = null;
    try {
      const info = await db.inspectSermonFolder(folder);
      const found = info.databaseFile ? await db.inspectDatabase(info.databaseFile) : null;
      if (mine !== inspectRequest) return;
      folderInfo = info;
      foundInfo = found;
      if (found && !refusal(found)) dbChoice = 'found';
      else if (info.databaseFile && (dbChoice === 'found' || dbChoice === 'folder')) dbChoice = 'settings';
      else if (!info.databaseFile && dbChoice === 'found') dbChoice = 'folder';
    } catch (e) {
      if (mine !== inspectRequest) return;
      folderInfo = null;
      foundInfo = null;
      folderError = (e as Error).message;
    } finally {
      if (mine === inspectRequest) inspecting = false;
    }
  }

  let inspectedFor: string | null = null;
  $effect(() => {
    const folder = config?.sermonFolder;
    if (!folder || folder === inspectedFor) return;
    inspectedFor = folder;
    void inspectFolder(folder);
  });

  async function chooseFolder() {
    const folder = await bridge().selectFolder('Choose your sermon folder');
    if (!folder) return;
    try {
      await updateConfig({ sermonFolder: folder });
    } catch (e) {
      toast.error(`Couldn’t save: ${(e as Error).message}`);
    }
  }

  async function openExisting() {
    const file = await chooseExistingDatabase();
    if (!file) return;
    chosenDatabase = file;
    chosenInfo = await db.inspectDatabase(file).catch(() => null);
    dbChoice = 'chosen';
  }

  async function createElsewhere() {
    const file = await chooseNewDatabase(config?.sermonFolder);
    if (!file) return;
    chosenDatabase = file;
    chosenInfo = await db.inspectDatabase(file).catch(() => null);
    dbChoice = 'chosen';
  }

  const databasePath = $derived.by(() => {
    if (dbChoice === 'found') return foundProblem ? null : (folderInfo?.databaseFile ?? null);
    if (dbChoice === 'folder') return config?.sermonFolder ? joinPath(config.sermonFolder, 'sermon_index.db') : null;
    if (dbChoice === 'settings') return initialDatabase || null;
    return chosenDatabase;
  });

  const dbOptions = $derived.by(() => {
    const options: Array<{ value: DbChoice; label: string; description?: string }> = [];
    if (folderInfo?.databaseFile && !foundProblem) {
      options.push({ value: 'found', label: 'Use the library database already in this folder', description: folderInfo.databaseFile });
    }
    // The found file is the one this would make (sermon_index.db in the
    // folder), so it is offered only when there is none; "Put it somewhere
    // else…" makes a new one elsewhere
    if (!folderInfo?.databaseFile) {
      options.push({
        value: 'folder',
        label: 'In the sermon folder',
        description: 'It syncs with the folder (OneDrive, Dropbox…), so another computer can open the same library.',
      });
    }
    if (initialDatabase && initialDatabase !== folderInfo?.databaseFile) {
      options.push({ value: 'settings', label: 'On this computer only', description: initialDatabase });
    }
    if (chosenDatabase) {
      options.push({
        value: 'chosen',
        label: chosenInfo?.exists ? 'The library database you opened' : 'The new file you chose',
        description: chosenDatabase,
      });
    }
    return options;
  });

  const folderProblem = $derived(
    !config?.sermonFolder ? 'Choose the folder that holds your sermon documents.'
      : folderError ? 'The folder couldn’t be read.'
      : !folderInfo ? 'Looking in the folder…'
      : !folderInfo.exists ? 'This folder doesn’t exist (or can’t be read).'
      : null,
  );
  let saving = $state(false);

  async function saveStep1() {
    const location = databasePath;
    if (!location || folderProblem) return;
    saving = true;
    try {
      if (location !== config?.databaseLocation) await updateConfig({ databaseLocation: location });
      go(2);
    } catch (e) {
      toast.error(`Couldn’t save: ${(e as Error).message}`);
    } finally {
      saving = false;
    }
  }

  // ---- Step 2: how the library is organized (docs/library-layout-plan.md)
  // Pre-filled from layout:suggest. A library that already has sermons keeps
  // its stored layout here (Settings › Library layout changes it, showing
  // what changes); a new one stores the layout chosen when leaving the step.
  let layout = $state<LibraryLayout>(copyLayout(DEFAULT_LAYOUT));
  let suggestion = $state<LayoutSuggestion | null>(null);
  let preview = $state<Preview | null>(null);
  let layoutError = $state<string | null>(null);
  let layoutLoading = $state(false);
  /** the library already has sermons: its stored layout is shown, not changed here */
  let existingSermons = $state(0);
  // Documents to index in markers mode, counted after the series folders were written
  let markersCount = $state<number | null>(null);
  let needsAnswer = $state(false);
  let markersChanged = $state(false);
  let editor = $state<{ applyMarkers: () => Promise<boolean> } | null>(null);
  // An existing library in markers mode can still mark series folders here
  let markers = $state<{ apply: () => Promise<boolean> } | null>(null);
  let leavingStep2 = $state(false);

  let layoutRequest = 0;
  async function loadLayout(folder: string, database: string | undefined) {
    const mine = ++layoutRequest;
    layoutLoading = true;
    layoutError = null;
    try {
      const [suggested, info] = await Promise.all([
        db.suggestLayout(folder),
        database ? db.inspectDatabase(database).catch(() => null) : Promise.resolve(null),
      ]);
      // The stored layout: what a library with sermons was indexed under, or
      // what this setup chose before it was left halfway
      const stored = info?.valid ? await db.getLayout().catch(() => null) : null;
      if (mine !== layoutRequest) return;
      suggestion = suggested;
      existingSermons = info?.valid ? (info.sermons ?? 0) : 0;
      // A library with sermons and no readable layout (e.g. one to upgrade first) was indexed with series folders
      layout = copyLayout(stored?.saved && stored.layout ? stored.layout : existingSermons ? DEFAULT_LAYOUT : suggested.layout);
    } catch (e) {
      if (mine !== layoutRequest) return;
      suggestion = null;
      layoutError = (e as Error).message;
    } finally {
      if (mine === layoutRequest) layoutLoading = false;
    }
  }

  let layoutFor: string | null = null;
  $effect(() => {
    const folder = config?.sermonFolder;
    const database = config?.databaseLocation;
    const key = `${folder}\n${database}`;
    if (step !== 2 || !folder || key === layoutFor) return;
    layoutFor = key;
    void loadLayout(folder, database);
  });

  // Ticked series folders (markers mode) are written and the layout is
  // stored when leaving the step forward (the database is created now if it
  // doesn't exist yet); a failure keeps the step open
  async function leaveStep2(next: Step) {
    leavingStep2 = true;
    markersCount = null;
    try {
      if (editor && !(await editor.applyMarkers())) return;
      if (markers && !(await markers.apply())) return;
      // Series folders just written change what is indexed: count again
      const folder = config?.sermonFolder;
      if (next === 3 && layout.mode === 'markers' && folder) {
        markersCount = await db.inspectSermonFolder(folder, copyLayout(layout)).then((i) => i.indexable).catch(() => null);
      }
      // Couldn't read the folder's layout: nothing is stored, and the first run reads series folders
      if (next === 3 && !existingSermons && !layoutError) {
        try {
          await storeLibraryLayout(layout);
        } catch (e) {
          toast.error(`Couldn’t save the layout: ${sentence((e as Error).message)}`);
          return;
        }
      }
      // Coming back to this step reads the library again (a first run may have indexed some of it)
      if (next === 3) layoutFor = null;
      go(next);
    } finally {
      leavingStep2 = false;
    }
  }

  const presetLabel = $derived(PRESETS.find((p) => p.id === presetOf(layout))?.label ?? 'Custom');

  // ---- Step 3: Claude and the first run
  // From the config, which may load after the page mounts
  let claudeOn = $state(false);
  let claudeSynced = false;
  $effect(() => {
    if (!claudeSynced && app.config) {
      claudeSynced = true;
      claudeOn = app.config.enableClaudeIntegration ?? false;
    }
  });
  const startedHere = $derived(firstRunStarted);
  const finished = $derived(startedHere && !indexer.running && indexer.status === 'complete');
  const failed = $derived(startedHere && !indexer.running && (indexer.status === 'failed' || indexer.status === 'stopped'));

  async function setClaude(on: boolean) {
    try {
      await updateConfig({ enableClaudeIntegration: on });
    } catch (e) {
      claudeOn = !on;
      toast.error(`Couldn’t save: ${(e as Error).message}`);
    }
  }

  async function startFirstRun() {
    if (folderInfo === null && config?.sermonFolder) await inspectFolder(config.sermonFolder);
    if (await startIndexing('normal')) firstRunStarted = true;
  }

  async function finish(target = '/overview') {
    firstRunStarted = false;
    try {
      await updateConfig({ setupComplete: true });
    } catch {
      // not fatal: setup is offered again next time
    }
    void navigate(target, { replace: true });
  }

  // What the layout reads (the preview), else what the series markers do
  const indexable = $derived(markersCount ?? preview?.indexed ?? folderInfo?.indexable ?? 0);
  const sources = $derived(describeSources(layout, claudeOn));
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
        <h2 id="step-1" tabindex="-1" bind:this={heading}>Where are your sermons?</h2>
        <p class="lead">Choose the folder that holds your sermon Word documents. Preach It reads them; it never changes them.</p>
        <TextField label="Sermon folder" value={config?.sermonFolder ?? ''} readonly mono placeholder="No folder chosen">
          {#snippet trailing()}
            <Button icon={FolderOpen} onclick={chooseFolder}>Choose…</Button>
          {/snippet}
        </TextField>
        {#if inspecting}
          <p class="note"><Spinner size={14} label="Looking in the folder" /> Looking in the folder…</p>
        {:else if folderError}
          <InlineAlert kind="danger" title="Couldn’t look in the folder">{folderError}</InlineAlert>
        {:else if folderInfo?.exists}
          <p class="note" role="status">
            {#if folderInfo.documents}
              Found {plural(folderInfo.documents, 'Word document')}{folderInfo.folders ? ` in ${plural(folderInfo.folders + 1, 'folder')}` : ''}.
            {:else}
              No Word documents (.docx) in this folder yet.
            {/if}
          </p>
        {:else if folderInfo && !folderInfo.exists}
          <InlineAlert kind="warning">This folder doesn’t exist (or can’t be read). Choose another.</InlineAlert>
        {/if}

        {#if config?.sermonFolder && folderInfo?.exists}
          <div class="subsection">
            <h3>Library database</h3>
            <p class="hint">One file holds the index: everything Preach It knows about your sermons, and your edits.</p>
            {#if foundProblem}
              <InlineAlert kind="warning" title="The library database in this folder can’t be used">
                {sentence(foundProblem)} Choose where the library goes, or open another one.
              </InlineAlert>
            {/if}
            <RadioGroup legend="Where the library database goes" hideLegend options={dbOptions} bind:value={dbChoice} />
            <div class="row">
              <Button size="sm" variant="ghost" icon={FileSearch} onclick={openExisting}>Open an existing library…</Button>
              <Button size="sm" variant="ghost" icon={FilePlus} onclick={createElsewhere}>Put it somewhere else…</Button>
            </div>
            {#if dbChoice === 'found' || (dbChoice === 'chosen' && chosenInfo?.exists)}
              {@const info = dbChoice === 'chosen' ? chosenInfo : foundInfo}
              <p class="note">Your edits, topics and archived sermons in it are kept{info?.sermons ? ` (${plural(info.sermons, 'sermon')})` : ''}.</p>
            {/if}
          </div>
        {/if}

        <footer class="actions">
          <Button variant="ghost" onclick={() => finish('/settings/library')}>Skip setup</Button>
          <span class="grow"></span>
          <Button variant="primary" disabled={!!folderProblem || !databasePath || inspecting || saving} onclick={saveStep1}>Next</Button>
        </footer>
      </section>
    {:else if step === 2}
      <section class="step" aria-labelledby="step-2">
        <h2 id="step-2" tabindex="-1" bind:this={heading}>How is your library organized?</h2>
        {#if existingSermons}
          <p class="lead">
            This library already has {plural(existingSermons, 'sermon')}, indexed as <strong>{presetLabel}</strong>.
            To change how it reads your folders, use Settings › Library layout after setup: it shows what would change first.
          </p>
        {:else}
          <p class="lead">
            Your folders and file names can say where and when you preached, and which series a sermon belongs to.
            Tell Preach It how they are laid out; the preview shows what it reads.
          </p>
        {/if}
        {#if !suggestion && !layoutError}
          <Skeleton lines={5} height="18px" />
        {:else if layoutError}
          <InlineAlert kind="danger" title="Couldn’t look at the folder’s layout">
            {sentence(layoutError)}
            {#snippet actions()}<Button size="sm" onclick={() => config?.sermonFolder && loadLayout(config.sermonFolder, config.databaseLocation)}>Try again</Button>{/snippet}
          </InlineAlert>
        {:else}
          {#if existingSermons && layout.mode === 'markers'}
            <SeriesFolders bind:this={markers} bind:changed={markersChanged} folder={config?.sermonFolder} appliedMessage="Series folders saved" />
          {:else if !existingSermons}
            <LayoutEditor
              bind:this={editor}
              bind:layout
              bind:needsAnswer
              bind:markersChanged
              folder={config?.sermonFolder}
              {suggestion}
              {preview}
              disabled={leavingStep2}
            />
          {/if}
          {#if !needsAnswer}
            <div class="subsection">
              <h3>Preview</h3>
              <LayoutPreview folder={config?.sermonFolder} {layout} onpreview={(p) => (preview = p)} />
            </div>
          {/if}
        {/if}
        <footer class="actions">
          <Button variant="ghost" disabled={leavingStep2 || indexer.running} onclick={() => leaveStep2(1)}>Back</Button>
          <span class="grow"></span>
          <Button
            variant="primary"
            disabled={leavingStep2 || layoutLoading || needsAnswer || indexer.running || (!suggestion && !layoutError)}
            title={needsAnswer ? 'Answer the question about dates first' : undefined}
            onclick={() => leaveStep2(3)}
          >
            {leavingStep2 ? 'Saving…' : 'Next'}
          </Button>
        </footer>
      </section>
    {:else}
      <section class="step" aria-labelledby="step-3">
        <h2 id="step-3" tabindex="-1" bind:this={heading}>Index your sermons</h2>
        {#if finished}
          <InlineAlert kind="success" title="Your library is ready" live>
            {indexer.summary ? describeSummary(indexer.summary) : 'Indexing complete'}.
          </InlineAlert>
          <footer class="actions">
            <span class="grow"></span>
            <Button variant="primary" onclick={() => finish()}>Go to Overview</Button>
          </footer>
        {:else if indexer.running}
          <ProgressBar label="Indexing progress" value={indexer.progress?.done ?? 0} max={indexer.progress?.total ?? 0} />
          <p class="note tabular" aria-live="polite">
            {#if indexer.progress?.total}
              {indexer.progress.done} of {indexer.progress.total} documents
            {:else}
              Starting…
            {/if}
          </p>
          <p class="hint">You can leave this page: indexing carries on, and the Indexing page shows it.</p>
          <footer class="actions">
            <Button variant="danger" disabled={indexer.stopRequested} onclick={stopIndexing}>{indexer.stopRequested ? 'Stopping…' : 'Stop'}</Button>
            <span class="grow"></span>
            <Button variant="ghost" onclick={() => finish('/indexing')}>Watch on the Indexing page</Button>
          </footer>
        {:else}
          <p class="lead">
            {#if indexable}
              {plural(indexable, 'document')} will be indexed.
            {:else}
              No documents to index yet: put Word documents in the sermon folder (or check their folders in the previous step).
            {/if}
          </p>
          {#if indexable}
            <ul class="sources">
              {#each sources as line, i (i)}<li>{line}</li>{/each}
            </ul>
          {/if}
          <Switch
            label="Analyze sermons with Claude"
            description="Adds a summary, topics, the main texts and application points. One API call per new or changed document, billed to your Anthropic API key. You can turn it on later with Enable Claude integration in Settings › AI."
            bind:checked={claudeOn}
            onchange={setClaude}
          />
          {#if claudeOn}
            <ApiKeyField />
          {/if}
          {#if failed}
            <InlineAlert kind="danger" title={indexer.status === 'stopped' ? 'Indexing was stopped' : 'Indexing failed'}>
              {indexer.failure ? `${indexer.failure}. ` : ''}The Indexing page has the log. You can start again.
            </InlineAlert>
          {/if}
          <footer class="actions">
            <Button variant="ghost" onclick={() => go(2)}>Back</Button>
            <span class="grow"></span>
            <Button variant="ghost" onclick={() => finish()}>Skip for now</Button>
            <Button variant="primary" icon={Play} disabled={claudeOn && !config?.hasApiKey} title={claudeOn && !config?.hasApiKey ? 'Save an API key, or turn Claude off' : undefined} onclick={startFirstRun}>
              Start indexing
            </Button>
          </footer>
        {/if}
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
  h3 {
    font-size: var(--text-14);
    font-weight: var(--weight-semibold);
  }
  .lead {
    font-size: var(--text-14);
    color: var(--text-secondary);
    line-height: 1.5;
  }
  .note {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  .hint {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .subsection {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding-top: var(--space-2);
    border-top: 1px solid var(--border-subtle);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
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
  .sources {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding-inline-start: var(--space-4);
    font-size: var(--text-13);
    color: var(--text-secondary);
    line-height: 1.5;
  }
</style>
