<!--
  What Claude did to answer: one line per tool call in plain words
  ("Searched “lament” · 38 sermons", "Reading The God Who Weeps · 2019").
  Open while it works; once the answer has arrived, folded into one line
  that opens again on a click.
-->
<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import Disclosure from '../components/Disclosure.svelte';
  import Spinner from '../components/Spinner.svelte';
  import { activityLine } from '../chat';
  import { plural } from '../format';
  import type { ChatActivity } from '../types';

  let { activity, running = false }: { activity: ChatActivity[]; running?: boolean } = $props();

  let open = $state(false);
  // Open while it works, folded when the answer arrives
  $effect(() => {
    open = running;
  });

  const lines = $derived(activity.map((a) => ({ a, line: activityLine(a) })));
  const label = $derived(running ? 'Working' : `Looked at the library ${plural(activity.length, 'time')}`);
</script>

{#if activity.length}
  <div class="activity">
    <Disclosure {label} bind:open level={3}>
      <ol class="lines" aria-live={running ? 'polite' : undefined}>
        {#each lines as { a, line } (a.id)}
          <li class:failed={line.failed}>
            <span class="mark">
              {#if !a.done}<Spinner size={12} label="Working" />{:else if line.failed}<CircleAlert size={12} aria-hidden="true" />{:else}<Check size={12} aria-hidden="true" />{/if}
            </span>
            <span class="text">
              {line.text}{#if line.title}{' '}<cite>{line.title}</cite>{/if}{#if line.result}<span class="result"> · {line.result}</span>{/if}
            </span>
          </li>
        {/each}
      </ol>
    </Disclosure>
  </div>
{/if}

<style>
  .activity {
    font-size: var(--text-12);
    color: var(--text-secondary);
  }
  .lines {
    list-style: none;
    margin: var(--space-1) 0 0;
    padding: 0 0 0 var(--space-4);
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  li {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
  }
  .mark {
    display: inline-flex;
    flex: none;
    align-self: center;
    color: var(--text-tertiary);
  }
  .failed .mark {
    color: var(--danger-fg);
  }
  cite {
    font-style: italic;
    color: var(--text-primary);
  }
  .result {
    color: var(--text-tertiary);
  }
</style>
