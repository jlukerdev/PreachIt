<!--
  The ⌘K search palette, over any view. Searches as you type (the same
  search as the Search page, without its filters): the passage's sermons
  first, then text matches, then matching series and topics. ↑/↓ move, ↵
  opens the result (a sermon opens on the Search page with this query),
  ⌘↵ opens the sermon's document, Esc closes. The last option always opens
  the full Search page.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import SearchIcon from '@lucide/svelte/icons/search';
  import BookOpen from '@lucide/svelte/icons/book-open';
  import Library from '@lucide/svelte/icons/library';
  import Tag from '@lucide/svelte/icons/tag';
  import FileText from '@lucide/svelte/icons/file-text';
  import CornerDownLeft from '@lucide/svelte/icons/corner-down-left';
  import MessagesSquare from '@lucide/svelte/icons/messages-square';
  import { chatStatus } from '../chat';
  import Badge from '../components/Badge.svelte';
  import Highlight from '../components/Highlight.svelte';
  import Kbd from '../components/Kbd.svelte';
  import Spinner from '../components/Spinner.svelte';
  import { bridge, db } from '../api';
  import { app, canQuery } from '../stores/app.svelte';
  import { palette, closePalette } from '../stores/palette.svelte';
  import { searchState, addRecentSearch, recentSearches, toFilters, activeSearchFilters } from '../stores/search.svelte';
  import { toast } from '../stores/toasts.svelte';
  import { href, navigateHash } from '../router.svelte';
  import { hasInbox, INBOX_NAV } from '../nav';
  import { topicsHref } from '../topic-links';
  import { pageForRefs } from '../scripture-links';
  import { ROLE_LABELS, formatPreached, plural, shortcutLabel } from '../format';
  import type { IconComponent } from '../icons';
  import type { PassageHit, SearchResult, TextHit } from '../types';

  const PASSAGE_SHOWN = 5;
  const TEXT_SHOWN = 8;

  type Option =
    | { kind: 'sermon'; id: number; hit: PassageHit | TextHit; group: string }
    | { kind: 'link'; hash: string; label: string; icon: IconComponent; group: string; recent?: string };

  const id = $props.id();
  let dialog = $state<HTMLDialogElement | null>(null);
  let input = $state<HTMLInputElement | null>(null);
  let list = $state<HTMLElement | null>(null);
  let q = $state('');
  let result = $state<SearchResult | null>(null);
  let resultFor = $state('');
  let loading = $state(false);
  let error = $state<string | null>(null);
  let activeIndex = $state(0);
  let returnFocus: HTMLElement | null = null;
  let request = 0;

  // Open/close the native modal dialog with the store (and nothing else:
  // the search state it starts from must not reopen it)
  $effect(() => {
    const open = palette.open;
    if (!dialog) return;
    untrack(() => {
      if (!dialog) return;
      if (open && !dialog.open) {
        returnFocus = document.activeElement as HTMLElement | null;
        q = searchState.q;
        activeIndex = 0;
        dialog.showModal();
        input?.focus();
        input?.select();
      } else if (!open && dialog.open) {
        dialog.close();
      }
    });
  });

  function onclose() {
    palette.open = false;
    // Focus goes back where it was, unless we navigated somewhere
    if (returnFocus && document.contains(returnFocus) && !navigated) returnFocus.focus();
    returnFocus = null;
    navigated = false;
  }
  let navigated = false;

  // Search as you type
  $effect(() => {
    const text = q;
    void app.dataVersion;
    if (!palette.open) return;
    const filters = toFilters(searchState.filters);
    // Whatever is still in flight is for older text
    ++request;
    if (!text.trim() || !canQuery()) {
      result = null;
      resultFor = text;
      loading = false;
      error = null;
      return;
    }
    const timer = setTimeout(async () => {
      const mine = ++request;
      loading = true;
      try {
        const next = await db.search({ q: text, filters, limit: TEXT_SHOWN });
        if (mine !== request) return;
        result = next;
        resultFor = text;
        error = null;
        activeIndex = 0;
        if (list) list.scrollTop = 0;
      } catch (e) {
        if (mine !== request) return;
        error = (e as Error).message;
        // Don't list the previous text's hits under the new text
        result = null;
        resultFor = text;
      } finally {
        if (mine === request) loading = false;
      }
    }, 150);
    return () => {
      clearTimeout(timer);
      ++request;
    };
  });
  const filtersOn = $derived(activeSearchFilters(searchState.filters));

  const passage = $derived(result?.passage ?? null);
  const passageHits = $derived(passage ? passage.hits.slice(0, PASSAGE_SHOWN) : []);
  const textHits = $derived.by(() => {
    // A sermon already listed under the passage isn't repeated
    const shown = new Set(passageHits.map((h) => h.id));
    return (result?.text.hits ?? []).filter((h) => !shown.has(h.id)).slice(0, TEXT_SHOWN);
  });
  const entities = $derived(result?.entities ?? { topics: [], series: [] });

  const chatOn = $derived(chatStatus(app.config).available);
  const options = $derived.by((): Option[] => {
    const out: Option[] = [];
    const text = q.trim();
    if (!text) {
      for (const recent of recentSearches.items.slice(0, 6)) {
        out.push({ kind: 'link', hash: href('/search', { q: recent }), label: recent, icon: SearchIcon, group: 'recent', recent });
      }
      out.push({ kind: 'link', hash: href('/scriptures'), label: 'Browse Scriptures', icon: BookOpen, group: 'go' });
      out.push({ kind: 'link', hash: href('/search'), label: 'Open the Search page', icon: SearchIcon, group: 'go' });
      if (hasInbox(app.library)) out.push({ kind: 'link', hash: href('/inbox'), label: 'Open the Inbox', icon: INBOX_NAV.icon, group: 'go' });
      if (chatOn) out.push({ kind: 'link', hash: href('/ask'), label: 'Ask your library', icon: MessagesSquare, group: 'go' });
      return out;
    }
    if (passage && passage.display) {
      for (const hit of passageHits) out.push({ kind: 'sermon', id: hit.id, hit, group: 'passage' });
      out.push({ kind: 'link', hash: pageForRefs(passage.refs), label: `Open ${passage.display} in Scriptures`, icon: BookOpen, group: 'passage' });
    }
    for (const hit of textHits) out.push({ kind: 'sermon', id: hit.id, hit, group: 'text' });
    for (const s of entities.series) {
      out.push({ kind: 'link', hash: href(`/series/${s.id}`), label: s.name, icon: Library, group: 'names' });
    }
    for (const t of entities.topics) {
      out.push({ kind: 'link', hash: topicsHref([t.name]), label: t.name, icon: Tag, group: 'names' });
    }
    out.push({ kind: 'link', hash: href('/search', { q: text }), label: `See all results for “${text}”`, icon: SearchIcon, group: 'all' });
    // Ask your library, with the question filled in (only while the chat is available)
    if (chatOn) out.push({ kind: 'link', hash: href('/ask', { q: text }), label: `Ask about “${text}”`, icon: MessagesSquare, group: 'ask' });
    return out;
  });
  const indexOf = (option: Option) => options.indexOf(option);
  const optionId = (index: number) => `${id}-opt-${index}`;
  const groupOptions = (group: string) => options.filter((o) => o.group === group);

  $effect(() => {
    if (activeIndex >= options.length) activeIndex = Math.max(0, options.length - 1);
  });

  function activate(option: Option | undefined, openDoc = false) {
    if (!option) return;
    const text = q.trim();
    if (option.kind === 'sermon') {
      if (openDoc) {
        void openDocument(option.id);
        return;
      }
      addRecentSearch(text);
      go(href('/search', { q: text, sermon: option.id }));
      return;
    }
    if (option.group === 'all' || option.recent) addRecentSearch(option.recent ?? text);
    go(option.hash);
  }

  function go(hash: string) {
    navigated = true;
    closePalette();
    void navigateHash(hash);
  }

  async function openDocument(sermonId: number) {
    try {
      const outcome = await bridge().openDocument(sermonId);
      if (!outcome.success) toast.error(outcome.error || 'Couldn’t open the document');
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  function keydown(event: KeyboardEvent) {
    const count = options.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!count) return;
      activeIndex = (activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
      requestAnimationFrame(() => list?.querySelector(`#${CSS.escape(optionId(activeIndex))}`)?.scrollIntoView?.({ block: 'nearest' }));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // Results not yet in for what was typed: wait for the full Search page
      if (resultFor !== q && q.trim()) {
        addRecentSearch(q);
        go(href('/search', { q: q.trim() }));
        return;
      }
      activate(options[activeIndex], event.metaKey || event.ctrlKey);
    }
  }

  // A click on the backdrop (outside the panel) closes
  function backdropClick(event: MouseEvent) {
    if (event.target === dialog) closePalette();
  }

  const GROUP_TITLES: Record<string, string> = {
    recent: 'Recent searches',
    go: 'Go to',
    passage: 'Passage',
    text: 'Text matches',
    names: 'Series and topics',
  };
  const groupsShown = $derived(['recent', 'go', 'passage', 'text', 'names', 'all', 'ask'].filter((g) => groupOptions(g).length));
  const openKey = $derived(shortcutLabel('↵', app.info?.platform));
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog bind:this={dialog} class="palette" aria-label="Search" {onclose} oncancel={() => (palette.open = false)} onclick={backdropClick}>
  <div class="panel">
    <div class="field">
      <SearchIcon size={18} aria-hidden="true" />
      <input
        bind:this={input}
        bind:value={q}
        class="input"
        type="text"
        role="combobox"
        aria-expanded="true"
        aria-controls="{id}-list"
        aria-activedescendant={options.length ? optionId(activeIndex) : undefined}
        aria-autocomplete="list"
        aria-label="Search sermons"
        placeholder="Search a passage or words…"
        autocomplete="off"
        spellcheck="false"
        onkeydown={keydown}
      />
      {#if loading}<Spinner size={14} label="Searching" />{/if}
      <Kbd keys="Esc" />
    </div>

    <div class="messages" aria-live="polite">
      {#if filtersOn && q.trim()}
        <p class="message subtle">The Search page’s filters apply ({filtersOn}).</p>
      {/if}
      {#if error}
        <p class="message">Search failed: {error}</p>
      {/if}
      {#if q.trim() && !canQuery()}
        <p class="message">
          {#if app.databaseError || (app.connected && !app.schema)}
            The library database couldn’t be read{app.databaseError ? `: ${app.databaseError.replace(/\.$/, '')}` : ''}.
            <a href="#/overview" onclick={() => closePalette()}>Details</a>
          {:else if app.connected}
            The library database needs an upgrade before it can be searched.
            <a href="#/overview" onclick={() => closePalette()}>Upgrade it</a>
          {:else}
            There’s no library to search yet.
            <a href="#/welcome" onclick={() => closePalette()}>Set up your library</a>
          {/if}
        </p>
      {/if}
      {#if passage && !passage.total && q.trim()}
        <p class="message">No sermon cites {passage.display}{passage.textFilter ? ` and also matches “${passage.textFilter}”` : ''}.</p>
      {/if}
      {#if result && q.trim() && result.text.suggestion}
        <p class="message">
          {#if !result.text.total && !passage?.total}Nothing contains “{result.query.text}”.{:else}No sermon has all of these words.{/if}
          Did you mean <button type="button" class="suggestion" onclick={() => { q = result?.text.suggestion ?? q; input?.focus(); }}>{result.text.suggestion}</button>?
        </p>
      {:else if result && q.trim() && result.query.text && !result.text.total && !passage?.total}
        <p class="message">Nothing contains “{result.query.text}”.</p>
      {/if}
    </div>

    <div class="list" id="{id}-list" role="listbox" aria-label="Results" bind:this={list}>
      {#each groupsShown as group (group)}
        <div class="group" role="group" aria-labelledby={GROUP_TITLES[group] ? `${id}-g-${group}` : undefined} aria-label={GROUP_TITLES[group] ? undefined : group === 'ask' ? 'Ask' : 'More'}>
          {#if GROUP_TITLES[group]}
            <div class="group-title" id="{id}-g-{group}">
              {GROUP_TITLES[group]}
              {#if group === 'passage' && passage}
                <span class="scripture">{passage.display}</span>
                <span class="tabular">· {plural(passage.total, 'sermon')}</span>
              {/if}
              {#if group === 'text' && result}
                <span class="tabular">· {result.text.total}</span>
              {/if}
            </div>
          {/if}
          {#each groupOptions(group) as option (option.kind === 'sermon' ? `s${option.id}` : option.hash + option.label)}
            {@const index = indexOf(option)}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div
              id={optionId(index)}
              class="option"
              class:active={index === activeIndex}
              role="option"
              aria-selected={index === activeIndex}
              tabindex="-1"
              onclick={() => activate(option)}
              onmousedown={(event) => event.preventDefault()}
              onmousemove={() => (activeIndex = index)}
            >
              {#if option.kind === 'sermon'}
                {@const hit = option.hit}
                {#if hit}
                  <FileText size={16} aria-hidden="true" />
                  <span class="text">
                    <span class="line">
                      <span class="title">{hit.title || hit.filename}</span>
                      {#if 'role' in hit}<Badge kind={hit.role === 'main' ? 'accent' : 'neutral'}>{ROLE_LABELS[hit.role]}</Badge>{/if}
                    </span>
                    {#if 'matches' in hit}
                      <span class="sub"><span class="scripture">{hit.matches.map((m) => m.ref).join('; ')}</span>{#if hit.matches[0]?.context}{' — '}{hit.matches[0].context}{/if}</span>
                    {:else if 'snippet' in hit && hit.snippet}
                      <span class="sub"><Highlight html={hit.snippet} /></span>
                    {/if}
                  </span>
                  <span class="date tabular">{formatPreached(hit.preachedDate, hit.year, '')}</span>
                {/if}
              {:else}
                {@const Icon = option.icon}
                <Icon size={16} aria-hidden="true" />
                <span class="text"><span class="title plain">{option.label}</span></span>
              {/if}
              {#if index === activeIndex}<CornerDownLeft size={14} aria-hidden="true" class="enter" />{/if}
            </div>
          {/each}
        </div>
      {/each}
    </div>

    <div class="foot">
      <span><Kbd keys="↑" /> <Kbd keys="↓" /> move</span>
      <span><Kbd keys="↵" /> open</span>
      <span><Kbd keys={openKey} /> open document</span>
    </div>
  </div>
</dialog>

<style>
  .palette {
    width: min(680px, calc(100vw - 48px));
    max-height: min(620px, calc(100vh - 120px));
    margin: 72px auto auto;
    padding: 0;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-lg);
    background: var(--bg-raised);
    color: var(--text-primary);
    box-shadow: var(--shadow-2);
    overflow: hidden;
  }
  .palette::backdrop {
    background: var(--scrim);
  }
  .panel {
    display: flex;
    flex-direction: column;
    max-height: inherit;
  }
  .field {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4);
    border-bottom: 1px solid var(--border-default);
    color: var(--text-tertiary);
  }
  .input {
    flex: 1;
    min-width: 0;
    border: none;
    background: none;
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-16);
    outline: none;
  }
  .list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: var(--space-2);
  }
  .message {
    margin: var(--space-2) var(--space-3);
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  .suggestion {
    padding: 0;
    border: none;
    background: none;
    color: var(--accent-fg);
    font: inherit;
    font-weight: var(--weight-semibold);
    text-decoration: underline;
    cursor: pointer;
  }
  .group + .group {
    margin-top: var(--space-2);
  }
  .group-title {
    display: flex;
    gap: var(--space-1);
    padding: var(--space-1) var(--space-3);
    font-size: var(--text-12);
    font-weight: var(--weight-semibold);
    color: var(--text-tertiary);
  }
  .group-title .tabular {
    font-weight: var(--weight-regular);
  }
  .option {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    color: var(--text-secondary);
    cursor: pointer;
  }
  .option.active {
    background: var(--bg-selected);
    color: var(--text-primary);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .line {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
  }
  .title {
    color: var(--text-primary);
    font-size: var(--text-14);
    font-weight: var(--weight-medium);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .title.plain {
    font-weight: var(--weight-regular);
  }
  .sub {
    font-size: var(--text-12);
    color: var(--text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .scripture {
    color: var(--scripture);
  }
  .date {
    flex-shrink: 0;
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .option :global(.enter) {
    flex-shrink: 0;
    color: var(--text-tertiary);
  }
  .foot {
    display: flex;
    gap: var(--space-4);
    padding: var(--space-2) var(--space-4);
    border-top: 1px solid var(--border-default);
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
</style>
