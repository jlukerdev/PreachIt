<!--
  Ask your library: a chat where Claude answers questions about the
  sermons by searching and reading the library (src/main/chat). App.svelte
  mounts it only while the chat is available (lib/chat.ts), so nothing here
  stays subscribed to chat-event once Claude is turned off.
-->
<script lang="ts">
  import TopBar from '../lib/shell/TopBar.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import MessagesSquare from '@lucide/svelte/icons/messages-square';

  // active: whether the view is showing (the shell keeps it mounted)
  let { active }: { active: boolean } = $props();
</script>

<div class="view" class:active>
  <TopBar title="Ask" />
  <EmptyState icon={MessagesSquare} title="Ask your library">
    Ask questions about your sermons in plain words.
  </EmptyState>
</div>

<style>
  .view {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
</style>
