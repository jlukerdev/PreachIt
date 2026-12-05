<!--
  Settings: one page, saved as you go (each change is saved on its own and
  confirmed with a toast). Series folder markers are written to disk, so
  they apply with a button. #/settings/topics is the topic vocabulary
  (TopicSettings), summarised here in the Topics card.
-->
<script lang="ts">
  import Moon from '@lucide/svelte/icons/moon';
  import Sun from '@lucide/svelte/icons/sun';
  import Monitor from '@lucide/svelte/icons/monitor';
  import Eye from '@lucide/svelte/icons/eye';
  import EyeOff from '@lucide/svelte/icons/eye-off';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import FolderOpen from '@lucide/svelte/icons/folder-open';
  import TopBar from '../lib/shell/TopBar.svelte';
  import Card from '../lib/components/Card.svelte';
  import Button from '../lib/components/Button.svelte';
  import TextField from '../lib/components/TextField.svelte';
  import Textarea from '../lib/components/Textarea.svelte';
  import Select from '../lib/components/Select.svelte';
  import Switch from '../lib/components/Switch.svelte';
  import SegmentedControl from '../lib/components/SegmentedControl.svelte';
  import Badge from '../lib/components/Badge.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import FolderTreeChecklist from '../lib/domain/FolderTreeChecklist.svelte';
  import ShortcutsDialog from '../lib/shell/ShortcutsDialog.svelte';
  import TopicSettings from './TopicSettings.svelte';
  import { bridge, db } from '../lib/api';
  import { app, canQuery, switchToClassic, updateConfig } from '../lib/stores/app.svelte';
  import { href, route } from '../lib/router.svelte';
  import { indexer } from '../lib/stores/indexer.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { confirm } from '../lib/stores/dialogs.svelte';
  import { markerChanges } from '../lib/folders';
  import { joinPath, pathPlaceholders } from '../lib/format';
  import type { ClaudeModel, ConfigChanges, FolderEntry, Theme, TopicVocabulary } from '../lib/types';

  let { active }: { active: boolean } = $props();

  const config = $derived(app.config);
  const placeholders = $derived(pathPlaceholders(app.info?.platform, app.info?.homeDir));
  const busy = $derived(indexer.running);
  const BUSY = 'Unavailable while the indexer is running';

  async function save(changes: ConfigChanges, message: string) {
    try {
      await updateConfig(changes);
      toast.success(message);
      return true;
    } catch (e) {
      toast.error(`Couldn’t save: ${(e as Error).message}`);
      return false;
    }
  }

  // ---- Appearance
  const THEME_OPTIONS: Array<{ value: Theme; label: string; icon: typeof Moon }> = [
    { value: 'dark', label: 'Dark', icon: Moon },
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'system', label: 'System', icon: Monitor },
  ];

  // ---- Library: sermon folder and series folders
  let folders = $state<FolderEntry[]>([]);
  // What is on disk (folders with a .library marker) and what is ticked
  let marked = $state<string[]>([]);
  let checked = $state<Set<string>>(new Set());
  let foldersLoaded = $state(false);
  let applying = $state(false);

  async function loadFolders(folder: string | undefined) {
    foldersLoaded = false;
    folders = folder ? await bridge().getSubfolders(folder) : [];
    marked = folders.filter((f) => f.isLibrary).map((f) => f.path);
    checked = new Set(marked);
    foldersLoaded = true;
  }

  let folderFor: string | null = null;
  $effect(() => {
    const folder = config?.sermonFolder;
    if (!active || folder === folderFor) return;
    folderFor = folder ?? null;
    void loadFolders(folder);
  });

  const pending = $derived(markerChanges(marked, checked));
  const foldersChanged = $derived(pending.toAdd.length + pending.toRemove.length > 0);

  async function chooseSermonFolder() {
    const folder = await bridge().selectFolder('Choose your sermon folder');
    if (!folder || folder === config?.sermonFolder) return;
    await save({ sermonFolder: folder }, 'Sermon folder saved');
  }

  async function applyFolders() {
    applying = true;
    try {
      const result = await bridge().updateLibraryMarkers(pending);
      if (!result.success) throw new Error(result.error);
      await updateConfig({ libraryFolders: [...checked] });
      marked = [...checked];
      toast.success('Series folders updated. Index the library to pick up the change.');
    } catch (e) {
      toast.error(`Couldn’t update the series folders: ${(e as Error).message}`);
      // Some markers may have been written: show what is on disk now
      await loadFolders(config?.sermonFolder);
    } finally {
      applying = false;
    }
  }

  // ---- Database
  async function chooseDatabaseFolder() {
    const folder = await bridge().selectFolder('Choose the folder for the library database');
    if (!folder) return;
    const location = joinPath(folder, 'sermon_index.db');
    if (location === config?.databaseLocation) return;
    await save({ databaseLocation: location }, 'Database location saved');
  }

  // ---- AI
  let apiKey = $state('');
  let showKey = $state(false);
  let models = $state<ClaudeModel[]>([]);
  let modelStatus = $state('');
  let prompt = $state('');
  let savedPrompt = '';
  let defaultPrompt = $state('');
  let aiLoaded = false;

  async function loadModels() {
    modelStatus = 'Loading models…';
    const result = await bridge().listClaudeModels(apiKey || undefined);
    const list = result.success ? (result.models ?? []) : [];
    const current = config?.claudeModel;
    if (current && !list.some((m) => m.id === current)) list.push({ id: current, displayName: current });
    models = list;
    modelStatus = result.success ? 'The model used when analyzing sermons' : `Couldn’t load models: ${result.error}`;
  }

  $effect(() => {
    if (!active || aiLoaded || !config) return;
    aiLoaded = true;
    apiKey = config.apiKey ?? '';
    void (async () => {
      const api = bridge();
      const [current, original] = await Promise.all([api.getPromptTemplate(), api.getDefaultPromptTemplate()]);
      prompt = current ?? '';
      savedPrompt = prompt;
      defaultPrompt = original ?? '';
      await loadModels();
    })();
  });

  async function saveApiKey() {
    if (apiKey === (config?.apiKey ?? '')) return;
    if (await save({ apiKey }, apiKey ? 'API key saved' : 'API key removed')) await loadModels();
  }

  const modelOptions = $derived(
    models.map((m) => ({ value: m.id, label: m.displayName && m.displayName !== m.id ? `${m.displayName} (${m.id})` : m.id })),
  );
  const customPrompt = $derived(prompt.trim() !== '' && prompt !== defaultPrompt);

  async function savePrompt() {
    if (prompt === savedPrompt) return;
    if (!prompt.trim()) {
      toast.error('The prompt template can’t be empty. Use Reset to go back to the default.');
      return;
    }
    if (!prompt.includes('{text}')) {
      toast.warning('The template has no {text} placeholder, so Claude won’t see the sermon.');
    }
    const ok = await bridge().savePromptTemplate(prompt);
    if (ok) {
      savedPrompt = prompt;
      toast.success('Prompt template saved');
    } else {
      toast.error('Couldn’t save the prompt template');
    }
  }

  async function resetPrompt() {
    const ok = await confirm({
      title: 'Reset the prompt template?',
      message: 'Your custom template is discarded and the default is used again.',
      confirmLabel: 'Reset',
      danger: true,
    });
    if (!ok) return;
    if (await bridge().resetPromptTemplate()) {
      prompt = (await bridge().getDefaultPromptTemplate()) ?? '';
      savedPrompt = prompt;
      toast.success('Prompt template reset to the default');
    } else {
      toast.error('Couldn’t reset the prompt template');
    }
  }

  // ---- AI
  let claudeOn = $state(false);
  $effect(() => {
    claudeOn = config?.enableClaudeIntegration ?? false;
  });

  // ---- Topics (the summary; the page itself is TopicSettings)
  // Which page: kept while another view shows, so Settings › Topics stays as it was left
  let topicsPage = $state(false);
  $effect(() => {
    if (route.name === 'settings') topicsPage = route.params[0] === 'topics';
  });
  let topicSummary = $state<TopicVocabulary | null>(null);
  let topicSummaryError = $state<string | null>(null);
  $effect(() => {
    void app.dataVersion;
    if (!active || topicsPage || !canQuery()) return;
    db.listTopics()
      .then((v) => {
        topicSummary = v;
        topicSummaryError = null;
      })
      .catch((e: Error) => {
        topicSummary = null;
        topicSummaryError = e.message;
      });
  });

  // ---- Interface
  let shortcutsOpen = $state(false);

  const useClassic = () => switchToClassic();
