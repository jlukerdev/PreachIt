<!--
  Settings › Topics (#/settings/topics): the topic vocabulary and how it
  grows.
  - Vocabulary: groups (order, rename, delete) and topics (rename, regroup,
    describe, aliases, merge, delete), each change saved on its own.
  - Review: names the indexer met that no topic or alias covers (approve as
    a new topic, map to an existing one, or reject).
  - Consolidation: ask Claude (one call, through the indexer) for a short
    grouped list made from every theme and category, review what it would
    give, then apply it (the indexer backs the database up first).
-->
<script lang="ts">
  import Plus from '@lucide/svelte/icons/plus';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Trash from '@lucide/svelte/icons/trash-2';
  import Sparkles from '@lucide/svelte/icons/sparkles';
  import FolderOpen from '@lucide/svelte/icons/folder-open';
  import TopBar from '../lib/shell/TopBar.svelte';
  import Breadcrumbs from '../lib/components/Breadcrumbs.svelte';
  import Tabs from '../lib/components/Tabs.svelte';
  import Card from '../lib/components/Card.svelte';
  import Button from '../lib/components/Button.svelte';
  import Badge from '../lib/components/Badge.svelte';
  import Chip from '../lib/components/Chip.svelte';
  import Dialog from '../lib/components/Dialog.svelte';
  import Disclosure from '../lib/components/Disclosure.svelte';
  import TextField from '../lib/components/TextField.svelte';
  import Textarea from '../lib/components/Textarea.svelte';
  import Select from '../lib/components/Select.svelte';
  import Combobox from '../lib/components/Combobox.svelte';
  import SearchField from '../lib/components/SearchField.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import LoadError from '../lib/components/LoadError.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import LibraryState from './LibraryState.svelte';
  import { db, topicAdmin } from '../lib/api';
  import { app, canQuery, invalidate } from '../lib/stores/app.svelte';
  import { indexer, runTopicStep, EDIT_BLOCKED_REASON } from '../lib/stores/indexer.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { confirm } from '../lib/stores/dialogs.svelte';
  import { href } from '../lib/router.svelte';
  import { topicsHref } from '../lib/topic-links';
  import { formatDateTime, plural } from '../lib/format';
  import type { ProposalFile, TopicSuggestion, TopicSummary, TopicVocabulary } from '../lib/types';

  let { active }: { active: boolean } = $props();

  type Tab = 'vocabulary' | 'review' | 'consolidate';
  let tab = $state<Tab>('vocabulary');

  const busy = $derived(indexer.running);

  // ---- data: the vocabulary, the review queue, the proposal file
  let vocabulary = $state<TopicVocabulary | null>(null);
  let suggestions = $state<{ pending: TopicSuggestion[]; rejected: string[] } | null>(null);
  let proposal = $state<ProposalFile | null>(null);
  let error = $state<string | null>(null);
  // The proposal file is read apart: a broken one only affects Consolidation
  let proposalError = $state<string | null>(null);

  let request = 0;
  $effect(() => {
    void app.dataVersion;
    if (!active || !canQuery()) return;
    const mine = ++request;
    Promise.allSettled([
      Promise.all([db.listTopics({ includeArchived: true }), db.topicSuggestions()]),
      db.proposal(),
    ]).then(([lists, file]) => {
      if (mine !== request) return;
      if (lists.status === 'fulfilled') {
        [vocabulary, suggestions] = lists.value;
        error = null;
      } else {
        error = (lists.reason as Error).message;
      }
      if (file.status === 'fulfilled') {
        proposal = file.value;
        proposalError = null;
      } else {
        proposalError = (file.reason as Error).message;
      }
    });
  });

  // A first visit before any consolidation opens on Consolidation
  let tabChosen = false;
  $effect(() => {
    if (tabChosen || !vocabulary) return;
    tabChosen = true;
    if (!vocabulary.curated) tab = 'consolidate';
  });

  /** Run a write, then refresh everything; false if it failed */
  async function write(action: () => Promise<unknown>, done?: string): Promise<boolean> {
    if (busy) {
      toast.error(`${EDIT_BLOCKED_REASON}.`);
      return false;
    }
    try {
      await action();
      invalidate();
      if (done) toast.success(done);
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  }

  const allTopics = $derived(vocabulary ? [...vocabulary.groups.flatMap((g) => g.topics), ...vocabulary.ungrouped] : []);
  const groupOptions = $derived([
    { value: '', label: 'No group' },
    ...(vocabulary?.groups ?? []).map((g) => ({ value: String(g.id), label: g.name })),
  ]);
  const topicOptions = $derived(
    [...allTopics].sort((a, b) => a.name.localeCompare(b.name)).map((t) => ({ value: String(t.id), label: t.name, count: t.count })),
  );

  // ---- Vocabulary
  let filter = $state('');
  const fold = (s: string) => s.toLowerCase();
  const matches = (t: TopicSummary) => {
    const words = fold(filter).split(/\s+/).filter(Boolean);
    const hay = fold([t.name, ...t.aliases].join(' '));
    return words.every((w) => hay.includes(w));
  };
  const sections = $derived.by(() => {
    if (!vocabulary) return [];
    const list: Array<{ id: number | null; name: string; description: string | null; topics: TopicSummary[] }> = vocabulary.groups.map((g) => ({
      id: g.id,
      name: g.name,
      description: g.description,
      topics: g.topics.filter(matches),
    }));
    list.push({ id: null, name: 'No group', description: null, topics: vocabulary.ungrouped.filter(matches) });
    return list.filter((s) => s.id !== null || s.topics.length);
  });

  async function moveGroup(id: number, delta: number) {
    if (!vocabulary) return;
    const ids = vocabulary.groups.map((g) => g.id);
    const from = ids.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    await write(() => topicAdmin.reorderGroups(ids));
  }

  async function deleteGroup(id: number, name: string, count: number) {
    const ok = await confirm({
      title: `Delete the group “${name}”?`,
      message: count ? `Its ${plural(count, 'topic')} stay, without a group.` : 'It has no topics.',
      confirmLabel: 'Delete group',
      danger: true,
    });
    if (ok) await write(() => topicAdmin.deleteGroup(id), `Deleted the group “${name}”`);
  }

  // Group dialog (new or rename)
  let groupDialog = $state(false);
  let groupEditing = $state<number | null>(null);
  let groupDraft = $state({ name: '', description: '' });
  function openGroup(group?: { id: number; name: string; description: string | null }) {
    groupEditing = group?.id ?? null;
    groupDraft = { name: group?.name ?? '', description: group?.description ?? '' };
    groupDialog = true;
  }
  async function saveGroup(event?: Event) {
    event?.preventDefault();
    const fields = { name: groupDraft.name, description: groupDraft.description || null };
    const id = groupEditing;
    const ok = id === null
      ? await write(() => topicAdmin.createGroup(fields), `Added the group “${groupDraft.name.trim()}”`)
      : await write(() => topicAdmin.updateGroup(id, fields), 'Group saved');
    if (ok) groupDialog = false;
  }

  // New topic dialog
  let newTopicDialog = $state(false);
  let newTopic = $state({ name: '', group: '' });
  function openNewTopic(groupId: number | null = null) {
    newTopic = { name: '', group: groupId === null ? '' : String(groupId) };
    newTopicDialog = true;
  }
  async function saveNewTopic(event?: Event) {
    event?.preventDefault();
    const name = newTopic.name.trim();
    const ok = await write(
      () => topicAdmin.createTopic({ name, groupId: newTopic.group ? Number(newTopic.group) : null }),
      `Added the topic “${name}”`,
    );
    if (ok) newTopicDialog = false;
  }

  // Topic dialog: everything about one topic
  let topicDialog = $state(false);
  let editingId = $state<number | null>(null);
  let topicDraft = $state({ name: '', group: '', description: '' });
  let newAlias = $state('');
  let mergeTarget = $state<string | null>(null);
  const editing = $derived(allTopics.find((t) => t.id === editingId) ?? null);
  function openTopic(topic: TopicSummary) {
    editingId = topic.id;
    topicDraft = { name: topic.name, group: topic.groupId === null ? '' : String(topic.groupId), description: topic.description ?? '' };
    newAlias = '';
    mergeTarget = null;
    topicDialog = true;
  }
  // Closed when the topic goes away (merged, deleted, re-applied)
  $effect(() => {
    if (topicDialog && vocabulary && editingId !== null && !editing) topicDialog = false;
  });
  // Applying a vocabulary hands topic ids out again: an open dialog or a
  // chosen mapping target could now mean another topic, so drop them
  let appliedAt: string | null | undefined;
  $effect(() => {
    if (!vocabulary) return;
    const now = vocabulary.appliedAt;
    if (appliedAt !== undefined && now !== appliedAt) {
      topicDialog = false;
      editingId = null;
      mapChoice = {};
    }
    appliedAt = now;
  });
  const topicChanged = $derived(
    !!editing &&
      (topicDraft.name.trim() !== editing.name ||
        topicDraft.group !== (editing.groupId === null ? '' : String(editing.groupId)) ||
        topicDraft.description.trim() !== (editing.description ?? '')),
  );
  async function saveTopic(event?: Event) {
    event?.preventDefault();
    if (!editing || !topicChanged) return;
    const id = editing.id;
    const renamed = topicDraft.name.trim() !== editing.name;
    const ok = await write(
      () =>
        topicAdmin.updateTopic(id, {
          name: topicDraft.name,
          groupId: topicDraft.group ? Number(topicDraft.group) : null,
          description: topicDraft.description.trim() || null,
        }),
      renamed ? `Renamed to “${topicDraft.name.trim()}”; the old name is kept as an alias` : 'Topic saved',
    );
    if (ok) topicDialog = false;
  }
  async function addAlias() {
    if (!editing || !newAlias.trim()) return;
    const id = editing.id;
    if (await write(() => topicAdmin.addAlias(id, newAlias), `“${newAlias.trim()}” now means ${editing.name}`)) newAlias = '';
  }
  async function removeAlias(alias: string) {
    if (!editing) return;
    const id = editing.id;
    await write(() => topicAdmin.removeAlias(id, alias), `Removed the alias “${alias}”`);
  }
  async function mergeTopic() {
    if (!editing || !mergeTarget) return;
    const source = editing;
    const target = allTopics.find((t) => String(t.id) === mergeTarget);
    if (!target) return;
    const ok = await confirm({
      title: `Merge “${source.name}” into “${target.name}”?`,
      message: `Its ${plural(source.count, 'sermon')} get “${target.name}”, and “${source.name}” becomes an alias of it.`,
      confirmLabel: 'Merge',
    });
    if (ok && (await write(() => topicAdmin.mergeTopics(source.id, target.id), `Merged into “${target.name}”`))) topicDialog = false;
  }
  async function deleteTopic() {
    if (!editing) return;
    const topic = editing;
    const ok = await confirm({
      title: `Delete the topic “${topic.name}”?`,
      message: topic.count
        ? `${plural(topic.count, 'sermon')} lose this topic, and its aliases are removed. The names Claude used for it go to Review. To keep the sermons tagged, merge it into another topic instead.`
        : 'Its aliases are removed too.',
      confirmLabel: 'Delete topic',
      danger: true,
    });
    if (ok && (await write(() => topicAdmin.deleteTopic(topic.id), `Deleted “${topic.name}”`))) topicDialog = false;
  }

  // ---- Review
  let approveDialog = $state(false);
  let approving = $state({ name: '', topicName: '', group: '' });
  let mapChoice = $state<Record<string, string | null>>({});
  function openApprove(name: string) {
    approving = { name, topicName: name, group: '' };
    approveDialog = true;
  }
  async function approve(event?: Event) {
    event?.preventDefault();
    const { name, topicName, group } = approving;
    const ok = await write(
      () => topicAdmin.approve(name, { topicName: topicName.trim() || name, groupId: group ? Number(group) : null }),
      `Added the topic “${topicName.trim() || name}”`,
    );
    if (ok) approveDialog = false;
  }
  async function mapTo(name: string) {
    const target = allTopics.find((t) => String(t.id) === mapChoice[name]);
    if (!target) return;
    if (await write(() => topicAdmin.map(name, target.id), `“${name}” now means ${target.name}`)) delete mapChoice[name];
  }
  const reject = (name: string) => write(() => topicAdmin.reject(name), `Rejected “${name}”: it won’t be suggested again`);
  const unreject = (name: string) => write(() => topicAdmin.unreject(name), `“${name}” can be suggested again`);

  // ---- Consolidation
  const preview = $derived(proposal?.preview ?? null);
  const running = $derived(indexer.running && indexer.topicStep !== null);
  const claudeReady = $derived(!!app.config?.enableClaudeIntegration && !!app.config?.hasApiKey);

  async function applyProposal() {
    if (!preview) return;
    const ok = await confirm({
      title: 'Apply these topics?',
      message:
        `The topic list is replaced by these ${plural(preview.stats.topics, 'topic')} in ${plural(preview.stats.groups, 'group')}, ` +
        'and every sermon is re-tagged from its stored themes (no Claude calls). Topics you chose for a sermon are kept where they still exist. ' +
        (vocabulary?.curated
          ? 'Changes made here since the last apply (new or renamed topics, groups) are replaced by the file; names you mapped to a topic are kept. '
          : '') +
        'The database is backed up first.',
      confirmLabel: 'Apply',
    });
    if (ok) await runTopicStep('apply');
  }

  async function discardProposal() {
    const ok = await confirm({
      title: 'Discard the proposal?',
      message: 'The proposal file is deleted. The topics in use don’t change.',
      confirmLabel: 'Discard',
      danger: true,
    });
    if (!ok) return;
    try {
      await topicAdmin.discardProposal();
      proposal = await db.proposal();
      toast.info('Proposal discarded');
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function revealProposal() {
    try {
      await topicAdmin.revealProposal();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  const tabs = $derived([
    { id: 'vocabulary' as Tab, label: 'Vocabulary', count: vocabulary?.topicCount },
    { id: 'review' as Tab, label: 'Review', count: suggestions?.pending.length },
    { id: 'consolidate' as Tab, label: 'Consolidation' },
  ]);
</script>

{#snippet crumbs()}
  <Breadcrumbs items={[{ label: 'Settings', href: href('/settings') }, { label: 'Library', href: href('/settings/library') }, { label: 'Topics' }]} />
{/snippet}

<div class="view">
  <TopBar title="Topics" above={crumbs} />
  <LibraryState>
    <div class="scroll">
      {#if busy && !running}
        <InlineAlert kind="warning">{EDIT_BLOCKED_REASON}: topics can be changed when it finishes.</InlineAlert>
      {/if}
      {#if error}
        <LoadError title="Couldn’t load the topics" message={error} stale={!!vocabulary && !!suggestions} />
      {/if}
      {#if error && (!vocabulary || !suggestions)}
        <span></span>
      {:else if !vocabulary || !suggestions}
        <Skeleton lines={8} height="28px" />
      {:else}
        <p class="status">
          {#if vocabulary.curated}
            <Badge kind="success">Curated</Badge>
            {plural(vocabulary.topicCount, 'topic')} in {plural(vocabulary.groups.length, 'group')}{#if vocabulary.appliedAt}, applied {formatDateTime(vocabulary.appliedAt)}{/if}.
            New names Claude uses are held for review instead of becoming topics.
          {:else}
            <Badge kind="warning">Not consolidated</Badge>
            {plural(vocabulary.topicCount, 'topic')}, straight from the themes and categories Claude gave when indexing.
          {/if}
        </p>

        <Tabs label="Topic settings" {tabs} bind:value={tab}>
          {#snippet children(current)}
            {#if !vocabulary || !suggestions}
              <span></span>
            {:else if current === 'vocabulary'}
              <div class="panel">
                <div class="toolbar">
                  <div class="filter"><SearchField label="Filter topics" placeholder="Filter topics and aliases…" bind:value={filter} /></div>
                  <Button icon={Plus} disabled={busy} onclick={() => openNewTopic()}>New topic</Button>
                  <Button variant="ghost" icon={Plus} disabled={busy} onclick={() => openGroup()}>New group</Button>
                </div>
                {#if vocabulary.topicCount === 0}
                  <EmptyState title="No topics yet" compact>Topics come from indexing with Claude turned on.</EmptyState>
                {/if}
                {#each sections as section, index (section.id ?? 'none')}
                  <section class="group" aria-label={section.name}>
                    <header class="group-head">
                      <h2>{section.name} <span class="subtle tabular">{section.topics.length}</span></h2>
                      {#if section.id !== null}
                        {@const id = section.id}
                        <div class="group-actions">
                          <Button variant="ghost" size="sm" icon={ArrowUp} iconOnly label="Move {section.name} up" disabled={busy || index === 0} onclick={() => moveGroup(id, -1)} />
                          <Button variant="ghost" size="sm" icon={ArrowDown} iconOnly label="Move {section.name} down" disabled={busy || index >= vocabulary.groups.length - 1} onclick={() => moveGroup(id, 1)} />
                          <Button variant="ghost" size="sm" icon={Plus} iconOnly label="New topic in {section.name}" disabled={busy} onclick={() => openNewTopic(id)} />
                          <Button variant="ghost" size="sm" icon={Pencil} iconOnly label="Rename {section.name}" disabled={busy} onclick={() => openGroup({ id, name: section.name, description: section.description })} />
                          <Button variant="ghost" size="sm" icon={Trash} iconOnly label="Delete {section.name}" disabled={busy} onclick={() => deleteGroup(id, section.name, vocabulary?.groups.find((g) => g.id === id)?.topics.length ?? 0)} />
                        </div>
                      {/if}
                    </header>
                    {#if section.description}<p class="subtle small">{section.description}</p>{/if}
                    {#if section.topics.length}
                      <ul class="topic-list">
                        {#each section.topics as topic (topic.id)}
                          <li>
                            <button type="button" class="topic-row" disabled={busy} title={busy ? EDIT_BLOCKED_REASON : undefined} onclick={() => openTopic(topic)}>
                              <span class="name">{topic.name}</span>
                              {#if topic.aliases.length}<span class="subtle small">{plural(topic.aliases.length, 'alias', 'aliases')}</span>{/if}
                              <span class="count tabular" title="Sermons">{topic.count}</span>
                            </button>
                          </li>
                        {/each}
                      </ul>
                    {:else}
                      <p class="subtle small">{filter ? 'None match.' : 'No topics.'}</p>
                    {/if}
                  </section>
                {/each}
              </div>
            {:else if current === 'review'}
              <div class="panel">
                <p class="subtle small">
                  {#if vocabulary.curated}
                    When Claude tags a sermon with a name outside the topic list, or suggests a new topic, the name waits here.
                    The sermon keeps its other topics meanwhile.
                  {:else}
                    Names wait here once the topics have been consolidated. Until then every new name becomes a topic.
                  {/if}
                </p>
                {#if suggestions.pending.length === 0}
                  <EmptyState title="Nothing to review" compact />
                {:else}
                  <ul class="review">
                    {#each suggestions.pending as s (s.name)}
                      <li class="suggestion">
                        <div class="suggestion-head">
                          <strong>{s.name}</strong>
                          {#if s.origins.includes('suggested')}<Badge kind="info">Suggested</Badge>{/if}
                          {#if s.origins.includes('unknown')}<Badge>Not in the list</Badge>{/if}
                          <span class="subtle small">{plural(s.sermons.length, 'sermon')} · first seen {formatDateTime(s.firstSeen)}</span>
                        </div>
                        <p class="small sermons">
                          {#each s.sermons.slice(0, 5) as sermon, i (sermon.id)}{#if i > 0}{', '}{/if}<a href={href('/sermons', { id: sermon.id })}>{sermon.title}</a>{/each}{#if s.sermons.length > 5}{` and ${s.sermons.length - 5} more`}{/if}
                        </p>
                        <div class="suggestion-actions">
                          <Button size="sm" variant="primary" disabled={busy} onclick={() => openApprove(s.name)}>Add as topic…</Button>
                          <div class="map">
                            <Combobox label="Map {s.name} to a topic" hideLabel placeholder="Map to a topic…" options={topicOptions} value={mapChoice[s.name] ?? null} onchange={(v) => (mapChoice[s.name] = v)} disabled={busy} />
                          </div>
                          <Button size="sm" disabled={busy || !mapChoice[s.name]} onclick={() => mapTo(s.name)}>Map</Button>
                          <Button size="sm" variant="ghost" disabled={busy} onclick={() => reject(s.name)}>Reject</Button>
                        </div>
                      </li>
                    {/each}
                  </ul>
                {/if}
                {#if suggestions.rejected.length}
                  <Disclosure label="Rejected" meta={String(suggestions.rejected.length)}>
                    <p class="subtle small">Not suggested again. Sermons that use these names just don’t get them.</p>
                    <div class="chips">
                      {#each suggestions.rejected as name (name)}
                        <Chip label={name} onremove={busy ? undefined : () => unreject(name)} title="Rejected" />
                      {/each}
                    </div>
                  </Disclosure>
                {/if}
              </div>
            {:else}
              <div class="panel">
                {#if proposalError}
                  <InlineAlert kind="danger" title="Couldn’t read the proposal file">
                    {proposalError}
                    {#snippet actions()}<Button size="sm" onclick={invalidate}>Try again</Button>{/snippet}
                  </InlineAlert>
                {/if}
                <Card title="Consolidate with Claude">
                  <p class="small">
                    Claude reads every theme and category in the library (one API call) and proposes a short list of topics in
                    groups, mapping each old name to one or two of them. Nothing changes until you apply the proposal. Applying
                    makes no Claude calls and can be repeated: every sermon’s original themes are kept.
                  </p>
                  {#if running}
                    <InlineAlert kind="info" title={indexer.topicStep === 'propose' ? 'Asking Claude…' : 'Applying…'}>
                      This can take a few minutes. <a href={href('/indexing')}>See the log</a>.
                    </InlineAlert>
                  {:else if !claudeReady}
                    <InlineAlert kind="info">Proposing topics needs Claude: turn on <strong>Enable Claude integration</strong> and add an API key in <a href={href('/settings/ai')}>Settings → AI</a>.</InlineAlert>
                  {/if}
                  {#snippet actions()}
                    <Button variant={proposal?.exists ? 'secondary' : 'primary'} icon={Sparkles} disabled={busy || !claudeReady} title={busy ? EDIT_BLOCKED_REASON : undefined} onclick={() => runTopicStep('propose')}>
                      {proposal?.exists ? 'Propose again' : 'Propose topics'}
                    </Button>
                  {/snippet}
                </Card>

                {#if proposal?.exists}
                  <Card title="Proposal" description={preview ? `Made ${formatDateTime(preview.createdAt ?? proposal.modifiedAt ?? null)}${preview.model ? ` by ${preview.model}` : ''}` : undefined}>
                    {#snippet actions()}
                      <Button variant="ghost" icon={FolderOpen} onclick={revealProposal}>Show file</Button>
                      <Button variant="ghost" icon={Trash} disabled={busy} onclick={discardProposal}>Discard</Button>
                      <Button variant="primary" disabled={busy || !preview} title={busy ? EDIT_BLOCKED_REASON : undefined} onclick={applyProposal}>Apply…</Button>
                    {/snippet}
                    {#if proposal.error || !preview}
                      <InlineAlert kind="danger" title="The proposal can’t be read">{proposal.error ?? 'Unknown problem'}</InlineAlert>
                    {:else}
                      <dl class="stats">
                        <div><dt>Topics</dt><dd class="tabular">{preview.stats.topics}</dd></div>
                        <div><dt>Groups</dt><dd class="tabular">{preview.stats.groups}</dd></div>
                        <div><dt>Old names mapped</dt><dd class="tabular">{preview.stats.termsMapped} of {preview.stats.terms}</dd></div>
                        <div><dt>Sermons tagged</dt><dd class="tabular">{preview.stats.sermonsTagged}</dd></div>
                        <div><dt>Left without a topic</dt><dd class="tabular">{preview.stats.sermonsUntagged}</dd></div>
                      </dl>
                      {#each preview.warnings as warning, i (i)}
                        <InlineAlert kind="warning">{warning}</InlineAlert>
                      {/each}
                      {#if preview.stats.singleUse.length}
                        <p class="small"><strong>One sermon each:</strong> {preview.stats.singleUse.join(', ')}</p>
                      {/if}
                      {#if preview.stats.unused.length}
                        <p class="small"><strong>No sermons:</strong> {preview.stats.unused.join(', ')}</p>
                      {/if}
                      {#if preview.unmapped.length}
                        <Disclosure label="Old names not mapped" meta={String(preview.unmapped.length)}>
                          <p class="subtle small">Sermons lose these names; those left with nothing go to review when re-indexed.</p>
                          <p class="small">{preview.unmapped.map((u) => `${u.term} (${u.sermons})`).join(', ')}</p>
                        </Disclosure>
                      {/if}
                      <div class="proposal-groups">
                        {#each [...preview.groups, ...(preview.ungrouped.length ? [{ name: 'No group', description: null, topics: preview.ungrouped }] : [])] as group (group.name)}
                          <section class="proposal-group">
                            <h3>{group.name}</h3>
                            {#if group.description}<p class="subtle small">{group.description}</p>{/if}
                            <ul>
                              {#each group.topics as topic (topic.name)}
                                <li title={topic.terms.map((t) => `${t.term} (${t.sermons})`).join(', ')}>
                                  <span class:warn={topic.count <= 1}>{topic.name}</span>
                                  <span class="count tabular">{topic.count}</span>
                                  <span class="subtle small terms">{topic.terms.map((t) => t.term).filter((t) => t !== topic.name).join(', ')}</span>
                                </li>
                              {/each}
                            </ul>
                          </section>
                        {/each}
                      </div>
                      <p class="subtle small">
                        To change it, edit the file (groups, topics, and the mapping from old names) and come back here, or apply it
                        and adjust the topics on the Vocabulary tab. File: <code>{proposal.path}</code>
                      </p>
                    {/if}
                  </Card>
                {:else if vocabulary.curated}
                  <p class="subtle small">The current topics came from an applied proposal. Propose again to start over from every sermon’s original themes.</p>
                {/if}
              </div>
            {/if}
          {/snippet}
        </Tabs>
      {/if}
    </div>
  </LibraryState>
</div>

<Dialog bind:open={groupDialog} title={groupEditing === null ? 'New group' : 'Rename group'}>
  <form id="group-form" class="form" onsubmit={saveGroup}>
    <TextField label="Name" bind:value={groupDraft.name} required maxlength={60} />
    <Textarea label="Description" bind:value={groupDraft.description} rows={2} hint="Optional" />
  </form>
  {#snippet footer()}
    <Button variant="secondary" onclick={() => (groupDialog = false)}>Cancel</Button>
    <Button variant="primary" type="submit" form="group-form" disabled={busy || !groupDraft.name.trim()}>Save</Button>
  {/snippet}
</Dialog>

<Dialog bind:open={newTopicDialog} title="New topic">
  <form id="new-topic-form" class="form" onsubmit={saveNewTopic}>
    <TextField label="Name" bind:value={newTopic.name} required maxlength={60} />
    <Select label="Group" options={groupOptions} bind:value={newTopic.group} />
  </form>
  {#snippet footer()}
    <Button variant="secondary" onclick={() => (newTopicDialog = false)}>Cancel</Button>
    <Button variant="primary" type="submit" form="new-topic-form" disabled={busy || !newTopic.name.trim()}>Add topic</Button>
  {/snippet}
</Dialog>

<Dialog bind:open={approveDialog} title="Add “{approving.name}” as a topic">
  <form id="approve-form" class="form" onsubmit={approve}>
    <TextField label="Topic name" bind:value={approving.topicName} required maxlength={60} hint="If you change it, “{approving.name}” becomes an alias of the new topic." />
    <Select label="Group" options={groupOptions} bind:value={approving.group} />
  </form>
  {#snippet footer()}
    <Button variant="secondary" onclick={() => (approveDialog = false)}>Cancel</Button>
    <Button variant="primary" type="submit" form="approve-form" disabled={busy || !approving.topicName.trim()}>Add topic</Button>
  {/snippet}
</Dialog>

<Dialog bind:open={topicDialog} title={editing ? editing.name : 'Topic'} width="560px">
  {#if editing}
    <form id="topic-form" class="form" onsubmit={saveTopic}>
      <TextField label="Name" bind:value={topicDraft.name} required maxlength={60} hint="Renaming keeps the old name as an alias, so Claude’s use of it still counts." />
      <Select label="Group" options={groupOptions} bind:value={topicDraft.group} />
      <Textarea label="Description" bind:value={topicDraft.description} rows={2} hint="Optional. Shown when hovering the topic." />
    </form>
    <div class="dialog-section">
      <p class="setting-label">Aliases</p>
      <p class="subtle small">Other names that mean this topic. When Claude uses one, the sermon gets this topic.</p>
      {#if editing.aliases.length}
        <div class="chips">
          {#each editing.aliases as alias (alias)}
            <Chip label={alias} onremove={busy ? undefined : () => removeAlias(alias)} />
          {/each}
        </div>
      {/if}
      <div class="inline">
        <div class="grow"><TextField label="New alias" hideLabel placeholder="Add an alias…" bind:value={newAlias} maxlength={60} onkeydown={(e) => e.key === 'Enter' && (e.preventDefault(), addAlias())} /></div>
        <Button disabled={busy || !newAlias.trim()} onclick={addAlias}>Add</Button>
      </div>
    </div>
    <div class="dialog-section">
      <p class="setting-label">Merge into another topic</p>
      <div class="inline">
        <div class="grow">
          <Combobox label="Merge into" hideLabel placeholder="Choose a topic…" options={topicOptions.filter((o) => o.value !== String(editing?.id))} bind:value={mergeTarget} />
        </div>
        <Button disabled={busy || !mergeTarget} onclick={mergeTopic}>Merge</Button>
      </div>
    </div>
    <div class="dialog-section split">
      <a href={topicsHref([editing.name])} onclick={() => (topicDialog = false)}>{plural(editing.count, 'sermon')} with this topic</a>
      <Button variant="danger" size="sm" icon={Trash} disabled={busy} onclick={deleteTopic}>Delete topic</Button>
    </div>
  {/if}
  {#snippet footer()}
    <Button variant="secondary" onclick={() => (topicDialog = false)}>Close</Button>
    <Button variant="primary" type="submit" form="topic-form" disabled={busy || !topicChanged || !topicDraft.name.trim()}>Save</Button>
  {/snippet}
</Dialog>

<style>
  .view {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-4) var(--space-6) var(--space-8);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    max-width: 960px;
  }
  .status {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    margin: 0;
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    padding-top: var(--space-3);
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }
  .filter {
    flex: 1 1 240px;
    max-width: 360px;
  }
  .group {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  .group-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    border-bottom: 1px solid var(--border-default);
    padding-bottom: var(--space-1);
  }
  .group-head h2 {
    margin: 0;
    font-size: var(--text-14);
  }
  .group-actions {
    display: flex;
    gap: 2px;
  }
  .topic-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
    gap: 2px var(--space-3);
  }
  .topic-row {
    display: flex;
    width: 100%;
    align-items: baseline;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-2);
    border: none;
    border-radius: var(--radius-md);
    background: none;
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-13);
    text-align: left;
    cursor: pointer;
  }
  .topic-row:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .topic-row:disabled {
    cursor: default;
  }
  .topic-row .name {
    flex: 1;
    min-width: 0;
  }
  .count {
    font-size: var(--text-12);
    color: var(--text-secondary);
  }
  .small {
    font-size: var(--text-12);
    margin: 0;
  }
  .review {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .suggestion {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    background: var(--bg-surface);
  }
  .suggestion-head,
  .suggestion-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }
  .map {
    flex: 0 1 220px;
    min-width: 160px;
  }
  .sermons {
    color: var(--text-secondary);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
  .stats {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-4);
    margin: 0;
  }
  .stats dt {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .stats dd {
    margin: 0;
    font-size: var(--text-16);
    font-weight: var(--weight-semibold);
  }
  .proposal-groups {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: var(--space-4);
  }
  .proposal-group h3 {
    margin: 0 0 var(--space-1);
    font-size: var(--text-13);
  }
  .proposal-group ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--text-13);
  }
  .proposal-group li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 var(--space-2);
  }
  .terms {
    flex-basis: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .warn {
    color: var(--warning-fg, var(--text-primary));
    font-weight: var(--weight-semibold);
  }
  .form,
  .dialog-section {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .dialog-section {
    gap: var(--space-2);
    margin-top: var(--space-4);
    padding-top: var(--space-3);
    border-top: 1px solid var(--border-default);
  }
  .dialog-section.split {
    flex-direction: row;
    justify-content: space-between;
    align-items: center;
    font-size: var(--text-13);
  }
  .setting-label {
    margin: 0;
    font-size: var(--text-13);
    font-weight: var(--weight-medium);
  }
  .inline {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  code {
    font-family: var(--font-mono);
    font-size: var(--text-12);
    word-break: break-all;
  }
</style>
