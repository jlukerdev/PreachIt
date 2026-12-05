<!--
  A load that failed. Nothing loaded yet: a full empty state; something
  already showing (`stale`): a compact alert above it, so a failed refresh
  doesn't take the page away. Try again re-runs every view's loads
  (invalidate) unless `retry` says otherwise.
-->
<script lang="ts">
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import EmptyState from './EmptyState.svelte';
  import InlineAlert from './InlineAlert.svelte';
  import Button from './Button.svelte';
  import { invalidate } from '../stores/app.svelte';
  import { sentence } from '../format';

  interface Props {
    title: string;
    message: string;
    /** content from an earlier load is still shown below */
    stale?: boolean;
    compact?: boolean;
    retry?: () => void;
  }

  let { title, message, stale = false, compact = false, retry = invalidate }: Props = $props();
</script>

{#if stale}
  <InlineAlert kind="danger" {title} live>
    {sentence(message)} What is shown may be out of date.
    {#snippet actions()}<Button size="sm" onclick={retry}>Try again</Button>{/snippet}
  </InlineAlert>
{:else}
  <div role="alert">
    <EmptyState icon={CircleAlert} {title} {compact}>
      {message}
      {#snippet actions()}<Button onclick={retry}>Try again</Button>{/snippet}
    </EmptyState>
  </div>
{/if}
