<!--
  The Anthropic API key, write-only: the renderer never receives a saved key
  (main keeps it encrypted with the OS keychain), only whether there is one
  and its last four characters. Enter a key to save it; Replace or Remove a
  saved one. Used by Settings › AI and the first-run setup.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import Eye from '@lucide/svelte/icons/eye';
  import EyeOff from '@lucide/svelte/icons/eye-off';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import TextField from '../components/TextField.svelte';
  import Button from '../components/Button.svelte';
  import InlineAlert from '../components/InlineAlert.svelte';
  import { app, updateConfig } from '../stores/app.svelte';
  import { toast } from '../stores/toasts.svelte';
  import { confirm } from '../stores/dialogs.svelte';

  interface Props {
    /** after a key is saved or removed */
    onchange?: () => void;
    /** what is being typed, for loading models with a key not yet saved */
    draft?: string;
  }

  let { onchange, draft = $bindable('') }: Props = $props();

  const config = $derived(app.config);
  let replacing = $state(false);
  let showKey = $state(false);
  let saving = $state(false);
  let input = $state<HTMLInputElement | null>(null);
  let replaceButton = $state<HTMLButtonElement | HTMLAnchorElement | null>(null);

  // Saving, removing and cancelling swap the field and the saved-key row:
  // keep focus on what takes the place of the control that was used
  async function focusAfterSwap() {
    await tick();
    (editing ? input : replaceButton)?.focus();
  }

  const editing = $derived(!config?.hasApiKey || replacing);
  const storageHint = $derived(
    config?.apiKeyStorage === 'keychain'
      ? `Encrypted with ${app.info?.platform === 'darwin' ? 'the macOS Keychain' : app.info?.platform === 'win32' ? 'Windows data protection' : 'the system keyring'} on this computer.`
      : 'Stored in your settings file on this computer (no system keychain is available to encrypt it).',
  );

  async function save() {
    const key = draft.trim();
    if (!key || saving) return;
    saving = true;
    try {
      await updateConfig({ apiKey: key });
      draft = '';
      replacing = false;
      showKey = false;
      toast.success('API key saved');
      void focusAfterSwap();
      onchange?.();
    } catch (e) {
      toast.error(`Couldn’t save the API key: ${(e as Error).message}`);
    } finally {
      saving = false;
    }
  }

  async function remove() {
    const ok = await confirm({
      title: 'Remove the API key?',
      message: 'Claude can’t analyze sermons until you add a key again.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await updateConfig({ apiKey: '' });
      toast.success('API key removed');
      void focusAfterSwap();
      onchange?.();
    } catch (e) {
      toast.error(`Couldn’t remove the API key: ${(e as Error).message}`);
    }
  }

  function startReplacing() {
    replacing = true;
    void focusAfterSwap();
  }

  function cancel() {
    replacing = false;
    draft = '';
    void focusAfterSwap();
  }
</script>

{#if config?.apiKeyUnreadable}
  <InlineAlert kind="warning" title="The saved API key couldn’t be read">
    Access to it in the keychain was refused. Enter the key again to save it.
  </InlineAlert>
{/if}

{#if editing}
  <TextField
    label={replacing ? 'New Anthropic API key' : 'Anthropic API key'}
    type={showKey ? 'text' : 'password'}
    bind:value={draft}
    bind:input
    placeholder="sk-ant-…"
    autocomplete="off"
    spellcheck={false}
    mono
    hint={storageHint}
    onkeydown={(event) => {
      if (event.key === 'Enter') void save();
      if (event.key === 'Escape' && replacing) {
        event.stopPropagation();
        cancel();
      }
    }}
  >
    {#snippet trailing()}
      <Button
        icon={showKey ? EyeOff : Eye}
        iconOnly
        label={showKey ? 'Hide API key' : 'Show API key'}
        pressed={showKey}
        onclick={() => (showKey = !showKey)}
      />
      <Button variant="primary" disabled={!draft.trim() || saving} onclick={save}>{saving ? 'Saving…' : 'Save'}</Button>
      {#if replacing}<Button variant="ghost" onclick={cancel}>Cancel</Button>{/if}
    {/snippet}
  </TextField>
{:else}
  <div class="saved">
    <KeyRound size={16} aria-hidden="true" />
    <div class="text">
      <p class="label">Anthropic API key saved <span class="mono">…{config?.apiKeyHint}</span></p>
      <p class="hint">{storageHint}</p>
    </div>
    <Button bind:element={replaceButton} onclick={startReplacing}>Replace…</Button>
    <Button variant="ghost" onclick={remove}>Remove</Button>
  </div>
{/if}

<style>
  .saved {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    color: var(--text-secondary);
  }
  .text {
    flex: 1;
    min-width: 0;
  }
  .label {
    font-size: var(--text-13);
    font-weight: var(--weight-medium);
    color: var(--text-primary);
  }
  .mono {
    font-family: var(--font-mono);
    font-weight: var(--weight-regular);
    color: var(--text-secondary);
  }
  .hint {
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
</style>
