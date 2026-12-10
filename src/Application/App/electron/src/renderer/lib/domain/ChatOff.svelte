<!--
  #/ask while the chat isn't available (turned off, Claude off, no readable
  key): why, and the way to Settings › AI.
-->
<script lang="ts">
  import MessagesSquare from '@lucide/svelte/icons/messages-square';
  import EmptyState from '../components/EmptyState.svelte';
  import Button from '../components/Button.svelte';
  import TopBar from '../shell/TopBar.svelte';
  import { app } from '../stores/app.svelte';
  import { chatOffMessage, chatStatus } from '../chat';
  import { href } from '../router.svelte';

  const status = $derived(chatStatus(app.config));
</script>

<div class="view">
  <TopBar title="Ask" />
  <EmptyState icon={MessagesSquare} title="The chat is off">
    {chatOffMessage(status.reason, status.keyUnreadable)}.
    {#snippet actions()}
      <Button variant="primary" href={href('/settings', { section: 'ai' })}>Open Settings</Button>
    {/snippet}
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
