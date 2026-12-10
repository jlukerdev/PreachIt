<!--
  Topics (§5.3): the topic vocabulary on the left (by group, A–Z or most
  used, filterable, with sermon counts), the sermons for the chosen topics on
  the right. Groups can be collapsed (remembered on this computer, shown open
  while the list is filtered). Topics combine: All (sermons with every one) or Any. Optional
  words narrow the result as on the Search page; year and book narrow it
  further. Counts on the left follow the current result, so a count is what
  choosing that topic would give. #/topics?t=Hope|Grief&match=any&q=…&sermon=12
-->
<script lang="ts">
  import Tags from '@lucide/svelte/icons/tags';
  import FilterX from '@lucide/svelte/icons/filter-x';
  import Settings2 from '@lucide/svelte/icons/settings-2';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import ChevronsDownUp from '@lucide/svelte/icons/chevrons-down-up';
  import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
  import TopBar from '../lib/shell/TopBar.svelte';
  import SplitView from '../lib/shell/SplitView.svelte';
  import SearchField from '../lib/components/SearchField.svelte';
  import SegmentedControl from '../lib/components/SegmentedControl.svelte';
  import Select from '../lib/components/Select.svelte';
  import Combobox from '../lib/components/Combobox.svelte';
  import Button from '../lib/components/Button.svelte';
  import Switch from '../lib/components/Switch.svelte';
  import Chip from '../lib/components/Chip.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import SermonHit from '../lib/domain/SermonHit.svelte';
  import TextHitList from '../lib/domain/TextHitList.svelte';
  import ScriptureRef from '../lib/domain/ScriptureRef.svelte';
  import SermonDetail from '../lib/domain/SermonDetail.svelte';
  import LibraryState from './LibraryState.svelte';
  import { bridge, db } from '../lib/api';
  import { app, canQuery, invalidate } from '../lib/stores/app.svelte';
  import LoadError from '../lib/components/LoadError.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { addNavigationGuard, href, navigate, route } from '../lib/router.svelte';
  import { parseTopicParam, TOPIC_SEPARATOR } from '../lib/topic-links';
  import { onShortcut } from '../lib/shortcuts';
  import { resultKeys } from '../lib/result-keys';
  import { plural, shortcutLabel } from '../lib/format';
  import { groupKey, loadCollapsedGroups, saveCollapsedGroups } from '../lib/topic-groups';
  import type { Filters, SermonRow, TextHit, TopicBrowseResult, TopicSummary, TopicVocabulary } from '../lib/types';

  let { active }: { active: boolean } = $props();

  const DEBOUNCE_MS = 150;

  // ---- the route is the state: t (names joined with |), match, q, sermon
  const isMine = $derived(route.name === 'topics');
  let selection = $state<string[]>([]);
  let match = $state<'all' | 'any'>('all');
  let q = $state('');
  let selectedId = $state<number | null>(null);
  let routeQ: string | undefined;

  $effect(() => {
    if (!active || !isMine) return;
    const names = parseTopicParam(route.query.t);
    // a new array only when the names change: the result reloads on it
    if (names.join(TOPIC_SEPARATOR) !== selection.join(TOPIC_SEPARATOR)) selection = names;
    match = route.query.match === 'any' ? 'any' : 'all';
    const next = route.query.q ?? '';
    if (next !== routeQ) {
      routeQ = next;
      q = next;
    }
    selectedId = Number(route.query.sermon) || null;
  });

  function go(changes: { t?: string[]; match?: 'all' | 'any'; q?: string; sermon?: number | null }, replace = false) {
    const t = changes.t ?? selection;
    const m = changes.match ?? match;
    const text = (changes.q ?? q).trim() ? (changes.q ?? q) : undefined;
    const sermon = 'sermon' in changes ? changes.sermon : selectedId;
    if (changes.q !== undefined) routeQ = text ?? '';
    return navigate('/topics', {
      query: { t: t.length ? t.join(TOPIC_SEPARATOR) : undefined, match: m === 'any' && t.length > 1 ? 'any' : undefined, q: text, sermon },
      replace,
    });
  }

  const fold = (s: string) => s.toLowerCase();
  const isSelected = (name: string) => selection.some((n) => fold(n) === fold(name));

  function toggle(name: string) {
    void go({ t: isSelected(name) ? selection.filter((n) => fold(n) !== fold(name)) : [...selection, name] });
  }
  const remove = (name: string) => void go({ t: selection.filter((n) => fold(n) !== fold(name)) });
  const clearSelection = () => void go({ t: [], match: 'all' });

  // The text box writes the address as you type (replace: typing isn't history)
  function onText(value: string) {
    q = value;
    void go({ q: value }, true);
  }

  // ---- filters (this view's own, not in the address)
  let year = $state<number | null>(null);
  let bookId = $state<number | null>(null);
  let includeArchived = $state(false);
  const filters = $derived<Filters>({ year: year ?? undefined, bookId: bookId ?? undefined, includeArchived });
  const filtersOn = $derived(year !== null || bookId !== null || includeArchived);
  function clearFilters() {
    year = null;
    bookId = null;
    includeArchived = false;
  }

  // ---- the vocabulary (structure and names) and the browse result (counts, hits)
  let vocabulary = $state<TopicVocabulary | null>(null);
  let vocabularyError = $state<string | null>(null);
  $effect(() => {
    void app.dataVersion;
    if (!canQuery()) return;
    db.listTopics()
      .then((v) => {
        vocabulary = v;
        vocabularyError = null;
      })
      .catch((e: Error) => (vocabularyError = e.message));
  });

  let result = $state<TopicBrowseResult | null>(null);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let request = 0;
  const wantsHits = $derived(selection.length > 0 || q.trim().length > 0);

  $effect(() => {
    const params = { topics: [...selection], match, q: q.trim(), filters: { ...filters }, limit: wantsHits ? 500 : 1 };
    void app.dataVersion;
    if (!active || !canQuery()) return;
    const mine = ++request;
    loading = true;
    const timer = setTimeout(() => {
      db.browseTopics(params)
        .then((next) => {
          if (mine !== request) return;
          result = next;
          error = null;
        })
        .catch((e: Error) => {
          if (mine === request) error = e.message;
        })
        .finally(() => {
          if (mine === request) loading = false;
        });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  });

  // ---- the list on the left
  let listQuery = $state('');
  let order = $state<'groups' | 'name' | 'count'>('groups');
  let listInput = $state<HTMLInputElement | null>(null);

  const countOf = (t: { id: number }) => result?.counts[t.id] ?? 0;
  const allTopics = $derived(vocabulary ? [...vocabulary.groups.flatMap((g) => g.topics), ...vocabulary.ungrouped] : []);
  const textMatches = (t: TopicSummary) => {
    const words = fold(listQuery).split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const hay = fold([t.name, ...t.aliases].join(' '));
    return words.every((w) => hay.includes(w));
  };
  /** Shown: matches the filter box and choosing it changes the result (a chosen topic always shows) */
  const anyMode = $derived(match === 'any' && selection.length > 1);
  const visible = (t: TopicSummary) =>
    textMatches(t) && (!result || isSelected(t.name) || (anyMode ? countOf(t) > result.total : countOf(t) > 0));
  const byName = (a: TopicSummary, b: TopicSummary) => a.name.localeCompare(b.name);
  const flatList = $derived.by(() => {
    const list = allTopics.filter(visible);
    return order === 'count' ? list.sort((a, b) => countOf(b) - countOf(a) || byName(a, b)) : list.sort(byName);
  });
  const groupedList = $derived.by(() => {
    if (!vocabulary) return [];
    const groups = vocabulary.groups.map((g) => ({
      id: g.id as number | null,
      name: g.name,
      count: result?.groupCounts[g.id] ?? 0,
      topics: g.topics.filter(visible).sort(byName),
    }));
    if (vocabulary.ungrouped.length) {
      groups.push({ id: null, name: vocabulary.groups.length ? 'Other' : 'Topics', count: 0, topics: vocabulary.ungrouped.filter(visible).sort(byName) });
    }
    return groups.filter((g) => g.topics.length);
  });
  const shownCount = $derived(order === 'groups' ? groupedList.reduce((n, g) => n + g.topics.length, 0) : flatList.length);

  // ---- collapsed groups (by name, kept on this computer); a filtered list shows every group open
  let collapsed = $state(loadCollapsedGroups());
  const filtering = $derived(listQuery.trim().length > 0);
  const isOpen = (group: { id: number | null; name: string }) => filtering || !collapsed.includes(groupKey(group));
  function setCollapsed(keys: string[]) {
    collapsed = keys;
    saveCollapsedGroups(keys);
  }
  function toggleGroup(group: { id: number | null; name: string }) {
    const key = groupKey(group);
    setCollapsed(collapsed.includes(key) ? collapsed.filter((k) => k !== key) : [...collapsed, key]);
  }
  // Every group, not only those shown, so a group hidden by the filters stays as it was set
  const allGroupKeys = $derived(
    vocabulary
      ? [...vocabulary.groups.map((g) => groupKey({ id: g.id, name: g.name })), ...(vocabulary.ungrouped.length ? [groupKey({ id: null, name: '' })] : [])]
      : [],
  );
  const anyCollapsed = $derived(groupedList.some((g) => !isOpen(g)));
  const anyOpen = $derived(groupedList.some((g) => isOpen(g)));
  const expandAll = () => setCollapsed([]);
  const collapseAll = () => setCollapsed([...allGroupKeys]);
  const chosenIn = (topics: TopicSummary[]) => topics.filter((t) => isSelected(t.name)).length;

  // ---- the result
  const hits = $derived(result && wantsHits ? result.hits : []);
  const textHits = $derived(result?.q ? (hits as TextHit[]) : null);
  const rowHits = $derived(result && !result.q ? (hits as SermonRow[]) : []);
  const facets = $derived(result?.facets ?? null);
  const yearOptions = $derived.by(() => {
    const list = (facets?.years ?? []).map((y) => ({ value: String(y.value), label: `${y.value} (${y.count})` }));
    if (year !== null && !list.some((o) => o.value === String(year))) list.unshift({ value: String(year), label: `${year} (0)` });
    return [{ value: '', label: 'Any year' }, ...list];
  });
  const bookNames = new Map<number, string>();
  $effect(() => {
    for (const b of facets?.books ?? []) bookNames.set(b.id, b.name);
  });
  const bookOptions = $derived.by(() => {
    const list = (facets?.books ?? []).map((b) => ({ value: String(b.id), label: b.name, count: b.count }));
    if (bookId !== null && !list.some((o) => o.value === String(bookId))) list.unshift({ value: String(bookId), label: bookNames.get(bookId) ?? `Book ${bookId}`, count: 0 });
    return list;
  });
  const subtitle = $derived.by(() => {
    if (!vocabulary) return undefined;
    const size = plural(vocabulary.topicCount, 'topic');
    return wantsHits && result ? `${size} · ${plural(result.total, 'sermon')}` : size;
  });

  // ---- selection and the pane
  let results = $state<HTMLElement | null>(null);
  let detailDirty = $state(false);
  const select = (id: number) => void go({ sermon: id }, true);
  const openFromPane = (id: number) => void go({ sermon: id });
  async function closePane() {
    const id = selectedId;
    if (!(await go({ sermon: null }, true))) return;
    results?.querySelector<HTMLElement>(`[data-hit="${id}"]`)?.focus();
  }
  async function openDocument(id: number) {
    try {
      const outcome = await bridge().openDocument(id);
      if (!outcome.success) toast.error(outcome.error || 'Couldn’t open the document');
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  $effect(() =>
    addNavigationGuard(
      (next) =>
        detailDirty &&
        selectedId !== null &&
        (next === null || (next.name === 'topics' && (Number(next.query.sermon) || null) !== selectedId)),
    ),
  );

  $effect(() => {
    if (!active) return;
    const offFilter = onShortcut('focus-filter', () => {
      listInput?.focus();
      listInput?.select();
    });
    const offEscape = onShortcut('escape', () => {
      if (selectedId === null) return false;
      void closePane();
    });
    return () => {
      offFilter();
      offEscape();
    };
  });
</script>

{#snippet topicButton(topic: TopicSummary)}
  {@const chosen = isSelected(topic.name)}
  <li>
    <button
      type="button"
      class="topic"
      class:chosen
      aria-pressed={chosen}
      title={topic.description ?? (topic.aliases.length ? `Also: ${topic.aliases.join(', ')}` : undefined)}
      onclick={() => toggle(topic.name)}
    >
      <span class="name">{topic.name}</span>
      <span class="count tabular">{countOf(topic)}</span>
    </button>
  </li>
{/snippet}

<div class="view">
  <TopBar title="Topics" {subtitle} />
  <LibraryState>
    <div class="layout">
      <aside class="list-pane" aria-label="Topic list">
        <div class="list-tools">
          <SearchField label="Filter topics" placeholder="Filter topics…" shortcut={shortcutLabel('F', app.info?.platform)} bind:value={listQuery} bind:input={listInput} />
          <SegmentedControl
            label="Arrange topics"
            size="sm"
            bind:value={order}
            options={[
              { value: 'groups', label: 'Groups' },
              { value: 'name', label: 'A–Z' },
              { value: 'count', label: 'Most used' },
            ]}
          />
          {#if order === 'groups' && groupedList.length > 1}
            <div class="group-tools">
              <Button
                variant="ghost"
                size="sm"
                icon={ChevronsUpDown}
                disabled={!anyCollapsed}
                title={filtering ? 'Groups show open while the list is filtered' : undefined}
                onclick={expandAll}
              >
                Expand all
              </Button>
              <Button
                variant="ghost"
                size="sm"
                icon={ChevronsDownUp}
                disabled={!anyOpen || filtering}
                title={filtering ? 'Groups show open while the list is filtered' : undefined}
                onclick={collapseAll}
              >
                Collapse all
              </Button>
            </div>
          {/if}
        </div>
        <div class="list-scroll">
          {#if vocabularyError}
            <LoadError title="Couldn’t load topics" message={vocabularyError} compact />
          {:else if !vocabulary}
            <Skeleton lines={10} height="24px" />
          {:else if vocabulary.topicCount === 0}
            <EmptyState icon={Tags} title="No topics yet" compact>Topics come from indexing with Claude turned on.</EmptyState>
          {:else}
            {#if !vocabulary.curated}
              <p class="note">
                These are the themes and categories from indexing, not yet merged into one short list.
                <a href={href('/settings/topics')}>Consolidate them in Settings → Topics</a>.
              </p>
            {/if}
            {#if shownCount === 0}
              <p class="note">{listQuery ? `No topics match “${listQuery}”.` : 'No topics have sermons under these filters.'}</p>
            {:else if order === 'groups'}
              {#each groupedList as group (group.id ?? 'none')}
                {@const open = isOpen(group)}
                {@const chosen = open ? 0 : chosenIn(group.topics)}
                {@const listId = `topic-group-${group.id ?? 'other'}`}
                <section class="group" aria-label={group.name}>
                  <h2>
                    <button
                      type="button"
                      class="group-toggle"
                      aria-expanded={open}
                      aria-controls={listId}
                      title={filtering ? 'Groups show open while the list is filtered' : undefined}
                      disabled={filtering}
                      onclick={() => toggleGroup(group)}
                    >
                      <span class="chevron" class:open><ChevronRight size={14} aria-hidden="true" /></span>
                      <span class="group-name">{group.name}</span>
                      {#if chosen}<span class="chosen-count">{chosen} chosen</span>{/if}
                      {#if group.id !== null && result}<span class="count tabular" title="Sermons with any topic in this group">{group.count}</span>{/if}
                    </button>
                  </h2>
                  <ul class="topics" id={listId} hidden={!open}>
                    {#if open}
                      {#each group.topics as topic (topic.id)}{@render topicButton(topic)}{/each}
                    {/if}
                  </ul>
                </section>
              {/each}
            {:else}
              <ul class="topics">
                {#each flatList as topic (topic.id)}{@render topicButton(topic)}{/each}
              </ul>
            {/if}
          {/if}
        </div>
      </aside>

      <div class="content">
        <SplitView open={selectedId !== null} label="Sermon details" storageKey="preachit.topicsDetailWidth">
          {#snippet main()}
            <div class="scroll">
              <div class="results-head">
                <div class="selection" role="group" aria-label="Chosen topics">
                  {#if selection.length}
                    {#each selection as name (name)}
                      <Chip label={name} hue="topic" selected onremove={() => remove(name)} />
                    {/each}
                    {#if selection.length > 1}
                      <SegmentedControl
                        label="Sermons with"
                        size="sm"
                        value={match}
                        onchange={(m) => void go({ match: m })}
                        options={[
                          { value: 'all', label: 'All of these' },
                          { value: 'any', label: 'Any of these' },
                        ]}
                      />
                    {/if}
                    <Button variant="ghost" size="sm" onclick={clearSelection}>Clear</Button>
                  {:else}
                    <span class="subtle">Choose topics on the left; choose more than one to combine them.</span>
                  {/if}
                </div>
                <div class="filters">
                  <div class="text">
                    <SearchField label="Words in these sermons" placeholder="Words in these sermons…" value={q} oninput={onText} />
                  </div>
                  <Select
                    label="Year"
                    hideLabel
                    value={year === null ? '' : String(year)}
                    options={yearOptions}
                    onchange={(v) => (year = v ? Number(v) : null)}
                  />
                  <div class="combo">
                    <Combobox
                      label="Book"
                      hideLabel
                      placeholder="Any book"
                      options={bookOptions}
                      value={bookId === null ? null : String(bookId)}
                      onchange={(v) => (bookId = v === null ? null : Number(v))}
                    />
                  </div>
                  <div class="archived"><Switch label="Archived" bind:checked={includeArchived} /></div>
                  {#if filtersOn}
                    <Button variant="ghost" size="sm" icon={FilterX} onclick={clearFilters}>Clear filters</Button>
                  {/if}
                </div>
              </div>

              <div class="results" class:is-loading={loading && !!result} aria-busy={loading ? 'true' : undefined} bind:this={results} use:resultKeys={{ onopen: openDocument }}>
                <p class="visually-hidden" role="status" aria-live="polite">{loading || !result ? '' : subtitle}</p>
                {#if error}
                  <InlineAlert kind="danger" title="Couldn’t load the sermons" live>
                    {error}
                    {#snippet actions()}<Button size="sm" onclick={invalidate}>Try again</Button>{/snippet}
                  </InlineAlert>
                {/if}
                {#if result?.missing.length}
                  <InlineAlert kind="warning">
                    {result.missing.length === 1 ? 'This topic no longer exists' : 'These topics no longer exist'}: {result.missing.join(', ')}.
                    {#snippet actions()}
                      <Button variant="secondary" size="sm" onclick={() => void go({ t: selection.filter((n) => !result?.missing.includes(n)) })}>Remove</Button>
                    {/snippet}
                  </InlineAlert>
                {/if}

                {#if !wantsHits}
                  <EmptyState icon={Tags} title="Browse by topic" compact>
                    Pick a topic to see its sermons. Add another to find sermons on both, or switch to Any for either.
                    {#if vocabulary && !vocabulary.curated}
                      <p><Button variant="secondary" size="sm" icon={Settings2} href={href('/settings/topics')}>Settings → Topics</Button></p>
                    {/if}
                  </EmptyState>
                {:else if !result && !error}
                  <Skeleton lines={6} height="44px" />
                {:else if !result}
                  <span></span>
                {:else}
                  {#if result.related.length}
                    <section class="related" aria-label="Topics often found with these">
                      <span class="kind">Often with {selection.length === 1 ? 'this' : 'these'}</span>
                      {#each result.related as topic (topic.id)}
                        <Chip label={`+ ${topic.name}`} count={topic.count} hue="topic" onclick={() => toggle(topic.name)} title="Add {topic.name}" />
                      {/each}
                    </section>
                  {/if}
                  {#if result.textMode === 'any'}
                    <p class="note">No sermon here has all of these words, so these have any of them.</p>
                  {/if}
                  {#if result.total === 0}
                    <EmptyState title="No sermons" compact>
                      {#if selection.length > 1 && match === 'all'}
                        No sermon has all of these topics{q.trim() ? ` and “${q.trim()}”` : ''}{filtersOn ? ' under these filters' : ''}.
                        <p><Button variant="secondary" size="sm" onclick={() => void go({ match: 'any' })}>Show sermons with any of them</Button></p>
                      {:else}
                        Nothing matches{filtersOn ? ' under these filters' : ''}.
                        {#if filtersOn}<p><Button variant="secondary" size="sm" icon={FilterX} onclick={clearFilters}>Clear filters</Button></p>{/if}
                      {/if}
                    </EmptyState>
                  {:else if textHits}
                    <TextHitList hits={textHits} {selectedId} onselect={select} />
                  {:else}
                    <ul class="list">
                      {#each rowHits as row (row.id)}
                        <SermonHit sermon={row} selected={row.id === selectedId} onselect={select}>
                          <p class="foot">
                            {#if row.mainTexts.length}
                              <span class="refs">{#each row.mainTexts as text, i (i)}{#if i > 0}{'; '}{/if}<ScriptureRef reference={text} />{/each}</span>
                            {/if}
                            {#if row.topics.length}
                              <span class="row-topics">
                                {#each row.topics as name (name)}<span class:hit-topic={isSelected(name)}>{name}</span>{/each}
                              </span>
                            {/if}
                          </p>
                        </SermonHit>
                      {/each}
                    </ul>
                  {/if}
                  {#if result.hits.length < result.total}
                    <p class="note">Showing the first {result.hits.length} of {result.total}. Add a topic or words to narrow it.</p>
                  {/if}
                {/if}
              </div>
            </div>
          {/snippet}
          {#snippet detail()}
            {#if selectedId !== null}
              <SermonDetail sermonId={selectedId} {active} bind:dirty={detailDirty} onclose={closePane} onopen={openFromPane} />
            {/if}
          {/snippet}
        </SplitView>
      </div>
    </div>
  </LibraryState>
</div>

<style>
  .view {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .layout {
    display: grid;
    grid-template-columns: minmax(220px, 280px) 1fr;
    height: 100%;
    min-height: 0;
  }
  .list-pane {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-right: 1px solid var(--border-default);
    background: var(--bg-surface);
  }
  .list-tools {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border-bottom: 1px solid var(--border-default);
  }
  .list-scroll {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-2) var(--space-2) var(--space-6);
  }
  .group-tools {
    display: flex;
    gap: var(--space-1);
    margin: 0 calc(-1 * var(--space-2));
  }
  .group + .group {
    margin-top: var(--space-2);
  }
  .group h2 {
    position: sticky;
    top: calc(-1 * var(--space-2));
    z-index: 1;
    margin: 0;
    background: var(--bg-surface);
  }
  .group-toggle {
    display: flex;
    width: 100%;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-2) var(--space-2) var(--space-1);
    border: none;
    border-bottom: 1px solid var(--border-default);
    border-radius: 0;
    background: none;
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-14);
    font-weight: var(--weight-semibold);
    text-align: left;
    cursor: pointer;
  }
  .group-toggle:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .group-toggle:disabled {
    cursor: default;
  }
  .group-name {
    flex: 1;
    min-width: 0;
  }
  .chevron {
    display: inline-flex;
    color: var(--text-tertiary);
    transition: transform var(--motion-fast) var(--ease-standard);
  }
  .chevron.open {
    transform: rotate(90deg);
  }
  .chosen-count {
    font-size: var(--text-12);
    font-weight: var(--weight-medium);
    color: var(--topic);
  }
  .group .topics {
    padding-top: var(--space-1);
  }
  .topics {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .topic {
    display: flex;
    width: 100%;
    justify-content: space-between;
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
  .topic:hover {
    background: var(--bg-hover);
  }
  .topic.chosen {
    background: var(--topic-bg);
    color: var(--topic);
    font-weight: var(--weight-semibold);
  }
  .count {
    font-size: var(--text-12);
    color: var(--text-secondary);
  }
  .note {
    margin: var(--space-2);
    font-size: var(--text-12);
    color: var(--text-secondary);
  }
  .content {
    min-height: 0;
    min-width: 0;
  }
  .scroll {
    height: 100%;
    overflow-y: auto;
  }
  .results-head {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-6);
    border-bottom: 1px solid var(--border-default);
  }
  .selection,
  .filters,
  .related {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }
  .selection {
    min-height: 32px;
  }
  .text {
    flex: 1 1 220px;
    max-width: 360px;
  }
  .combo {
    flex: 0 1 180px;
    min-width: 120px;
  }
  .archived {
    padding: 0 var(--space-2);
  }
  .results {
    max-width: 920px;
    padding: var(--space-4) var(--space-6) var(--space-8);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .related .kind {
    font-size: var(--text-12);
    font-weight: var(--weight-semibold);
    color: var(--text-tertiary);
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
  }
  .foot {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-3);
    margin: var(--space-1) 0 0;
    font-size: var(--text-12);
  }
  .row-topics {
    display: inline-flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    color: var(--text-tertiary);
  }
  .hit-topic {
    color: var(--topic);
    font-weight: var(--weight-semibold);
  }
</style>
