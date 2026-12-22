<script lang="ts">
  import Dialog from '../components/Dialog.svelte';
  import Kbd from '../components/Kbd.svelte';
  import { modLabel } from '../format';
  import { app } from '../stores/app.svelte';
  import { chatStatus } from '../chat';
  import { hasInbox } from '../nav';

  let { open = $bindable(false) }: { open?: boolean } = $props();
  const mod = $derived(modLabel(app.info?.platform));
  const join = (key: string) => (mod === '⌘' ? `⌘${key}` : `Ctrl+${key}`);

  const groups = $derived([
    {
      name: 'Everywhere',
      items: [
        [join('K'), 'Search (the Search page’s box when it is open)'],
        [`${join('1')} – ${join('6')}`, 'Overview, Search, Scriptures, Topics, Sermons, Series'],
        ...(chatStatus(app.config).available ? [[join('7'), 'Ask']] : []),
        ...(hasInbox(app.library) ? [[join('8'), 'Inbox']] : []),
        [join(','), 'Settings'],
        [`${join('[')}  ${join(']')}`, 'Back / forward'],
        [join('/'), 'This list'],
      ],
    },
    {
      name: 'Lists and details',
      items: [
        [join('F'), 'Filter the page'],
        ['↑  ↓', 'Previous / next sermon or result'],
        [join('↵'), 'Open the result’s document (search results)'],
        [join('O'), 'Open the sermon document'],
        ['Esc', 'Close the detail pane or dialog'],
      ],
    },
    {
      name: 'Scriptures',
      items: [
        [join('F'), 'Find a passage'],
        ['←  →', 'Move along the chapter strip or verse bars'],
      ],
    },
  ]);
</script>

<Dialog bind:open title="Keyboard shortcuts" width="520px">
  {#each groups as group (group.name)}
    <h3>{group.name}</h3>
    <dl>
      {#each group.items as [keys, what] (keys)}
        <dt><Kbd {keys} /></dt>
        <dd>{what}</dd>
      {/each}
    </dl>
  {/each}
</Dialog>

<style>
  h3 {
    font-size: var(--text-12);
    color: var(--text-secondary);
    margin: var(--space-2) 0;
  }
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--space-2) var(--space-4);
    align-items: center;
    font-size: var(--text-13);
  }
</style>
