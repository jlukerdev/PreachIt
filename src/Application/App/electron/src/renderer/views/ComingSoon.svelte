<!-- Views that arrive in a later phase; the classic interface has them meanwhile. -->
<script lang="ts">
  import type { IconComponent } from '../lib/icons';
  import TopBar from '../lib/shell/TopBar.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import Button from '../lib/components/Button.svelte';
  import { switchToClassic } from '../lib/stores/app.svelte';

  interface Props {
    title: string;
    icon: IconComponent;
    description: string;
  }

  let { title, icon, description }: Props = $props();

  const useClassic = () => switchToClassic();
</script>

<div class="view">
  <TopBar {title} />
  <EmptyState {icon} title="{title} is being rebuilt">
    {description} Until then, the classic interface still has it.
    {#snippet actions()}
      <Button onclick={useClassic}>Use the classic interface</Button>
      <Button href="#/sermons" variant="primary">Browse sermons</Button>
    {/snippet}
  </EmptyState>
</div>

<style>
  .view {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
</style>
