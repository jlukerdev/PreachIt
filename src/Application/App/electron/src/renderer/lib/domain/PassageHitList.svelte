<!--
  Sermons citing a passage (PassageHit[]): role badge, the matching
  references with their context sentences, and the sermon's other main
  texts. `grouped` splits them into "Preached from" (main text or reading)
  and "Also cited in"; `limit` shows the first few with a "Show all" button.
-->
<script lang="ts">
  import { tick } from 'svelte';
  import SermonHit from './SermonHit.svelte';
  import ScriptureRef from './ScriptureRef.svelte';
  import Badge from '../components/Badge.svelte';
  import Button from '../components/Button.svelte';
  import { ROLE_LABELS, plural } from '../format';
  import type { PassageHit, Role } from '../types';

  interface Props {
    hits: PassageHit[];
    selectedId?: number | null;
    onselect: (id: number) => void;
    grouped?: boolean;
    /** a heading for the list, when it isn't grouped */
    heading?: string;
    /** what the passage is called in group headings ("this passage", "Romans 8") */
    subject?: string;
    /** show this many per list until "Show all" (0: all) */
    limit?: number;
  }

  let { hits, selectedId = null, onselect, grouped = false, heading = '', subject = 'this passage', limit = 0 }: Props = $props();

  const preached = (role: Role) => role === 'main' || role === 'reading';
  const groups = $derived(
    grouped
      ? [
          { key: 'preached', title: `Preached from ${subject}`, hits: hits.filter((h) => preached(h.role)),
            empty: `No sermon has ${subject} as its main text or reading.` },
          { key: 'cited', title: 'Also cited in', hits: hits.filter((h) => !preached(h.role)), empty: '' },
        ]
      : [{ key: 'all', title: heading, hits, empty: '' }],
  );
  let expanded = $state<Record<string, boolean>>({});
  // A new set of hits (another query) starts collapsed again
  $effect(() => {
    void hits;
    expanded = {};
  });

  /** Show the rest, and move focus to the first sermon that appeared (the button goes away) */
  async function showAll(key: string, event: MouseEvent) {
    const section = (event.currentTarget as HTMLElement).closest('section');
    expanded[key] = true;
    await tick();
    section?.querySelectorAll<HTMLElement>('[data-hit]')[limit]?.focus();
  }
  const badgeKind = (role: Role) => (role === 'main' ? 'accent' : role === 'reading' ? 'info' : 'neutral');

  /** Main texts other than the ones that matched */
  function otherMainTexts(hit: PassageHit): string[] {
    const matched = new Set(hit.matches.map((m) => m.ref));
    return hit.mainTexts.filter((text) => !text.split('; ').some((part) => matched.has(part)));
  }
</script>

{#each groups as group (group.key)}
  {#if group.hits.length || group.empty}
    <section class="group" aria-label={group.title || undefined}>
      {#if group.title}
        <h2>{group.title} <span class="count tabular">{group.hits.length}</span></h2>
      {/if}
      {#if group.hits.length === 0}
        <p class="empty">{group.empty}</p>
      {:else}
        {@const shown = limit && !expanded[group.key] ? group.hits.slice(0, limit) : group.hits}
        <ul class="list">
          {#each shown as hit (hit.id)}
            <SermonHit sermon={hit} selected={hit.id === selectedId} {onselect}>
              {#snippet leading()}<Badge kind={badgeKind(hit.role)}>{ROLE_LABELS[hit.role]}</Badge>{/snippet}
              <ul class="matches">
                {#each hit.matches as match (match.ordinal + match.ref)}
                  <li>
                    <ScriptureRef reference={match.ref} />
                    {#if match.role !== hit.role}<span class="role">{ROLE_LABELS[match.role]}</span>{/if}
                    {#if match.context}<span class="context">{match.context}</span>{/if}
                  </li>
                {/each}
              </ul>
              {@const others = otherMainTexts(hit)}
              {#if others.length}
                <p class="others">
                  Main text{others.length > 1 ? 's' : ''}:
                  {#each others as text, i (i)}{#if i > 0}{'; '}{/if}<ScriptureRef reference={text} />{/each}
                </p>
              {/if}
            </SermonHit>
          {/each}
        </ul>
        {#if shown.length < group.hits.length}
          <div class="more">
            <Button variant="ghost" size="sm" onclick={(event: MouseEvent) => showAll(group.key, event)}>
              Show all {plural(group.hits.length, 'sermon')}
            </Button>
          </div>
        {/if}
      {/if}
    </section>
  {/if}
{/each}

<style>
  .group + .group {
    margin-top: var(--space-4);
  }
  h2 {
    font-size: var(--text-13);
    font-weight: var(--weight-semibold);
    color: var(--text-secondary);
    margin: 0 0 var(--space-2) var(--space-3);
  }
  .count {
    color: var(--text-tertiary);
    font-weight: var(--weight-regular);
    margin-left: var(--space-1);
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
  }
  .matches {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .role {
    margin-left: var(--space-1);
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .context::before {
    content: ' — ';
    color: var(--text-tertiary);
  }
  .others {
    margin: var(--space-1) 0 0;
    font-size: var(--text-12);
    color: var(--text-tertiary);
  }
  .empty {
    margin: 0 var(--space-3);
    font-size: var(--text-13);
    color: var(--text-tertiary);
  }
  .more {
    padding: var(--space-1) var(--space-1) 0;
  }
</style>
