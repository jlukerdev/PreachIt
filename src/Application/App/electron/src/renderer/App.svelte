<!--
  The app shell: sidebar, the schema banner, and the views. Views are kept
  mounted once visited (hidden when not current), so each keeps its scroll
  position, filters and selection while you go elsewhere and come back.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Search from '@lucide/svelte/icons/search';
  import BookOpen from '@lucide/svelte/icons/book-open';
  import Tags from '@lucide/svelte/icons/tags';
  import Sidebar from './lib/shell/Sidebar.svelte';
  import SchemaBanner from './lib/shell/SchemaBanner.svelte';
  import ShortcutsDialog from './lib/shell/ShortcutsDialog.svelte';
  import ToastRegion from './lib/components/ToastRegion.svelte';
  import ConfirmHost from './lib/components/ConfirmHost.svelte';
  import EmptyState from './lib/components/EmptyState.svelte';
  import Button from './lib/components/Button.svelte';
  import Overview from './views/Overview.svelte';
  import Sermons from './views/Sermons.svelte';
  import Series from './views/Series.svelte';
  import Indexing from './views/Indexing.svelte';
  import Settings from './views/Settings.svelte';
  import ComingSoon from './views/ComingSoon.svelte';
  import KitchenSink from './views/KitchenSink.svelte';
  import { route, startRouter, navigate, navigateHash, viewHref, back, forward } from './lib/router.svelte';
  import { initApp } from './lib/stores/app.svelte';
  import { initIndexer } from './lib/stores/indexer.svelte';
  import { dialogs } from './lib/stores/dialogs.svelte';
  import { bridge } from './lib/api';
  import { MAIN_NAV } from './lib/nav';
  import { inTextField, runShortcut } from './lib/shortcuts';
  import { isMac } from './lib/format';

  const VIEWS = ['overview', 'search', 'scriptures', 'topics', 'sermons', 'series', 'indexing', 'settings', 'kitchen-sink'];

  let collapsed = $state(localStorage.getItem('preachit.sidebarCollapsed') === '1');
  $effect(() => localStorage.setItem('preachit.sidebarCollapsed', collapsed ? '1' : '0'));

  let shortcutsOpen = $state(false);
  let visited = $state<Record<string, boolean>>({});
  const current = $derived(route.name === '' ? 'overview' : VIEWS.includes(route.name) ? route.name : 'not-found');
  $effect(() => {
    visited[current] = true;
  });

  // The page title follows the view (for the window switcher)
  $effect(() => {
    const item = MAIN_NAV.find((n) => n.name === current);
    const name = item?.label ?? (current === 'indexing' ? 'Indexing' : current === 'settings' ? 'Settings' : '');
    document.title = name ? `${name} · Preach It` : 'Preach It';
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

  onMount(() => {
    startRouter('/overview');
    void initApp();
    void initIndexer();
    const off = bridge().onNavigateHistory((direction) => (direction === 'back' ? back() : forward()));
    return off;
  });

  const modalOpen = () => !!dialogs.current || shortcutsOpen || !!document.querySelector('dialog[open]');

  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    const mac = isMac();
    const mod = mac ? event.metaKey : event.ctrlKey;
    const key = event.key;

    if (modalOpen()) return;

    if (mod && !event.shiftKey && !event.altKey) {
      const nav = MAIN_NAV.find((n) => n.shortcut === key);
      if (nav) {
        event.preventDefault();
        // Back to where that view was left, like its sidebar link
        void navigateHash(viewHref(nav.name, nav.path));
        return;
      }
      switch (key.toLowerCase()) {
        case 'k':
          event.preventDefault();
          // Phase 3: Search must focus its field when shown (this runs
          // before the route changes, so the handler can't rely on it)
          void navigate('/search');
          runShortcut('focus-search');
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

<svelte:window onkeydown={keydown} onmouseup={mouseup} />

<div class="shell">
  <Sidebar bind:collapsed />
  <main class="main" id="main">
    <SchemaBanner />
    <div class="views">
      {#if visited.overview}<div class="view" data-view="overview" hidden={current !== 'overview'}><Overview /></div>{/if}
      {#if visited.search}
        <div class="view" data-view="search" hidden={current !== 'search'}>
          <ComingSoon title="Search" icon={Search} description="One search box for passages and words in your sermons arrives in the next update." />
        </div>
      {/if}
      {#if visited.scriptures}
        <div class="view" data-view="scriptures" hidden={current !== 'scriptures'}>
          <ComingSoon title="Scriptures" icon={BookOpen} description="Browsing by book, chapter and passage arrives in the next update." />
        </div>
      {/if}
      {#if visited.topics}
        <div class="view" data-view="topics" hidden={current !== 'topics'}>
          <ComingSoon title="Topics" icon={Tags} description="Topics replace Categories and Themes once the topic list has been tidied up." />
        </div>
      {/if}
      {#if visited.sermons}<div class="view" data-view="sermons" hidden={current !== 'sermons'}><Sermons active={current === 'sermons'} /></div>{/if}
      {#if visited.series}<div class="view" data-view="series" hidden={current !== 'series'}><Series active={current === 'series'} /></div>{/if}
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

<ToastRegion />
<ConfirmHost />
<ShortcutsDialog bind:open={shortcutsOpen} />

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
