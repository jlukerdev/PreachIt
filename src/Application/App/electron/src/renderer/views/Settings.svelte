<!--
  Settings: three tabs, saved as you go (each change is saved on its own and
  confirmed with a toast). The tab is in the address: #/settings/general
  (also #/settings), #/settings/library and #/settings/ai. The Library tab
  summarises the library's own pages, #/settings/layout (LayoutSettings:
  series folders, written to disk, are its "I mark series folders myself"
  choice), #/settings/topics (TopicSettings) and #/settings/locations
  (LocationSettings), whose breadcrumbs lead back to it.
-->
<script lang="ts">
  import Moon from '@lucide/svelte/icons/moon';
  import Sun from '@lucide/svelte/icons/sun';
  import Monitor from '@lucide/svelte/icons/monitor';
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
  import Tabs from '../lib/components/Tabs.svelte';
  import Badge from '../lib/components/Badge.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import LoadError from '../lib/components/LoadError.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import LayoutSettings from './LayoutSettings.svelte';
  import LibraryBackups from '../lib/domain/LibraryBackups.svelte';
  import SeriesFolders from '../lib/domain/SeriesFolders.svelte';
  import ApiKeyField from '../lib/domain/ApiKeyField.svelte';
  import ShortcutsDialog from '../lib/shell/ShortcutsDialog.svelte';
  import TopicSettings from './TopicSettings.svelte';
  import LocationSettings from './LocationSettings.svelte';
  import { bridge, chats, db } from '../lib/api';
  import { chatOffMessage, chatStatus } from '../lib/chat';
  import { adoptConfig, app, canQuery, updateConfig } from '../lib/stores/app.svelte';
  import { href, navigate, route } from '../lib/router.svelte';
  import { indexer } from '../lib/stores/indexer.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { confirm } from '../lib/stores/dialogs.svelte';
  import { plural } from '../lib/format';
  import { chooseLibraryFolder, type ChosenLibrary } from '../lib/library-folder';
  import { presetOf, PRESETS } from '../lib/layout';
  import { migration, organizeFolder } from '../lib/stores/migration.svelte';
  import { settingsPage, SETTINGS_TABS, type SettingsTab } from '../lib/settings-tabs';
  import type { ClaudeModel, ConfigChanges, LayoutInfo, LocationVocabulary, Theme, TopicVocabulary } from '../lib/types';

  let { active }: { active: boolean } = $props();

  const config = $derived(app.config);
  const busy = $derived(indexer.running);
  const BUSY = 'Unavailable while the indexer is running';

  // ---- Which page and tab: kept while another view shows, so Settings is as it was left
  let subpage = $state<'topics' | 'locations' | 'layout' | null>(null);
  let tab = $state<SettingsTab>('general');
  $effect(() => {
    if (route.name !== 'settings') return;
    const page = settingsPage(route.params[0]);
    if (page.kind === 'subpage') {
      subpage = page.name;
    } else {
      subpage = null;
      tab = page.name;
    }
  });
  // Clicking a tab adds a history entry; moving through them with the arrow keys replaces it
  const onTab = (next: SettingsTab, how: { keyboard: boolean }) => void navigate(`/settings/${next}`, { replace: how.keyboard });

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

  // ---- General: appearance
  const THEME_OPTIONS: Array<{ value: Theme; label: string; icon: typeof Moon }> = [
    { value: 'dark', label: 'Dark', icon: Moon },
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'system', label: 'System', icon: Monitor },
  ];
  let shortcutsOpen = $state(false);

  // ---- Library: the library folder
  const old = $derived(app.library?.kind === 'old');
  const organizing = $derived(!!migration.status && migration.status.step !== 'done');
  let choosing = $state(false);
  let refused = $state<Extract<ChosenLibrary, { kind: 'refused' }> | null>(null);
  async function chooseLibrary() {
    choosing = true;
    refused = null;
    try {
      const chosen = await chooseLibraryFolder();
      if (chosen?.kind === 'refused') refused = chosen;
      else if (chosen) toast.success(chosen.kind === 'created' ? 'Library created' : 'Library opened');
    } finally {
      choosing = false;
    }
  }

  async function reopenOlder() {
    choosing = true;
    refused = null;
    try {
      await adoptConfig(await db.reopenOlderLibrary());
      toast.success('Library opened');
    } catch (e) {
      toast.error(`Couldn’t open the library: ${(e as Error).message}`);
    } finally {
      choosing = false;
    }
  }

  // An older library's documents have moved: its database is kept apart from them
  async function chooseSermonFolder() {
    const folder = await bridge().selectFolder('Choose your sermon folder');
    if (!folder || folder === config?.sermonFolder) return;
    await save({ sermonFolder: folder }, 'Sermon folder saved');
  }

  // ---- Library: the summaries of layout, topics and locations (their pages are subpages)
  const libraryShown = $derived(active && !subpage && tab === 'library');
  let layoutSummary = $state<LayoutInfo | null>(null);
  let layoutSummaryError = $state<string | null>(null);
  $effect(() => {
    void app.dataVersion;
    if (!libraryShown || !canQuery()) return;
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
    if (!libraryShown || !canQuery()) return;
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

  let locationSummary = $state<LocationVocabulary | null>(null);
  let locationSummaryError = $state<string | null>(null);
  $effect(() => {
    void app.dataVersion;
    if (!libraryShown || !canQuery()) return;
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
  // Why a summary can't be shown: no database, or one that can't be read yet
  const noDatabase = $derived(
    app.databaseError || (app.connected && !app.schema) ? 'The database couldn’t be read.' : app.connected ? 'The database needs upgrading first.' : 'No database yet.',
  );

  // ---- AI
  const aiShown = $derived(active && !subpage && tab === 'ai');
  let claudeOn = $state(false);
  $effect(() => {
    claudeOn = config?.enableClaudeIntegration ?? false;
  });

  // A key being typed (not saved yet), so models can be loaded with it
  let apiKeyDraft = $state('');
  let models = $state<ClaudeModel[]>([]);
  let modelStatus = $state('');
  let prompt = $state('');
  let savedPrompt = '';
  // The text being saved, so a blur and leaving the tab don't save it twice
  let savingPrompt: string | null = null;
  let defaultPrompt = $state('');
  let aiLoaded = false;
  let promptError = $state<string | null>(null);

  async function loadModels() {
    modelStatus = 'Loading models…';
    let list: ClaudeModel[] = [];
    try {
      const result = await bridge().listClaudeModels(apiKeyDraft.trim() || undefined);
      list = result.success ? (result.models ?? []) : [];
      modelStatus = result.success ? 'Reads each sermon when indexing.' : `Couldn’t load models: ${result.error}`;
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
    if (!aiShown || aiLoaded || !config) return;
    aiLoaded = true;
    void loadPrompt();
    void loadModels();
  });

  // Leaving the AI tab (another tab, a subpage, another view) unmounts it, and
  // the prompt field's blur may not come first: save an edit here, and drop a
  // key typed but not saved, whose field forgets it
  $effect(() => {
    if (!aiShown) return;
    return () => {
      void savePrompt();
      apiKeyDraft = '';
    };
  });

  const modelOptions = $derived(
    models.map((m) => ({ value: m.id, label: m.displayName && m.displayName !== m.id ? `${m.displayName} (${m.id})` : m.id })),
  );
  const customPrompt = $derived(prompt.trim() !== '' && prompt !== defaultPrompt);

  async function savePrompt() {
    if (prompt === savedPrompt || prompt === savingPrompt) return;
    if (!prompt.trim()) {
      toast.error('The prompt template can’t be empty. Use Reset to go back to the default.');
      return;
    }
    if (!prompt.includes('{text}')) {
      toast.warning('The template has no {text} placeholder, so Claude won’t see the sermon.');
    }
    const text = prompt;
    savingPrompt = text;
    let ok = false;
    try {
      ok = await bridge().savePromptTemplate(text);
    } catch {
      ok = false;
    } finally {
      savingPrompt = null;
    }
    if (ok) {
      savedPrompt = text;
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
    if (!aiShown) return;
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
</script>

{#snippet general()}
  <Card title="Appearance" id="appearance">
    <div class="setting">
      <div>
        <p class="setting-label">Theme</p>
        <p class="setting-hint">System follows your {app.info?.platform === 'darwin' ? 'macOS' : 'system'} appearance.</p>
      </div>
      <SegmentedControl label="Theme" options={THEME_OPTIONS} value={config!.theme} onchange={(theme) => save({ theme }, 'Theme saved')} />
    </div>
    <div class="setting">
      <div>
        <p class="setting-label">Keyboard shortcuts</p>
        <p class="setting-hint">Every shortcut, by where it works.</p>
      </div>
      <Button variant="secondary" onclick={() => (shortcutsOpen = true)}>Show shortcuts</Button>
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
{/snippet}

{#snippet library()}
  <Card
    title="Library folder"
    id="files"
    description={old ? 'The folder of sermon documents this library was made from.' : 'Everything is in this folder: your sermons, the Inbox and the library database.'}
  >
    {#if old}
      <TextField label="Sermon folder" value={config!.sermonFolder} readonly placeholder="No folder chosen" mono>
        {#snippet trailing()}
          <Button icon={FolderOpen} disabled={busy} title={busy ? BUSY : undefined} onclick={chooseSermonFolder}>Choose…</Button>
        {/snippet}
      </TextField>
      <p class="setting-hint">Its database is {config!.databaseLocation}.</p>
      <div class="setting divided">
        <div>
          <p class="setting-label">Reorganize library</p>
          <p class="setting-hint">Copies your sermons into a new folder, by year and series, so new ones can be filed from an Inbox. This library isn’t changed.</p>
        </div>
        {#if organizing}
          <Button href="#/organize">Continue</Button>
        {:else}
          <Button disabled={busy || migration.starting || !!app.library?.problem} title={busy ? BUSY : undefined} onclick={() => organizeFolder()}>{migration.starting ? 'Looking at it…' : 'Reorganize…'}</Button>
        {/if}
      </div>
      <div class="setting divided">
        <div>
          <p class="setting-label">Another library</p>
          <p class="setting-hint">Open a library in the new structure, or start one in an empty folder. This one isn’t changed, and you can come back to it here.</p>
        </div>
        <Button icon={FolderOpen} disabled={busy || choosing} title={busy ? BUSY : undefined} onclick={chooseLibrary}>Open or create…</Button>
      </div>
    {:else}
      <TextField label="Library folder" value={config!.sermonFolder} readonly placeholder="No library chosen" mono>
        {#snippet trailing()}
          <Button icon={FolderOpen} disabled={busy || choosing} title={busy ? BUSY : undefined} onclick={chooseLibrary}>Open or create…</Button>
        {/snippet}
      </TextField>
      <p class="setting-hint">Choose another library, or an empty folder to start a new one. In a synced folder such as OneDrive, another computer can open the same library: use it on one computer at a time.</p>
      {#if config!.olderLibrary}
        <div class="setting divided">
          <div>
            <p class="setting-label">Your older library</p>
            <p class="setting-hint">{config!.olderLibrary.sermonFolder}</p>
          </div>
          <Button disabled={busy || choosing} title={busy ? BUSY : undefined} onclick={reopenOlder}>Open it again</Button>
        </div>
      {/if}
    {/if}
    {#if app.library?.problem}
      <InlineAlert kind="warning" title={app.library.problem === 'folder-missing' ? 'This folder isn’t there' : 'The library database isn’t there'}>
        If it is synced, it may not have arrived yet.
      </InlineAlert>
    {/if}
    {#if organizing && !old}
      <InlineAlert kind="info" title="A library is being reorganized">
        {migration.status!.folder}
        {#snippet actions()}<Button size="sm" href="#/organize">Continue</Button>{/snippet}
      </InlineAlert>
    {/if}
    {#if refused}
      <InlineAlert kind="warning" live title={refused.title}>
        {refused.message}
        {#snippet actions()}
          {#if refused?.organize && !organizing}
            {@const folder = refused.organize}
            <Button size="sm" disabled={busy || migration.starting} onclick={() => organizeFolder(folder)}>Copy into a new library…</Button>
          {/if}
        {/snippet}
      </InlineAlert>
    {/if}
  </Card>

  <Card title="Organize" id="organize" description={old ? 'How the library is arranged, and the names it uses for topics and places.' : 'The names the library uses for topics and places.'}>
    {#if old}
      <div class="setting">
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
          <SeriesFolders folder={config!.sermonFolder} {active} />
        </div>
      {/if}
    {/if}

    <div class="setting" class:divided={old}>
      <div>
        <p class="setting-label">Topics</p>
        <p class="setting-hint">
          {#if !canQuery()}
            {noDatabase}
          {:else if topicSummaryError}
            Couldn’t load the topics: {topicSummaryError}
          {:else if !topicSummary}
            Loading…
          {:else if topicSummary.curated}
            {plural(topicSummary.topicCount, 'topic')} in {plural(topicSummary.groups.length, 'group')}.
            {#if topicSummary.pendingSuggestions}<Badge kind="warning">{topicSummary.pendingSuggestions} to review</Badge>{:else}Nothing to review.{/if}
          {:else}
            {plural(topicSummary.topicCount, 'topic')} from indexing, not yet consolidated into a short grouped list.
          {/if}
        </p>
      </div>
      <Button href={href('/settings/topics')}>Manage topics</Button>
    </div>

    <div class="setting divided">
      <div>
        <p class="setting-label">Locations</p>
        <p class="setting-hint">
          {#if !canQuery()}
            {noDatabase}
          {:else if locationSummaryError}
            Couldn’t load the locations: {locationSummaryError}
          {:else if !locationSummary}
            Loading…
          {:else}
            {plural(locationSummary.locations.length, 'location')}.
            {#if locationSummary.suggestions.length}<Badge kind="warning">{plural(locationSummary.suggestions.length, 'suggested merge')}</Badge>{:else}Each place has one name.{/if}
          {/if}
        </p>
      </div>
      <Button href={href('/settings/locations')}>Manage locations</Button>
    </div>
  </Card>

  <LibraryBackups active={libraryShown} />
{/snippet}

{#snippet ai()}
  <Card title="Claude" id="claude" description="Claude can analyze each sermon as it is indexed, and answer questions about your library.">
    <Switch
      label="Enable Claude integration"
      description="On: Claude adds a summary, scripture, topics and points to each sermon when indexing, and the chat can be turned on. Off: documents are still indexed (title, date, text and search work) without analysis, and the chat is hidden."
      bind:checked={claudeOn}
      onchange={async (on) => {
        // Back to the saved state if it couldn't be saved
        if (!(await save({ enableClaudeIntegration: on }, on ? 'Claude turned on' : 'Claude turned off'))) claudeOn = !on;
      }}
    />
    <ApiKeyField bind:draft={apiKeyDraft} onchange={loadModels} />
  </Card>

  <Card title="Indexing" id="indexing-ai" description="How Claude reads each sermon when indexing.">
    <div class="model-row">
      <div class="grow">
        <Select
          label="Indexing model"
          options={modelOptions.length ? modelOptions : [{ value: config!.claudeModel, label: config!.claudeModel }]}
          value={config!.claudeModel}
          hint={modelStatus}
          onchange={(model) => save({ claudeModel: model }, 'Model saved')}
        />
      </div>
      <Button icon={RefreshCw} iconOnly label="Reload models" onclick={loadModels} />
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

  <Card title="Chat" id="chat" description="Ask your library: a chat in which Claude searches and reads your library to answer questions about your sermons.">
    <Switch
      label="Ask your library"
      description={chatBlocked ?? 'Adds Ask to the sidebar.'}
      disabled={!!chatBlocked && !chatOn}
      bind:checked={chatOn}
      onchange={async (on) => {
        if (!(await save({ enableChat: on }, on ? 'Ask your library turned on' : 'Ask your library turned off'))) chatOn = !on;
      }}
    />
    {#if chatOn && chatAvailable}
      <Select
        label="Chat model"
        options={chatModelOptions.length ? chatModelOptions : [{ value: config!.chatModel, label: config!.chatModel }]}
        value={config!.chatModel}
        hint="Answers your questions, deciding what to search and read."
        onchange={(model) => save({ chatModel: model }, 'Model saved')}
      />
      <Select
        label="Model for checking many sermons"
        options={examineModelOptions.length ? examineModelOptions : [{ value: config!.examineModel, label: config!.examineModel }]}
        value={config!.examineModel}
        hint="Reads each candidate sermon when a question needs many checked. A smaller model keeps deep questions cheap."
        onchange={(model) => save({ examineModel: model }, 'Model saved')}
      />
      <p class="setting-hint">What the chat reads from your library (summaries, passages of sermon text) is sent to Anthropic to answer.</p>
    {/if}
    <div class="setting divided">
      <div>
        <p class="setting-label">Saved chats</p>
        <p class="setting-hint">
          {#if savedChats === null}Kept on this computer, not in the library database.{:else if savedChats}{plural(savedChats, 'chat')}, kept on this computer, not in the library database.{:else}None yet.{/if}
        </p>
      </div>
      <Button variant="danger" disabled={savedChats === 0} onclick={deleteAllChats}>Delete all chats</Button>
    </div>
  </Card>
{/snippet}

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
      <Tabs label="Settings" tabs={SETTINGS_TABS} bind:value={tab} onchange={onTab}>
        {#snippet children(current)}
          <div class="panel">
            {#if current === 'library'}
              {@render library()}
            {:else if current === 'ai'}
              {@render ai()}
            {:else}
              {@render general()}
            {/if}
          </div>
        {/snippet}
      </Tabs>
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
    padding: var(--space-4) var(--space-6) var(--space-6);
    max-width: 880px;
  }
  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .setting {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
  }
  .divided {
    padding-top: var(--space-4);
    border-top: 1px solid var(--border-default);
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
