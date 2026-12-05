<!-- Renders confirm() requests (stores/dialogs.svelte.ts). Mounted once in App. -->
<script lang="ts">
  import Button from './Button.svelte';
  import Dialog from './Dialog.svelte';
  import { dialogs, settleConfirm } from '../stores/dialogs.svelte';

  let open = $state(false);
  let answered = false;

  $effect(() => {
    if (dialogs.current) {
      answered = false;
      open = true;
    }
  });

  // Answering unmounts the Dialog, which hands focus back as it goes
  function answer(ok: boolean) {
    answered = true;
    open = false;
    settleConfirm(ok);
  }

  // Esc, the close button or the backdrop: cancel
  function onclose() {
    if (!answered) settleConfirm(false);
  }
</script>

{#if dialogs.current}
  {@const request = dialogs.current}
  <Dialog bind:open title={request.title} description={request.message} role="alertdialog" {onclose}>
    {#snippet children()}{/snippet}
    {#snippet footer()}
      <Button variant="secondary" onclick={() => answer(false)}>{request.cancelLabel ?? 'Cancel'}</Button>
      <Button variant={request.danger ? 'danger' : 'primary'} data-autofocus onclick={() => answer(true)}>
        {request.confirmLabel ?? 'OK'}
      </Button>
    {/snippet}
  </Dialog>
{/if}