</script>

{#if topicsPage}
  <TopicSettings {active} />
{:else}
<div class="view">
  <TopBar title="Settings" />
  <div class="scroll">
    {#if !config}
      <EmptyState title="Loading settings…" compact />
    {:else}
      <Card title="Appearance" id="appearance">
        <div class="setting">
          <div>
            <p class="setting-label">Theme</p>
            <p class="setting-hint">System follows your {app.info?.platform === 'darwin' ? 'macOS' : 'system'} appearance.</p>
          </div>
          <SegmentedControl
            label="Theme"
            options={THEME_OPTIONS}
            value={config.theme}
            onchange={(theme) => save({ theme }, 'Theme saved')}
          />
        </div>
      </Card>

      <Card title="Library" id="library" description="The folder Preach It indexes. Subfolders marked as series become series.">
        <TextField label="Sermon folder" value={config.sermonFolder} readonly placeholder={placeholders.folder} mono>
          {#snippet trailing()}
            <Button icon={FolderOpen} disabled={busy} title={busy ? BUSY : undefined} onclick={chooseSermonFolder}>Choose…</Button>
          {/snippet}
        </TextField>

        <div class="subsection">
          <p class="setting-label">Series folders</p>
          {#if !config.sermonFolder}
            <p class="setting-hint">Choose a sermon folder first.</p>
          {:else if foldersLoaded && folders.length === 0}
            <p class="setting-hint">The sermon folder has no subfolders.</p>
          {:else}
            <p class="setting-hint">Checked folders are series (a <code>.library</code> file is written in each). Checking a folder checks the folders inside it.</p>
            <FolderTreeChecklist label="Series folders" {folders} {checked} disabled={busy || applying} onchange={(next) => (checked = next)} />
            <div class="row-actions">
              <Button variant="primary" disabled={!foldersChanged || busy || applying} title={busy ? BUSY : undefined} onclick={applyFolders}>
                {applying ? 'Applying…' : 'Apply'}
              </Button>
              <Button variant="ghost" disabled={!foldersChanged || applying} onclick={() => (checked = new Set(marked))}>Discard</Button>
              {#if foldersChanged}
                <span class="setting-hint">{pending.toAdd.length} to add, {pending.toRemove.length} to remove</span>
              {/if}
            </div>
          {/if}
        </div>
      </Card>

      <Card title="Database" id="database" description="The library database is a single file. It can live in a synced folder such as OneDrive.">
        <TextField label="Database file" value={config.databaseLocation} readonly placeholder={placeholders.database} mono>
          {#snippet trailing()}
            <Button icon={FolderOpen} onclick={chooseDatabaseFolder}>Choose folder…</Button>
          {/snippet}
        </TextField>
        <p class="setting-hint">
          {#if app.connected && app.schema}
            Open · schema version {app.schema.version}{#if app.schema.needsUpgrade} (needs an upgrade to {app.schema.required}){/if}
          {:else}
            No database at this location yet: the first index run creates it.
          {/if}
        </p>
      </Card>

      <Card title="AI" id="ai" description="Claude can analyze each sermon for its summary, scripture, topics and points.">
        <Switch
          label="Use Claude when indexing"
          description="Off: documents are indexed without analysis (title, date, text and search still work)."
          bind:checked={claudeOn}
          onchange={async (on) => {
            // Back to the saved state if it couldn't be saved
            if (!(await save({ enableClaudeIntegration: on }, on ? 'Claude turned on' : 'Claude turned off'))) claudeOn = !on;
          }}
        />
        <TextField
          label="Anthropic API key"
          type={showKey ? 'text' : 'password'}
          bind:value={apiKey}
          placeholder="sk-ant-…"
          autocomplete="off"
          spellcheck={false}
          mono
          hint="Stored in your settings file on this computer."
          onblur={saveApiKey}
          onkeydown={(event) => event.key === 'Enter' && saveApiKey()}
        >
          {#snippet trailing()}
            <Button
              icon={showKey ? EyeOff : Eye}
              iconOnly
              label={showKey ? 'Hide API key' : 'Show API key'}
              pressed={showKey}
              onclick={() => (showKey = !showKey)}
            />
          {/snippet}
        </TextField>
        <div class="model-row">
          <div class="grow">
            <Select
              label="Model"
              options={modelOptions.length ? modelOptions : [{ value: config.claudeModel, label: config.claudeModel }]}
              value={config.claudeModel}
              hint={modelStatus}
              onchange={(model) => save({ claudeModel: model }, 'Model saved')}
            />
          </div>
          <Button icon={RefreshCw} iconOnly label="Reload models" onclick={loadModels} />
        </div>
        <Textarea label="Prompt template" bind:value={prompt} rows={14} mono onblur={savePrompt} hint="{'{text}'} is replaced by the sermon and {'{topics}'} by the topic list. Saved when you leave the field.">
          {#snippet aside()}
            {#if customPrompt}<Badge kind="accent">Custom</Badge>{:else}<Badge>Default</Badge>{/if}
          {/snippet}
        </Textarea>
        {#if customPrompt && !prompt.includes('"role"')}
          <InlineAlert kind="info">
            This custom template predates scripture roles, so new sermons get only main/supporting roles. Reset to the default (and merge your changes back in) to get readings and mentions too.
          </InlineAlert>
        {/if}
        {#if customPrompt && !prompt.includes('{topics}')}
          <InlineAlert kind="info">
            This custom template has no {'{topics}'} placeholder. Once the topics are consolidated, the topic list and how to use it are added after the sermon text instead.
          </InlineAlert>
        {/if}
        <div class="row-actions">
          <Button variant="secondary" disabled={!customPrompt} onclick={resetPrompt}>Reset to default</Button>
        </div>
      </Card>

      <Card title="Topics" id="topics" description="One short list of topics, in groups, used to tag and browse sermons.">
        <div class="setting">
          <div>
            {#if !app.connected}
              <p class="setting-hint">No database yet.</p>
            {:else if app.schema?.needsUpgrade}
              <p class="setting-hint">The database needs upgrading first: run indexing once (Indexing page).</p>
            {:else if topicSummaryError}
              <p class="setting-hint">Couldn’t load the topics: {topicSummaryError}</p>
            {:else if !topicSummary}
              <p class="setting-hint">Loading…</p>
            {:else if topicSummary.curated}
              <p class="setting-label">{topicSummary.topicCount} topics in {topicSummary.groups.length} groups</p>
              <p class="setting-hint">
                {#if topicSummary.pendingSuggestions}
                  <Badge kind="warning">{topicSummary.pendingSuggestions} to review</Badge>
                {:else}
                  Nothing waiting for review.
                {/if}
              </p>
            {:else}
              <p class="setting-label">{topicSummary.topicCount} topics, not yet consolidated</p>
              <p class="setting-hint">Claude can merge the themes and categories from indexing into a short grouped list.</p>
            {/if}
          </div>
          <Button href={href('/settings/topics')}>Manage topics</Button>
        </div>
      </Card>

      <Card title="Interface" id="interface">
        <div class="setting">
          <div>
            <p class="setting-label">Classic interface</p>
            <p class="setting-hint">The previous design, kept for this release only. You can switch back from its Settings.</p>
          </div>
          <Button onclick={useClassic}>Use classic interface</Button>
        </div>
        <div class="setting">
          <div>
            <p class="setting-label">Keyboard shortcuts</p>
          </div>
          <Button variant="ghost" onclick={() => (shortcutsOpen = true)}>Show shortcuts</Button>
        </div>
      </Card>

      <Card title="About" id="about">
        <dl class="about">
          <dt>Version</dt>
          <dd class="tabular">{app.info?.version}</dd>
          <dt>Database schema</dt>
          <dd class="tabular">{app.schema ? `v${app.schema.version}` : '—'} (this app reads v{app.info?.schemaRequired})</dd>
        </dl>
      </Card>
    {/if}
  </div>
</div>

{/if}

<ShortcutsDialog bind:open={shortcutsOpen} />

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
  .setting {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
  }
  .setting-label {
    font-size: var(--text-13);
    font-weight: var(--weight-medium);
  }
  .setting-hint {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .subsection {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .row-actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .model-row {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
  }
  .model-row :global(.button) {
    margin-top: 22px;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .about {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--space-2) var(--space-4);
    font-size: var(--text-13);
  }
  .about dt {
    color: var(--text-tertiary);
  }
</style>
