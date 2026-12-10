<!--
  Settings: one page, saved as you go (each change is saved on its own and
  confirmed with a toast). #/settings/topics is the topic vocabulary
  (TopicSettings), #/settings/locations the locations (LocationSettings)
  and #/settings/layout the library layout (LayoutSettings: series folders,
  written to disk, are its "I mark series folders myself" choice), each
  summarised here.
-->
<script lang="ts">
  import Moon from '@lucide/svelte/icons/moon';
  import Sun from '@lucide/svelte/icons/sun';
  import Monitor from '@lucide/svelte/icons/monitor';
  import FilePlus from '@lucide/svelte/icons/file-plus';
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
  import LoadError from '../lib/components/LoadError.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import LayoutSettings from './LayoutSettings.svelte';
  import SeriesFolders from '../lib/domain/SeriesFolders.svelte';
  import ApiKeyField from '../lib/domain/ApiKeyField.svelte';
  import ShortcutsDialog from '../lib/shell/ShortcutsDialog.svelte';
  import TopicSettings from './TopicSettings.svelte';
  import LocationSettings from './LocationSettings.svelte';
  import { bridge, chats, db } from '../lib/api';
  import { chatOffMessage, chatStatus } from '../lib/chat';
  import { app, canQuery, updateConfig } from '../lib/stores/app.svelte';
  import { href, route, setQuery } from '../lib/router.svelte';
  import { indexer } from '../lib/stores/indexer.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { confirm } from '../lib/stores/dialogs.svelte';
  import { pathPlaceholders, plural } from '../lib/format';
  import { chooseExistingDatabase, chooseNewDatabase } from '../lib/database-files';
  import { presetOf, PRESETS } from '../lib/layout';
  import type { ClaudeModel, ConfigChanges, LayoutInfo, LocationVocabulary, Theme, TopicVocabulary } from '../lib/types';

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

  // ---- Library: sermon folder (series folders: SeriesFolders)
  async function chooseSermonFolder() {
    const folder = await bridge().selectFolder('Choose your sermon folder');
    if (!folder || folder === config?.sermonFolder) return;
    await save({ sermonFolder: folder }, 'Sermon folder saved');
  }

  // ---- Database: open an existing file or start a new one
  async function openDatabase() {
    const file = await chooseExistingDatabase();
    if (file && file !== config?.databaseLocation) await save({ databaseLocation: file }, 'Library database opened');
  }

  async function newDatabase() {
    const file = await chooseNewDatabase(config?.sermonFolder);
    if (file && file !== config?.databaseLocation) {
      await save({ databaseLocation: file }, 'Database location saved: the next index run creates it');
    }
  }

  // ---- AI
  // A key being typed (not saved yet), so models can be loaded with it
  let apiKeyDraft = $state('');
  let models = $state<ClaudeModel[]>([]);
  let modelStatus = $state('');
  let prompt = $state('');
  let savedPrompt = '';
  let defaultPrompt = $state('');
  let aiLoaded = false;
  let promptError = $state<string | null>(null);

  async function loadModels() {
    modelStatus = 'Loading models…';
    let list: ClaudeModel[] = [];
    try {
      const result = await bridge().listClaudeModels(apiKeyDraft.trim() || undefined);
      list = result.success ? (result.models ?? []) : [];
      modelStatus = result.success ? 'The model used when analyzing sermons' : `Couldn’t load models: ${result.error}`;
    } catch (e) {
      modelStatus = `Couldn’t load models: ${(e as Error).message}`;
    }
    const current = config?.claudeModel;
    if (current && !list.some((m) => m.id === current)) list.push({ id: current, displayName: current });
    models = list;
  }

  async function loadPrompt() {
    promptError = null;
    try {
      const api = bridge();
      const [current, original] = await Promise.all([api.getPromptTemplate(), api.getDefaultPromptTemplate()]);
      prompt = current ?? '';
      savedPrompt = prompt;
      defaultPrompt = original ?? '';
    } catch (e) {
      promptError = (e as Error).message;
      aiLoaded = false;
    }
  }

  $effect(() => {
    if (!active || aiLoaded || !config) return;
    aiLoaded = true;
    void loadPrompt();
    void loadModels();
  });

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
    let ok = false;
    try {
      ok = await bridge().savePromptTemplate(prompt);
    } catch {
      ok = false;
    }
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
    try {
      if (!(await bridge().resetPromptTemplate())) throw new Error('not saved');
      prompt = (await bridge().getDefaultPromptTemplate()) ?? '';
      savedPrompt = prompt;
      toast.success('Prompt template reset to the default');
    } catch {
      toast.error('Couldn’t reset the prompt template');
    }
  }

  // ---- AI
  let claudeOn = $state(false);
  $effect(() => {
    claudeOn = config?.enableClaudeIntegration ?? false;
  });

  // ---- AI: Ask your library (the chat)
  let chatOn = $state(false);
  $effect(() => {
    chatOn = config?.enableChat ?? false;
  });
  // The switch can only be turned on while Claude is on and a key can be read
  const chatBlocked = $derived.by(() => {
    const status = chatStatus({ ...config, enableChat: true });
    return status.available ? null : chatOffMessage(status.reason, status.keyUnreadable);
  });
  const chatAvailable = $derived(chatStatus(config).available);
  // The loaded models, plus the saved one when the list doesn't have it
  const withSaved = (current: string | undefined) =>
    current && !modelOptions.some((o) => o.value === current) ? [...modelOptions, { value: current, label: current }] : modelOptions;
  const chatModelOptions = $derived(withSaved(config?.chatModel));
  const examineModelOptions = $derived(withSaved(config?.examineModel));
  let savedChats = $state<number | null>(null);
  $effect(() => {
    void app.dataVersion;
    if (!active || subpage) return;
    chats
      .count()
      .then((count) => (savedChats = count))
      .catch(() => (savedChats = null));
  });

  async function deleteAllChats() {
    const ok = await confirm({
      title: 'Delete all chats?',
      message: `${savedChats === 1 ? 'The saved chat' : savedChats ? `All ${plural(savedChats, 'saved chat')}` : 'Every saved chat'} on this computer will be deleted. Your library isn’t changed.`,
      confirmLabel: 'Delete all',
      danger: true,
    });
    if (!ok) return;
    try {
      const count = await chats.deleteAll();
      savedChats = 0;
      toast.success(count ? `Deleted ${plural(count, 'chat')}` : 'There were no chats to delete');
    } catch (e) {
      toast.error(`Couldn’t delete the chats: ${(e as Error).message}`);
    }
  }

  // #/settings?section=ai (from the chat's "Open Settings"): scroll to that
  // card once, then drop the query, so saving a setting or coming back to
  // Settings later doesn't jump there again
  // Loaded once: tracked, so a section asked for before the config arrived is still shown
  const configLoaded = $derived(!!app.config);
  $effect(() => {
    const section = route.name === 'settings' && !route.params[0] ? route.query.section : undefined;
    if (!active || !section || !configLoaded) return;
    requestAnimationFrame(() => document.getElementById(String(section))?.scrollIntoView?.({ block: 'start' }));
    void setQuery({ section: null }, { replace: true });
  });

  // ---- Topics (the summary; the page itself is TopicSettings)
  // Which page: kept while another view shows, so Settings › Topics stays as it was left
  let subpage = $state<'topics' | 'locations' | 'layout' | null>(null);
  $effect(() => {
    if (route.name !== 'settings') return;
    const page = route.params[0];
    subpage = page === 'topics' || page === 'locations' || page === 'layout' ? page : null;
  });

  // ---- Library layout (the summary; the page itself is LayoutSettings)
  let layoutSummary = $state<LayoutInfo | null>(null);
  let layoutSummaryError = $state<string | null>(null);
  $effect(() => {
    void app.dataVersion;
    if (!active || subpage || !canQuery()) return;
    db.getLayout()
      .then((v) => {
        layoutSummary = v;
        layoutSummaryError = null;
      })
      .catch((e: Error) => {
        layoutSummary = null;
        layoutSummaryError = e.message;
      });
  });
  const layoutLabel = $derived(
    layoutSummary?.layout ? (PRESETS.find((p) => p.id === presetOf(layoutSummary!.layout!))?.label ?? 'Custom') : null,
  );
  let topicSummary = $state<TopicVocabulary | null>(null);
  let topicSummaryError = $state<string | null>(null);
  $effect(() => {
    void app.dataVersion;
    if (!active || subpage || !canQuery()) return;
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

  // ---- Locations (the summary; the page itself is LocationSettings)
  let locationSummary = $state<LocationVocabulary | null>(null);
  let locationSummaryError = $state<string | null>(null);
  $effect(() => {
    void app.dataVersion;
    if (!active || subpage || !canQuery()) return;
    db.locationVocabulary()
      .then((v) => {
        locationSummary = v;
        locationSummaryError = null;
      })
      .catch((e: Error) => {
        locationSummary = null;
        locationSummaryError = e.message;
      });
  });

  // ---- Interface
  let shortcutsOpen = $state(false);
</script>

{#if subpage === 'topics'}
  <TopicSettings {active} />
{:else if subpage === 'locations'}
  <LocationSettings {active} />
{:else if subpage === 'layout'}
  <LayoutSettings {active} />
{:else}
<div class="view">
  <TopBar title="Settings" />
  <div class="scroll">
    {#if app.initError}
      <LoadError title="Couldn’t read the settings" message={app.initError} retry={() => location.reload()} />
    {:else if !config}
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

      <Card title="Library" id="library" description="The folder Preach It indexes, and how it is organized.">
        <TextField label="Sermon folder" value={config.sermonFolder} readonly placeholder={placeholders.folder} mono>
          {#snippet trailing()}
            <Button icon={FolderOpen} disabled={busy} title={busy ? BUSY : undefined} onclick={chooseSermonFolder}>Choose…</Button>
          {/snippet}
        </TextField>

        <div class="subsection setting">
          <div>
            <p class="setting-label">Layout{#if layoutLabel}: {layoutLabel}{/if}</p>
            <p class="setting-hint">
              {#if !canQuery()}
                {app.connected ? 'The layout can be changed once the database is upgraded. Series are the folders you mark below.' : 'No database yet: series are the folders you mark below.'}
              {:else if layoutSummaryError}
                Couldn’t load the layout: {layoutSummaryError}
              {:else if layoutSummary?.error}
                The stored layout can’t be used: choose another.
              {:else if layoutSummary?.layout?.mode === 'markers'}
                Series are the folders you mark with a .library file.
              {:else if layoutSummary}
                Places, years and series come from your folders{layoutSummary.layout?.filename.date ? ', dates from the file names' : ''}.
              {/if}
            </p>
          </div>
          {#if canQuery()}
            <Button href={href('/settings/layout')}>{layoutSummary?.layout?.mode === 'markers' ? 'Series folders and layout' : 'Change layout'}</Button>
          {/if}
        </div>
        {#if !canQuery()}
          <!-- With no database yet (or one to upgrade), series folders can still be marked: they are only files -->
          <div class="subsection">
            <p class="setting-label">Series folders</p>
            <SeriesFolders folder={config.sermonFolder} {active} />
          </div>
        {/if}
      </Card>

      <Card title="Database" id="database" description="The library database is a single file. It can live in a synced folder such as OneDrive, so another computer can open it too.">
        <TextField label="Database file" value={config.databaseLocation} readonly placeholder={placeholders.database} mono>
          {#snippet trailing()}
            <Button icon={FolderOpen} disabled={busy} title={busy ? BUSY : undefined} onclick={openDatabase}>Open…</Button>
            <Button icon={FilePlus} disabled={busy} title={busy ? BUSY : undefined} onclick={newDatabase}>New…</Button>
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

      <Card title="AI" id="ai" description="Claude can analyze each sermon for its summary, scripture, topics and points, and answer questions about your library.">
        <Switch
          label="Enable Claude integration"
          description="Claude analyzes each sermon when indexing (summary, scripture, topics, points) and answers questions in the chat. Off: documents are indexed without analysis (title, date, text and search still work), and the chat is hidden."
          bind:checked={claudeOn}
          onchange={async (on) => {
            // Back to the saved state if it couldn't be saved
            if (!(await save({ enableClaudeIntegration: on }, on ? 'Claude turned on' : 'Claude turned off'))) claudeOn = !on;
          }}
        />
        <ApiKeyField bind:draft={apiKeyDraft} onchange={loadModels} />
        <div class="model-row">
          <div class="grow">
            <Select
              label="Indexing model"
              options={modelOptions.length ? modelOptions : [{ value: config.claudeModel, label: config.claudeModel }]}
              value={config.claudeModel}
              hint={modelStatus}
              onchange={(model) => save({ claudeModel: model }, 'Model saved')}
            />
          </div>
          <Button icon={RefreshCw} iconOnly label="Reload models" onclick={loadModels} />
        </div>
        <div class="subsection chat-settings">
          <Switch
            label="Ask your library"
            description={chatBlocked ?? 'Ask questions about your sermons; Claude searches and reads the library to answer.'}
            disabled={!!chatBlocked && !chatOn}
            bind:checked={chatOn}
            onchange={async (on) => {
              if (!(await save({ enableChat: on }, on ? 'Ask your library turned on' : 'Ask your library turned off'))) chatOn = !on;
            }}
          />
          {#if chatOn && chatAvailable}
            <Select
              label="Chat model"
              options={chatModelOptions.length ? chatModelOptions : [{ value: config.chatModel, label: config.chatModel }]}
              value={config.chatModel}
              hint="Answers your questions, deciding what to search and read."
              onchange={(model) => save({ chatModel: model }, 'Model saved')}
            />
            <Select
              label="Model for checking many sermons"
              options={examineModelOptions.length ? examineModelOptions : [{ value: config.examineModel, label: config.examineModel }]}
              value={config.examineModel}
              hint="Reads each candidate sermon when a question needs many checked. A smaller model keeps deep questions cheap."
              onchange={(model) => save({ examineModel: model }, 'Model saved')}
            />
            <p class="setting-hint">What the chat reads from your library (summaries, passages of sermon text) is sent to Anthropic to answer.</p>
          {/if}
          <div class="setting">
            <div>
              <p class="setting-label">Saved chats</p>
              <p class="setting-hint">
                {#if savedChats === null}Kept on this computer, not in the library database.{:else if savedChats}{plural(savedChats, 'chat')}, kept on this computer, not in the library database.{:else}None yet.{/if}
              </p>
            </div>
            <Button variant="danger" disabled={savedChats === 0} onclick={deleteAllChats}>Delete all chats</Button>
          </div>
        </div>
        {#if promptError}
          <InlineAlert kind="danger" title="Couldn’t load the prompt template">
            {promptError}
            {#snippet actions()}<Button size="sm" onclick={() => { aiLoaded = true; void loadPrompt(); }}>Try again</Button>{/snippet}
          </InlineAlert>
        {/if}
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
            {#if !canQuery()}
              <p class="setting-hint">{app.databaseError || (app.connected && !app.schema) ? 'The database couldn’t be read.' : app.connected ? 'The database needs upgrading first.' : 'No database yet.'}</p>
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

      <Card title="Locations" id="locations" description="Where sermons were preached, one name per place.">
        <div class="setting">
          <div>
            {#if !canQuery()}
              <p class="setting-hint">{app.databaseError || (app.connected && !app.schema) ? 'The database couldn’t be read.' : app.connected ? 'The database needs upgrading first.' : 'No database yet.'}</p>
            {:else if locationSummaryError}
              <p class="setting-hint">Couldn’t load the locations: {locationSummaryError}</p>
            {:else if !locationSummary}
              <p class="setting-hint">Loading…</p>
            {:else}
              <p class="setting-label">{plural(locationSummary.locations.length, 'location')}</p>
              <p class="setting-hint">
                {#if locationSummary.suggestions.length}
                  <Badge kind="warning">{plural(locationSummary.suggestions.length, 'suggested merge')}</Badge>
                {:else}
                  Each place has one name.
                {/if}
              </p>
            {/if}
          </div>
          <Button href={href('/settings/locations')}>Manage locations</Button>
        </div>
      </Card>

      <Card title="Interface" id="interface">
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
  .chat-settings {
    gap: var(--space-3);
    padding-top: var(--space-4);
    border-top: 1px solid var(--border-default);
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
