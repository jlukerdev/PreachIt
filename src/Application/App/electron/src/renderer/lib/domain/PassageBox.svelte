<!--
  "Find passage": type a reference ("Jn 3:1-21", "Rom 8; 12"), see how it
  reads as you type, and press Enter to open it in Scriptures (a whole book
  or chapter opens its own page). Parsing is the indexer's own parser, run
  in the main process.
-->
<script lang="ts">
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import Button from '../components/Button.svelte';
  import { db } from '../api';
  import { navigateHash } from '../router.svelte';
  import { pageForRefs } from '../scripture-links';
  import type { ParsedScripture } from '../types';

  interface Props {
    value?: string;
    input?: HTMLInputElement | null;
  }

  let { value = $bindable(''), input = $bindable(null) }: Props = $props();
  const id = $props.id();

  let parsed = $state<ParsedScripture | null>(null);
  let parsedFor = '';
  let showError = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function parse(text: string): Promise<ParsedScripture | null> {
    if (!text.trim()) return null;
    try {
      return await db.scriptureParse(text);
    } catch (e) {
      return { refs: [], display: null, rest: null, error: (e as Error).message };
    }
  }

  function oninput() {
    showError = false;
    clearTimeout(timer);
    const text = value;
    timer = setTimeout(async () => {
      const result = await parse(text);
      if (text !== value) return;
      parsed = result;
      parsedFor = text;
    }, 150);
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    clearTimeout(timer);
    const text = value;
    if (!text.trim()) {
      input?.focus();
      return;
    }
    const result = parsedFor === text && parsed ? parsed : await parse(text);
    parsed = result;
    parsedFor = text;
    if (!result || !result.refs.length) {
      showError = true;
      return;
    }
    void navigateHash(pageForRefs(result.refs));
  }

  const preview = $derived(
    !value.trim() || !parsed || parsedFor !== value
      ? ''
      : parsed.refs.length
        ? `Opens ${parsed.display}`
        : showError
          ? (parsed.error ?? 'Not a passage')
          : '',
  );
</script>

<form class="box" onsubmit={submit} role="search" aria-label="Find a passage">
  <label class="label" for={id}>Find passage</label>
  <div class="row">
    <input
      {id}
      class="input"
      type="text"
      placeholder="e.g. John 3:1-21 or Rom 8"
      autocomplete="off"
      spellcheck="false"
      bind:value
      bind:this={input}
      {oninput}
      aria-describedby="{id}-hint"
      aria-invalid={showError ? 'true' : undefined}
    />
    <Button type="submit" variant="secondary" icon={ArrowRight} iconOnly label="Open passage" />
  </div>
  <p id="{id}-hint" class="hint" class:error={showError} aria-live="polite">{preview}</p>
</form>

<style>
  .box {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 240px;
    max-width: 360px;
    flex: 1;
  }
  .label {
    font-size: var(--text-12);
    color: var(--text-secondary);
    font-weight: var(--weight-medium);
  }
  .row {
    display: flex;
    gap: var(--space-2);
  }
  .input {
    flex: 1;
    min-width: 0;
    height: 32px;
    padding: 0 var(--space-3);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-md);
    background: var(--bg-surface);
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-14);
  }
  .input[aria-invalid='true'] {
    border-color: var(--danger-fg);
  }
  .hint {
    margin: 0;
    min-height: 1.3em;
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .hint.error {
    color: var(--danger-fg);
  }
</style>
