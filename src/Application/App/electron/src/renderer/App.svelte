<!--
  The app shell: sidebar, the schema and library banners, and the views. Views are kept
  mounted once visited (hidden when not current), so each keeps its scroll
  position, filters and selection while you go elsewhere and come back.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Sidebar from './lib/shell/Sidebar.svelte';
  import SchemaBanner from './lib/shell/SchemaBanner.svelte';
  import LibraryBanner from './lib/shell/LibraryBanner.svelte';
  import ShortcutsDialog from './lib/shell/ShortcutsDialog.svelte';
  import CommandPalette from './lib/shell/CommandPalette.svelte';
  import ToastRegion from './lib/components/ToastRegion.svelte';
  import ConfirmHost from './lib/components/ConfirmHost.svelte';
  import EmptyState from './lib/components/EmptyState.svelte';
  import Button from './lib/components/Button.svelte';
  import Overview from './views/Overview.svelte';
  import Inbox from './views/Inbox.svelte';
  import Sermons from './views/Sermons.svelte';
  import Series from './views/Series.svelte';
  import Indexing from './views/Indexing.svelte';
  import Settings from './views/Settings.svelte';
  import Search from './views/Search.svelte';
  import Scriptures from './views/Scriptures.svelte';
  import Topics from './views/Topics.svelte';
  import KitchenSink from './views/KitchenSink.svelte';
  import Welcome from './views/Welcome.svelte';
  import Organize from './views/Organize.svelte';
  import Ask from './views/Ask.svelte';
  import ChatOff from './lib/domain/ChatOff.svelte';
  import { route, startRouter, navigate, navigateHash, viewHref, back, forward } from './lib/router.svelte';
  import { app, initApp, updateConfig } from './lib/stores/app.svelte';
  import { firstRunAction } from './lib/first-run';
  import { initIndexer } from './lib/stores/indexer.svelte';
  import { refreshInbox } from './lib/stores/inbox.svelte';
  import { initMigration } from './lib/stores/migration.svelte';
  import { dialogs } from './lib/stores/dialogs.svelte';
  import { palette, openPalette } from './lib/stores/palette.svelte';
  import { bridge } from './lib/api';
  import { ASK_NAV, INBOX_NAV, mainNav } from './lib/nav';
  import { chatStatus } from './lib/chat';
  import { inTextField, runShortcut } from './lib/shortcuts';
  import { isMac } from './lib/format';

  const VIEWS = ['overview', 'search', 'scriptures', 'topics', 'inbox', 'sermons', 'series', 'ask', 'indexing', 'settings', 'kitchen-sink', 'welcome', 'organize'];

  let collapsed = $state(localStorage.getItem('preachit.sidebarCollapsed') === '1');
  $effect(() => localStorage.setItem('preachit.sidebarCollapsed', collapsed ? '1' : '0'));

  let shortcutsOpen = $state(false);
  let visited = $state<Record<string, boolean>>({});
  const current = $derived(route.name === '' ? 'overview' : VIEWS.includes(route.name) ? route.name : 'not-found');
  $effect(() => {
    if (current !== 'welcome' && current !== 'organize') visited[current] = true;
  });
  // The chat shows only while it is available; once it isn't, its kept-alive
  // view is unmounted (nothing stays subscribed to chat-event)
  const chatOn = $derived(chatStatus(app.config).available);

  // The page title follows the view (for the window switcher)
  $effect(() => {
    const item = [...mainNav(app.config), ASK_NAV, INBOX_NAV].find((n) => n.name === current);
    const name = item?.label ?? (current === 'indexing' ? 'Indexing' : current === 'settings' ? 'Settings' : current === 'welcome' ? 'Setup' : current === 'organize' ? 'Reorganize library' : '');
    document.title = name ? `${name} · Preach It` : 'Preach It';
  });

  // What waits in the inbox (the sidebar counts it): read again when the
  // library changed, and on coming back from Finder, Explorer or Word
  $effect(() => {
    void app.dataVersion;
    if (app.ready) void refreshInbox();
  });

  // Move focus to the new view's heading, so keyboard and screen-reader
  // users land on what changed (not on first load)
  let firstView = true;
  $effect(() => {
    void current;
    if (firstView) {
      firstView = false;
      return;
    }
    requestAnimationFrame(() => {
      const heading = document.querySelector<HTMLElement>(`[data-view="${current}"] h1`);
      if (heading && !document.querySelector('[data-view]:not([hidden]) :focus')) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
    });
  });

  async function start() {
    await initApp();
    if (!app.ready) return;
    const action = firstRunAction(app.config, app.connected, route.name);
    if (action === 'complete') await updateConfig({ setupComplete: true }).catch(() => {});
    else if (action === 'welcome') void navigate('/welcome', { replace: true });
  }

  onMount(() => {
    startRouter('/overview');
    void start();
    initIndexer().catch((error) => console.error('Could not read the indexer status', error));
    initMigration().catch((error) => console.error('Could not read where reorganizing the library was left', error));
    const off = bridge().onNavigateHistory((direction) => (direction === 'back' ? back() : forward()));
    return off;
  });

  const modalOpen = () => !!dialogs.current || shortcutsOpen || palette.open || !!document.querySelector('dialog[open]');

  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    const mac = isMac();
    const mod = mac ? event.metaKey : event.ctrlKey;
    const key = event.key;

    if (modalOpen()) return;

    if (mod && !event.shiftKey && !event.altKey) {
      const nav = mainNav(app.config, app.library).find((n) => n.shortcut === key);
      if (nav) {
        event.preventDefault();
        // Back to where that view was left, like its sidebar link
        void navigateHash(viewHref(nav.name, nav.path));
        return;
      }
      switch (key.toLowerCase()) {
        case 'k':
          event.preventDefault();
          // On the Search page its own box takes it; elsewhere the palette
          if (current === 'search' && runShortcut('focus-search')) return;
          openPalette();
          return;
        case ',':
          event.preventDefault();
          void navigateHash(viewHref('settings', '/settings'));
          return;
        case '[':
          event.preventDefault();
          back();
          return;
        case ']':
          event.preventDefault();
          forward();
          return;
        case 'f':
          if (runShortcut('focus-filter')) event.preventDefault();
          return;
        case 'o':
          if (runShortcut('open-document')) event.preventDefault();
          return;
        case '/':
          event.preventDefault();
          shortcutsOpen = true;
          return;
      }
    }
    // Alt+←/→ for history on Windows and Linux
    if (!mac && event.altKey && !mod && (key === 'ArrowLeft' || key === 'ArrowRight')) {
      event.preventDefault();
      if (key === 'ArrowLeft') back();
      else forward();
      return;
    }
    if (key === 'Escape' && !inTextField(event)) {
      if (runShortcut('escape')) event.preventDefault();
    }
  }

  // Mouse back/forward buttons (3 and 4) on macOS. On Windows and Linux main
  // already turns them into navigate-history (app-command), so handling them
  // here too would go two steps.
  function mouseup(event: MouseEvent) {
    if (!isMac()) return;
    if (event.button === 3) {
      event.preventDefault();
      back();
    } else if (event.button === 4) {
      event.preventDefault();
      forward();
    }
  }
