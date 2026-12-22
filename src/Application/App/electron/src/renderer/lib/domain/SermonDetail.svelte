<!--
  The detail pane for one sermon: what it is, where it was preached, its
  scripture and topics, its series; Open / Reveal the document; edit in place
  (title, date, location, summary: stored as overrides that survive
  re-indexing), choose its topics (kept by re-indexing too) and archive with
  Undo.
-->
<script lang="ts">
  import X from '@lucide/svelte/icons/x';
  import FileText from '@lucide/svelte/icons/file-text';
  import FolderInput from '@lucide/svelte/icons/folder-input';
  import FolderOpen from '@lucide/svelte/icons/folder-open';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Archive from '@lucide/svelte/icons/archive';
  import ArchiveRestore from '@lucide/svelte/icons/archive-restore';
  import Trash from '@lucide/svelte/icons/trash-2';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Button from '../components/Button.svelte';
  import Badge from '../components/Badge.svelte';
  import Chip from '../components/Chip.svelte';
  import Disclosure from '../components/Disclosure.svelte';
  import EmptyState from '../components/EmptyState.svelte';
  import LoadError from '../components/LoadError.svelte';
  import InlineAlert from '../components/InlineAlert.svelte';
  import Skeleton from '../components/Skeleton.svelte';
  import TextField from '../components/TextField.svelte';
  import Textarea from '../components/Textarea.svelte';
  import Combobox, { type ComboOption } from '../components/Combobox.svelte';
  import ExtraFiles from './ExtraFiles.svelte';
  import MoveDialog from './MoveDialog.svelte';
  import ScriptureRef from './ScriptureRef.svelte';
  import { bridge, check, db } from '../api';
  import { app, invalidate } from '../stores/app.svelte';
  import { indexer, EDIT_BLOCKED_REASON } from '../stores/indexer.svelte';
  import { toast } from '../stores/toasts.svelte';
  import { confirmDiscard } from '../stores/edit-guard.svelte';
  import { confirm } from '../stores/dialogs.svelte';
  import { onShortcut } from '../shortcuts';
  import { href } from '../router.svelte';
  import { hasInbox } from '../nav';
  import { topicsHref } from '../topic-links';
  import { formatDateTime, formatPreached, ROLE_LABELS, revealLabel, shortcutLabel } from '../format';
  import type { Citation, EditableField, SermonChanges, SermonDetail } from '../types';

  interface Props {
    sermonId: number;
    /** the view showing this pane is the visible one (shortcuts apply) */
    active: boolean;
    onclose: () => void;
    /** show another sermon in this pane (series neighbours) */
    onopen: (id: number) => void;
    /** the edit form has unsaved changes (for the view's confirmDiscard) */
    dirty?: boolean;
  }

  let { sermonId, active, onclose, onopen, dirty = $bindable(false) }: Props = $props();

  let detail = $state<SermonDetail | null>(null);
  // plain, not $state: the load effect reads it and must not re-run (fetch again) when it is set
  let loadedId: number | null = null;
  let error = $state<string | null>(null);
  // The sermon isn't there (deleted, or gone after re-indexing), not a failed load
  let notFound = $state(false);
  let request = 0;

  let editing = $state(false);
  let saving = $state(false);
  let draft = $state({ title: '', preachedDate: '', preachedLocation: '' as string | null, summary: '' });
  // With no indexed date, a year from the folders stays when the date is left empty
  const dateHint = $derived(
    detail && !detail.indexed.preachedDate && detail.indexed.preachedYear != null
      ? `Leave empty for ${detail.indexed.preachedYear}, no exact date`
      : 'Leave empty for undated',
  );
  let locations: Array<{ value: string; label: string; count: number }> = $state([]);
  let titleInput = $state<HTMLInputElement | null>(null);
  let dateInput = $state<HTMLInputElement | null>(null);
  let editButton = $state<HTMLButtonElement | HTMLAnchorElement | null>(null);
  // The document the draft was started for: ids are handed out again by a
  // full re-index, so the same id may later be another sermon
  let draftFor: string | null = null;

  // Choosing topics: a separate small form in the Topics section
  let topicEditing = $state(false);
  let topicSaving = $state(false);
  let topicDraft = $state<string[]>([]);
  let topicOptions = $state<ComboOption[]>([]);
  let topicDraftFor: string | null = null;
  let topicButton = $state<HTMLButtonElement | HTMLAnchorElement | null>(null);
  let topicBox = $state<HTMLElement | null>(null);

  const platform = $derived(app.info?.platform);
  const busy = $derived(indexer.running);

  // Load when the sermon or the data changes; keep showing the old sermon
  // while a refresh of the same one loads
  $effect(() => {
    const id = sermonId;
    void app.dataVersion;
    const mine = ++request;
    if (id !== loadedId) {
      detail = null;
      error = null;
      notFound = false;
    }
    db.sermonDetail(id)
      .then((result) => {
        if (mine !== request) return;
        if ((editing && result?.filepath !== draftFor) || (topicEditing && result?.filepath !== topicDraftFor)) {
          editing = false;
          topicEditing = false;
          toast.warning('The library changed under your edit, so it was discarded. This pane now shows what is in the library.');
        }
        detail = result;
        loadedId = id;
        notFound = !result;
        error = result ? null : 'It may have been deleted, or re-indexing gave it a new place in the library.';
        // Applying a new vocabulary hands topic ids out again: check the choice
        if (topicEditing) void checkTopicDraft();
      })
      .catch((e: Error) => {
        if (mine !== request) return;
        error = e.message;
      });
  });

  // A different sermon: leave edit mode (navigation asked the user first)
  $effect(() => {
    void sermonId;
    editing = false;
    topicEditing = false;
  });

  const hasChanges = $derived.by(() => {
    if (!editing || !detail) return false;
    return Object.keys(changes()).length > 0;
  });
  const topicChanges = $derived.by(() => {
    if (!topicEditing || !detail) return false;
    const current = detail.topicTags.map((t) => String(t.id));
    return current.length !== topicDraft.length || current.some((id, i) => id !== topicDraft[i]);
  });
  $effect(() => {
    dirty = hasChanges || topicChanges;
  });
  // Nothing is left unsaved once the pane closes
  $effect(() => () => {
    dirty = false;
  });

  /** After the form goes away, keep keyboard focus in the pane */
  function focusEdit() {
    requestAnimationFrame(() => editButton?.focus());
  }

  function changes(): SermonChanges {
    if (!detail) return {};
    const out: SermonChanges = {};
    const same = (a: string | null, b: string | null) => (a ?? '').trim() === (b ?? '').trim();
    if (!same(draft.title, detail.title)) out.title = draft.title.trim();
    if (!same(draft.preachedDate, detail.preachedDate)) out.preachedDate = draft.preachedDate || '';
    if (!same(draft.preachedLocation, detail.preachedLocation)) out.preachedLocation = (draft.preachedLocation ?? '').trim();
    if (!same(draft.summary, detail.summary)) out.summary = draft.summary.trim();
    return out;
  }

  async function startEdit() {
    if (!detail || busy) return;
    draft = {
      title: detail.title ?? '',
      preachedDate: detail.preachedDate ?? '',
      preachedLocation: detail.preachedLocation ?? null,
      summary: detail.summary ?? '',
    };
    draftFor = detail.filepath;
    editing = true;
    requestAnimationFrame(() => titleInput?.focus());
    try {
      const list = await db.listLocations({ includeArchived: true });
      locations = list.map((l) => ({ value: l.name, label: l.name, count: l.count }));
    } catch {
      locations = [];
    }
  }

  async function cancelEdit() {
    if (!(await confirmDiscard(hasChanges))) return;
    editing = false;
    focusEdit();
  }

  async function save(event?: Event) {
    event?.preventDefault();
    if (!detail || saving || busy) return;
    if (dateInput?.validity.badInput) {
      toast.error('The preached date is incomplete. Finish it or clear it.');
      return;
    }
    const diff = changes();
    if (Object.keys(diff).length === 0) {
      editing = false;
      focusEdit();
      return;
    }
    if (diff.title === '') {
      toast.error('A sermon needs a title.');
      return;
    }
    saving = true;
    try {
      detail = await db.updateSermon(detail.id, diff);
      editing = false;
      focusEdit();
      invalidate();
      toast.success('Changes saved. They are kept when the library is re-indexed.');
    } catch (e) {
      toast.error(`Could not save: ${(e as Error).message}`);
    } finally {
      saving = false;
    }
  }

  async function loadTopicOptions(): Promise<ComboOption[]> {
    const vocabulary = await db.listTopics({ includeArchived: true });
    return [...vocabulary.groups.flatMap((g) => g.topics), ...vocabulary.ungrouped]
      .map((t) => ({ value: String(t.id), label: t.name, count: t.count }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  /** End the topic form and put focus back on its button */
  function endTopicEdit() {
    topicEditing = false;
    requestAnimationFrame(() => topicButton?.focus());
  }

  async function startTopicEdit() {
    if (!detail || busy) return;
    topicDraft = detail.topicTags.map((t) => String(t.id));
    topicDraftFor = detail.filepath;
    // The sermon's own topics have names straight away; the rest load
    topicOptions = detail.topicTags.map((t) => ({ value: String(t.id), label: t.name }));
    topicEditing = true;
    requestAnimationFrame(() => topicBox?.querySelector('input')?.focus());
    try {
      topicOptions = await loadTopicOptions();
    } catch (e) {
      toast.error(`Could not load the topic list: ${(e as Error).message}`);
    }
  }

  /**
   * Whether every chosen id still names the topic it was chosen as (a new
   * vocabulary reuses ids). If not, the choice is discarded. Refreshes the
   * options either way.
   */
  async function checkTopicDraft(): Promise<boolean> {
    let fresh: ComboOption[];
    try {
      fresh = await loadTopicOptions();
    } catch {
      return true;
    }
    if (!topicEditing) return false;
    const before = new Map(topicOptions.map((o) => [o.value, o.label]));
    const now = new Map(fresh.map((o) => [o.value, o.label]));
    const same = topicDraft.every((id) => before.get(id) === undefined || before.get(id) === now.get(id));
    topicOptions = fresh;
    if (!same) {
      topicEditing = false;
      toast.warning('The topic list changed under your edit, so your topic choice was discarded. Edit the topics again.');
    }
    return same;
  }

  async function cancelTopicEdit() {
    if (!(await confirmDiscard(topicChanges))) return;
    endTopicEdit();
  }

  async function saveTopics() {
    if (!detail || topicSaving || busy) return;
    if (!topicChanges) {
      endTopicEdit();
      return;
    }
    if (topicDraft.length === 0) {
      toast.error('Choose at least one topic, or use Revert to go back to Claude’s topics.');
      return;
    }
    topicSaving = true;
    try {
      if (!(await checkTopicDraft())) return;
      detail = await db.setSermonTopics(detail.id, topicDraft.map(Number));
      endTopicEdit();
      invalidate();
      toast.success('Topics saved. They are kept when the library is re-indexed.');
    } catch (e) {
      toast.error(`Could not save the topics: ${(e as Error).message}`);
    } finally {
      topicSaving = false;
    }
  }

  async function revertTopics() {
    if (!detail || busy) return;
    if (topicEditing && !(await confirmDiscard(topicChanges))) return;
    try {
      detail = await db.revertSermonTopics(detail.id);
      if (topicEditing) endTopicEdit();
      invalidate();
      toast.info('Back to the topics from Claude’s analysis.');
    } catch (e) {
      toast.error(`Could not revert the topics: ${(e as Error).message}`);
    }
  }

  const FIELD_NAMES: Record<EditableField, string> = {
    title: 'title',
    summary: 'summary',
    preachedDate: 'preached_date',
    preachedLocation: 'preached_location',
  };
  const isEdited = (field: EditableField) => !!detail?.editedFields.includes(FIELD_NAMES[field]);

  async function revert(field: EditableField) {
    if (!detail || busy) return;
    try {
      detail = await db.revertSermonField(detail.id, field);
      if (detail) {
        if (field === 'title') draft.title = detail.title ?? '';
        if (field === 'summary') draft.summary = detail.summary ?? '';
        if (field === 'preachedDate') draft.preachedDate = detail.preachedDate ?? '';
        if (field === 'preachedLocation') draft.preachedLocation = detail.preachedLocation ?? null;
      }
      invalidate();
      toast.info('Back to the value from the document.');
    } catch (e) {
      toast.error(`Could not revert: ${(e as Error).message}`);
    }
  }

  /**
   * Remove the sermon from the library (not its document). When the document
   * is still there, indexing would add it back, so the dialog says so and
   * points to Archive.
   */
  async function deleteSermon() {
    if (!detail || busy) return;
    const { id, filename } = detail;
    const title = detail.title ?? filename;
    const ok = await confirm({
      title: `Delete “${title}”?`,
      message: detail.documentExists
        ? `It is removed from the library with its summary, topics, scripture references and your edits. ` +
          `The document (${filename}) stays in its folder, so the next indexing run adds it back as a new sermon. ` +
          `To keep it out of lists for good, archive it instead.`
        : `Its document (${detail.filepath}) is no longer in the sermon folder. ` +
          `The entry is removed from the library with its summary, topics, scripture references and your edits.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await db.deleteSermon(id);
      // Nothing left unsaved: the pane is closing
      editing = false;
      topicEditing = false;
      dirty = false;
      invalidate();
      toast.info(`Deleted “${title}” from the library`);
      onclose();
    } catch (e) {
      toast.error(`Could not delete: ${(e as Error).message}`);
    }
  }

  async function setArchived(archived: boolean) {
    if (!detail || busy) return;
    const id = detail.id;
    const title = detail.title ?? detail.filename;
    try {
      detail = await db.setArchived(id, archived);
      invalidate();
      toast.info(archived ? `Archived “${title}”` : `Restored “${title}”`, {
        label: 'Undo',
        run: async () => {
          if (indexer.running) {
            toast.error(`Could not undo: ${EDIT_BLOCKED_REASON}.`);
            return;
          }
          try {
            const restored = await db.setArchived(id, !archived);
            if (detail?.id === id) detail = restored;
            invalidate();
          } catch (e) {
            toast.error(`Could not undo: ${(e as Error).message}`);
          }
        },
      });
    } catch (e) {
      toast.error(`Could not ${archived ? 'archive' : 'restore'}: ${(e as Error).message}`);
    }
  }

  async function openDocument() {
    if (!detail) return;
    try {
      await check(bridge().openDocument(detail.id));
    } catch (e) {
      toast.error(`Could not open the document: ${(e as Error).message}`);
    }
  }

  async function revealDocument() {
    if (!detail) return;
    try {
      await check(bridge().revealDocument(detail.id));
    } catch (e) {
      toast.error(`Could not show the document: ${(e as Error).message}`);
    }
  }

  $effect(() => {
    if (!active) return;
    const offOpen = onShortcut('open-document', () => {
      if (!detail) return false;
      void openDocument();
    });
    // Asked before the view's own Esc (close the pane)
    const offEscape = onShortcut(
      'escape',
      () => {
        if (editing) void cancelEdit();
        else if (topicEditing) void cancelTopicEdit();
        else return false;
      },
      { priority: 1 },
    );
    return () => {
      offOpen();
      offEscape();
    };
  });

  function editKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      void cancelEdit();
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      void save(event);
    }
  }

  // Moving the document: only where the app keeps the files, and not one still to be filed
  let moving = $state(false);
  // A choice being made belongs to the document where it is now
  const FINISH_TOPICS = 'Save or cancel your topic choice first';
  const canMove = $derived(!!detail?.documentExists && hasInbox(app.library) && !/^inbox\//i.test(detail.filepath));
  // A standalone sermon belongs in its year's folder (one in a series stays where the series started)
  const otherYear = $derived.by(() => {
    if (!detail || !canMove || detail.series || !detail.preachedDate) return null;
    const folder = /^(\d{4})\//.exec(detail.filepath)?.[1];
    const { year } = detail;
    return folder && year != null && Number(folder) !== year ? { folder, year } : null;
  });

  const otherCitations = $derived(detail ? detail.citations.filter((c) => c.role !== 'main') : []);
  const citationText = (c: Citation) => c.reference;
</script>

<!-- A parsed citation opens its passage in Scriptures, keeping this sermon in the pane -->
{#snippet reference(citation: Citation)}
  {#if citation.parsed}
    <ScriptureRef reference={citationText(citation)} sermon={detail?.id ?? null} />
  {:else}
    <span class="ref">{citationText(citation)}</span>
  {/if}
{/snippet}

<div class="pane">
  {#if error && !detail}
    <div class="toolbar">
      <Button variant="ghost" icon={X} iconOnly label="Close details" onclick={onclose} />
    </div>
    {#if notFound}
      <EmptyState title="This sermon isn’t in the library" compact>{error}</EmptyState>
    {:else}
      <LoadError title="Couldn’t load this sermon" message={error} compact />
    {/if}
  {:else if !detail}
    <div class="toolbar">
      <Button variant="ghost" icon={X} iconOnly label="Close details" onclick={onclose} />
    </div>
    <div class="loading"><Skeleton lines={2} height="18px" /><Skeleton lines={6} /></div>
  {:else}
    <header class="head">
      <div class="toolbar">
        <div class="badges">
          {#if detail.planned}<Badge kind="info" title="Its date is still to come, so it isn’t counted as preached">Planned</Badge>{/if}
          {#if detail.archived}<Badge kind="warning">Archived</Badge>{/if}
          {#if detail.analyzed === false}<Badge title="Claude hasn’t read this sermon, so it has no summary, topics or scriptures. The next indexing run with Claude on reads it.">Not analyzed yet</Badge>{/if}
          {#if detail.edited}
            <Badge kind="accent" title="Edited in Preach It: {detail.editedFields.join(', ').replaceAll('_', ' ')}">Edited</Badge>
          {/if}
        </div>
        <Button variant="ghost" icon={X} iconOnly label="Close details" onclick={onclose} />
      </div>
      <h2 class="title">{detail.title || detail.filename}</h2>
      <p class="meta">
        <span class="tabular">{formatPreached(detail.preachedDate, detail.year, 'Undated', { withHint: true })}</span>
        {#if detail.preachedLocation}
          <span aria-hidden="true">·</span>
          <a href={href('/sermons', { location: detail.preachedLocation })} class="meta-link">{detail.preachedLocation}</a>
        {/if}
        {#if detail.series}
          <span aria-hidden="true">·</span>
          <a href={href(`/series/${detail.series.id}`, { sermon: detail.id })} class="meta-link">{detail.series.name}</a>
          <span class="subtle">part {detail.series.position} of {detail.series.count}</span>
        {/if}
      </p>
      {#if detail.planned && !detail.archived}
        <p class="field-note">
          You can keep working on the document: the next indexing run after a change reads it again{app.config?.enableClaudeIntegration ? ' with Claude, which uses your API key' : ''}. What you edited here stays.
        </p>
      {/if}
      <div class="actions">
        <Button variant="primary" icon={FileText} onclick={openDocument} title="Open in Word ({shortcutLabel('O', platform)})">Open document</Button>
        <Button variant="secondary" icon={FolderOpen} onclick={revealDocument}>{revealLabel(platform)}</Button>
        {#if !editing}
          <Button variant="ghost" icon={Pencil} bind:element={editButton} disabled={busy} title={busy ? EDIT_BLOCKED_REASON : undefined} onclick={startEdit}>Edit</Button>
        {/if}
        {#if canMove && !editing}
          <Button variant="ghost" icon={FolderInput} disabled={busy || topicEditing} title={busy ? EDIT_BLOCKED_REASON : topicEditing ? FINISH_TOPICS : 'Another title, year or series'} onclick={() => (moving = true)}>Move or rename…</Button>
        {/if}
        {#if detail.archived}
          <Button variant="ghost" icon={ArchiveRestore} disabled={busy} title={busy ? EDIT_BLOCKED_REASON : undefined} onclick={() => setArchived(false)}>Unarchive</Button>
        {:else}
          <Button variant="ghost" icon={Archive} disabled={busy} title={busy ? EDIT_BLOCKED_REASON : 'Hide from lists and counts'} onclick={() => setArchived(true)}>Archive</Button>
        {/if}
        <Button variant="ghost" icon={Trash} disabled={busy} title={busy ? EDIT_BLOCKED_REASON : 'Remove from the library'} onclick={deleteSermon}>Delete</Button>
      </div>
      {#if otherYear && !editing}
        <InlineAlert kind="info" title="Dated {otherYear.year}, but filed under {otherYear.folder}">
          The document can move to the {otherYear.year} folder.
          {#snippet actions()}<Button size="sm" disabled={busy || topicEditing} onclick={() => (moving = true)}>Move…</Button>{/snippet}
        </InlineAlert>
      {/if}
      {#if !detail.documentExists}
        <InlineAlert kind="warning" title="The document is missing">
          {detail.filepath} is no longer in the sermon folder: it was moved, renamed or deleted. Indexing finds a moved or
          renamed document again if its content is unchanged; otherwise delete this entry.
        </InlineAlert>
      {/if}
    </header>
    {#if error}
      <div class="stale-error"><LoadError title="Couldn’t refresh this sermon" message={error} stale /></div>
    {/if}

    <div class="body">
      {#if editing}
        <!-- Esc cancels and ⌘↵ saves from any field -->
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <form class="edit" onsubmit={save} onkeydown={editKeydown}>
          {#if busy}
            <InlineAlert kind="warning">{EDIT_BLOCKED_REASON}. Your changes are kept here until it finishes.</InlineAlert>
          {/if}
          <TextField label="Title" bind:value={draft.title} bind:input={titleInput} required>
            {#snippet aside()}{#if isEdited('title')}{@render revertLink('title')}{/if}{/snippet}
          </TextField>
          <div class="row">
            <TextField label="Preached on" type="date" bind:value={draft.preachedDate} bind:input={dateInput} hint={dateHint}>
              {#snippet aside()}{#if isEdited('preachedDate')}{@render revertLink('preachedDate')}{/if}{/snippet}
            </TextField>
            <Combobox
              label="Location"
              options={locations}
              bind:value={draft.preachedLocation}
              allowCustom
              placeholder="None"
            />
          </div>
          {#if isEdited('preachedLocation')}<p class="field-note">Location edited · {@render revertLink('preachedLocation')}</p>{/if}
          {#if detail.preachedLocationWritten && detail.preachedLocation && detail.preachedLocationWritten.trim() !== detail.preachedLocation && draft.preachedLocation === detail.preachedLocation}
            <p class="field-note">Written “{detail.preachedLocationWritten}”, shown under {detail.preachedLocation} (<a href={href('/settings/locations')}>merged locations</a>).</p>
          {/if}
          <Textarea label="Summary" bind:value={draft.summary} rows={8}>
            {#snippet aside()}{#if isEdited('summary')}{@render revertLink('summary')}{/if}{/snippet}
          </Textarea>
          <div class="form-actions">
            <Button variant="secondary" onclick={cancelEdit}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={saving || busy || !hasChanges}>{saving ? 'Saving…' : 'Save'}</Button>
          </div>
          <p class="field-note">Edits are stored separately from the document, so re-indexing keeps them. {shortcutLabel('↵', platform)} saves.</p>
        </form>
      {:else}
        {#if detail.summary}
          <section>
            <h3>Summary</h3>
            <p class="summary">{detail.summary}</p>
          </section>
        {/if}

        {#if detail.mainTexts.length}
          <section>
            <h3>Main text{detail.mainTexts.length > 1 ? 's' : ''}</h3>
            <ul class="citations">
              {#each detail.mainTexts as citation (citation.ordinal)}
                <li>
                  {@render reference(citation)}
                  {#if citation.context}<span class="context">{citation.context}</span>{/if}
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        {#if detail.applicationPoints.length}
          <section>
            <h3>Sermon points</h3>
            <ol class="points">
              {#each detail.applicationPoints as point, index (index)}
                <li>
                  <span class="point">{point.point}</span>
                  {#if point.description}<span class="context">{point.description}</span>{/if}
                </li>
              {/each}
            </ol>
          </section>
        {/if}

        {#if otherCitations.length}
          <section>
            <Disclosure label="Other scripture" meta={String(otherCitations.length)}>
              <ul class="citations">
                {#each otherCitations as citation (citation.ordinal)}
                  <li>
                    <span class="ref-row">
                      {@render reference(citation)}
                      <Badge kind={citation.role === 'reading' ? 'info' : 'neutral'}>{ROLE_LABELS[citation.role]}</Badge>
                    </span>
                    {#if citation.context}<span class="context">{citation.context}</span>{/if}
                  </li>
                {/each}
              </ul>
            </Disclosure>
          </section>
        {/if}

        <section aria-label="Topics">
          <div class="section-head">
            <h3>Topics</h3>
            <div class="topic-tools">
              {#if detail.topicsEdited}
                <Badge kind="accent" title="Chosen in Preach It: re-indexing keeps them">Edited</Badge>
                <button type="button" class="revert" onclick={revertTopics} disabled={busy} title={busy ? EDIT_BLOCKED_REASON : 'Use the topics from Claude’s analysis again'}>Revert</button>
              {/if}
              {#if !topicEditing}
                <Button variant="ghost" size="sm" icon={Pencil} bind:element={topicButton} disabled={busy} title={busy ? EDIT_BLOCKED_REASON : undefined} onclick={startTopicEdit}>Edit topics</Button>
              {/if}
            </div>
          </div>
          {#if topicEditing}
            <div class="topic-edit" bind:this={topicBox}>
              {#if busy}
                <InlineAlert kind="warning">{EDIT_BLOCKED_REASON}. Your choice is kept here until it finishes.</InlineAlert>
              {/if}
              <Combobox label="Topics" hideLabel multiple options={topicOptions} bind:values={topicDraft} placeholder="Add a topic…" />
              {#if detail.rawTopics.length}
                <p class="field-note">Claude’s terms for this sermon: {detail.rawTopics.join(', ')}</p>
              {/if}
              <p class="field-note">New topics are added in Settings → Topics.</p>
              <div class="form-actions">
                <Button variant="secondary" size="sm" onclick={cancelTopicEdit}>Cancel</Button>
                <Button variant="primary" size="sm" disabled={topicSaving || busy || !topicChanges} onclick={saveTopics}>{topicSaving ? 'Saving…' : 'Save topics'}</Button>
              </div>
            </div>
          {:else if detail.topicTags.length}
            <div class="chips">
              {#each detail.topicTags as topic (topic.id)}
                <Chip label={topic.name} hue="topic" href={topicsHref([topic.name], { sermon: detail.id })} title={topic.groupName ? `${topic.groupName} · sermons on ${topic.name}` : `Sermons on ${topic.name}`} />
              {/each}
            </div>
          {:else}
            <p class="muted small">No topics.</p>
          {/if}
        </section>

        {#if detail.series}
          {@const series = detail.series}
          <section>
            <div class="section-head">
              <h3>Series: <a href={href(`/series/${series.id}`)}>{series.name}</a></h3>
              <div class="prev-next">
                <Button variant="ghost" size="sm" icon={ChevronLeft} iconOnly label="Previous in series" disabled={!series.prev} onclick={() => series.prev && onopen(series.prev.id)} />
                <Button variant="ghost" size="sm" icon={ChevronRight} iconOnly label="Next in series" disabled={!series.next} onclick={() => series.next && onopen(series.next.id)} />
              </div>
            </div>
            <ol class="siblings">
              {#each series.sermons as sibling (sibling.id)}
                <li>
                  <button type="button" class="sibling" aria-current={sibling.current ? 'true' : undefined} disabled={sibling.current} onclick={() => onopen(sibling.id)}>
                    <span class="part tabular">{sibling.seriesOrder ?? '–'}</span>
                    <span class="sibling-title">{sibling.title ?? 'Untitled'}</span>
                    <span class="sibling-date tabular">{formatPreached(sibling.preachedDate, sibling.year, '')}</span>
                  </button>
                </li>
              {/each}
            </ol>
          </section>
        {/if}

        {#if detail.tone.length}
          <section>
            <h3>Tone</h3>
            <p class="muted small">{detail.tone.join(', ')}</p>
          </section>
        {/if}

        <ExtraFiles of="sermon" id={detail.id} blocked={topicEditing ? FINISH_TOPICS : undefined} />

        <section class="document">
          <h3>Document</h3>
          <dl>
            <dt>File</dt>
            <dd title={detail.absolutePath ?? detail.filepath}>{detail.filepath}</dd>
            <dt>Indexed</dt>
            <dd>{formatDateTime(detail.indexedAt, 'Not yet')}</dd>
          </dl>
        </section>
      {/if}
    </div>
  {/if}
</div>

{#if canMove}<MoveDialog bind:open={moving} {sermonId} />{/if}

{#snippet revertLink(field: EditableField)}
  <button type="button" class="revert" onclick={() => revert(field)} disabled={busy} title={busy ? EDIT_BLOCKED_REASON : 'Use the value from the document again'}>Revert</button>
{/snippet}

<style>
  .stale-error {
    padding: 0 var(--space-4) var(--space-2);
  }
  .topic-tools {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .topic-edit {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .pane {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .head {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-5) var(--space-4);
    border-bottom: 1px solid var(--border-default);
  }
  .toolbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    min-height: 32px;
    padding: 0;
  }
  .pane > .toolbar {
    padding: var(--space-3) var(--space-5) 0;
    justify-content: flex-end;
  }
  .badges {
    display: flex;
    gap: var(--space-1);
  }
  .title {
    font-size: var(--text-22);
    font-family: var(--font-serif);
    font-weight: var(--weight-semibold);
    line-height: var(--leading-tight);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  .meta-link {
    color: var(--text-secondary);
    text-decoration: none;
  }
  .meta-link:hover {
    color: var(--text-primary);
    text-decoration: underline;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin-top: var(--space-2);
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-4) var(--space-5) var(--space-8);
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
  }
  .loading {
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
    padding: var(--space-5);
  }
  section {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  h3 {
    font-size: var(--text-12);
    font-weight: var(--weight-semibold);
    color: var(--text-secondary);
  }
  h3 a {
    color: inherit;
  }
  .summary {
    font-family: var(--font-serif);
    font-size: var(--text-16);
    line-height: var(--leading-relaxed);
  }
  .citations,
  .points {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    list-style: none;
  }
  .points {
    list-style: decimal;
    padding-left: var(--space-5);
  }
  .citations li,
  .points li {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .points li {
    display: list-item;
  }
  .ref-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .ref {
    color: var(--scripture);
    font-weight: var(--weight-semibold);
    font-size: var(--text-13);
  }
  .point {
    display: block;
    font-weight: var(--weight-medium);
  }
  .context {
    display: block;
    font-family: var(--font-serif);
    font-size: var(--text-14);
    color: var(--text-secondary);
    line-height: var(--leading-relaxed);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
  }
  .section-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .prev-next {
    display: flex;
    gap: 2px;
  }
  .siblings {
    list-style: none;
    display: flex;
    flex-direction: column;
  }
  .sibling {
    display: grid;
    grid-template-columns: 28px 1fr auto;
    gap: var(--space-2);
    width: 100%;
    padding: var(--space-1) var(--space-2);
    border: none;
    border-radius: var(--radius-sm);
    background: none;
    color: var(--text-primary);
    text-align: left;
    font-size: var(--text-13);
  }
  .sibling:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .sibling[aria-current='true'] {
    background: var(--bg-selected);
    cursor: default;
  }
  .part,
  .sibling-date {
    color: var(--text-tertiary);
    font-size: var(--text-12);
  }
  .sibling-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .small {
    font-size: var(--text-13);
  }
  .document dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--space-1) var(--space-3);
    font-size: var(--text-12);
  }
  .document dt {
    color: var(--text-tertiary);
  }
  .document dd {
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
  .edit {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-3);
  }
  .form-actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-2);
  }
  .field-note {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .revert {
    border: none;
    background: none;
    padding: 0;
    color: var(--accent-fg);
    font-size: var(--text-12);
  }
  .revert:hover {
    text-decoration: underline;
  }
</style>