</script>

<svelte:window onkeydown={keydown} onmouseup={mouseup} onfocus={() => void refreshInbox()} />

{#if current === 'welcome'}
<Welcome />
{:else if current === 'organize'}
<Organize />
{:else}
<div class="shell">
  <Sidebar bind:collapsed />
  <main class="main" id="main">
    <SchemaBanner />
    <LibraryBanner />
    <div class="views">
      {#if visited.overview}<div class="view" data-view="overview" hidden={current !== 'overview'}><Overview active={current === 'overview'} /></div>{/if}
      {#if visited.search}<div class="view" data-view="search" hidden={current !== 'search'}><Search active={current === 'search'} /></div>{/if}
      {#if visited.scriptures}<div class="view" data-view="scriptures" hidden={current !== 'scriptures'}><Scriptures active={current === 'scriptures'} /></div>{/if}
      {#if visited.topics}<div class="view" data-view="topics" hidden={current !== 'topics'}><Topics active={current === 'topics'} /></div>{/if}
      {#if visited.inbox}<div class="view" data-view="inbox" hidden={current !== 'inbox'}><Inbox active={current === 'inbox'} /></div>{/if}
      {#if visited.sermons}<div class="view" data-view="sermons" hidden={current !== 'sermons'}><Sermons active={current === 'sermons'} /></div>{/if}
      {#if visited.series}<div class="view" data-view="series" hidden={current !== 'series'}><Series active={current === 'series'} /></div>{/if}
      {#if visited.ask && chatOn}<div class="view" data-view="ask" hidden={current !== 'ask'}><Ask active={current === 'ask'} /></div>{/if}
      {#if current === 'ask' && app.config && !chatOn}<div class="view" data-view="ask"><ChatOff /></div>{/if}
      {#if visited.indexing}<div class="view" data-view="indexing" hidden={current !== 'indexing'}><Indexing /></div>{/if}
      {#if visited.settings}<div class="view" data-view="settings" hidden={current !== 'settings'}><Settings active={current === 'settings'} /></div>{/if}
      {#if visited['kitchen-sink']}<div class="view" data-view="kitchen-sink" hidden={current !== 'kitchen-sink'}><KitchenSink /></div>{/if}
      {#if current === 'not-found'}
        <div class="view" data-view="not-found">
          <EmptyState title="Page not found">
            {#snippet actions()}<Button href="#/overview" variant="primary">Go to Overview</Button>{/snippet}
          </EmptyState>
        </div>
      {/if}
    </div>
  </main>
</div>
{/if}

<ToastRegion />
<ConfirmHost />
<ShortcutsDialog bind:open={shortcutsOpen} />
<CommandPalette />

<style>
  .shell {
    display: flex;
    height: 100%;
  }
  .main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .views {
    flex: 1;
    min-height: 0;
    position: relative;
  }
  .view {
    position: absolute;
    inset: 0;
  }
  .view[hidden] {
    display: none;
  }
</style>
