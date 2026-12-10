<!--
  A sermon the chat cites ([[sermon:123]]): a link to it in Sermons, showing
  its title (and year), looked up once per sermon while the library data is
  unchanged. A sermon that isn't in the library shows as "Unknown sermon"; one
  whose lookup failed stays a plain link to it.
-->
<script lang="ts" module>
  import { db } from '../api';

  export interface SermonLabel {
    title: string;
    year: number | null;
    archived: boolean;
  }

  const cache = new Map<number, Promise<SermonLabel | null>>();
  let cacheVersion = -1;

  /** The label for a sermon (null: not in the library; rejects when the lookup fails) */
  export function sermonLabel(id: number, version: number): Promise<SermonLabel | null> {
    if (version !== cacheVersion) {
      cache.clear();
      cacheVersion = version;
    }
    let pending = cache.get(id);
    if (!pending) {
      // (through then: a bridge that isn't there rejects instead of throwing here)
      pending = Promise.resolve()
        .then(() => db.sermonDetail(id))
        .then((d) => (d ? { title: d.title || d.filename, year: d.year ?? null, archived: !!d.archived } : null))
        .catch((e: unknown) => {
          // Not cached, so the next look tries again
          cache.delete(id);
          throw e;
        });
      cache.set(id, pending);
    }
    return pending;
  }
</script>

<script lang="ts">
  import { href } from '../router.svelte';
  import { app } from '../stores/app.svelte';

  let { id }: { id: number } = $props();

  let label = $state<SermonLabel | null>(null);
  let loaded = $state(false);

  $effect(() => {
    const version = app.dataVersion;
    let current = true;
    loaded = false;
    sermonLabel(id, version).then(
      (value) => {
        if (!current) return;
        label = value;
        loaded = true;
      },
      () => {
        // A failed lookup isn't "unknown": the link to it stays
        if (current) label = null;
      },
    );
    return () => {
      current = false;
    };
  });
</script>

{#if loaded && !label}
  <span class="unknown" title={`Sermon ${id} isn’t in the library`}>Unknown sermon</span>
{:else}
  <a class="sermon" href={href('/sermons', { id })}>
    {#if label}<cite>{label.title}</cite>{#if label.year}<span class="year"> ({label.year})</span>{/if}{#if label.archived}<span class="year"> · archived</span>{/if}{:else}<span class="loading">Sermon {id}</span>{/if}
  </a>
{/if}

<style>
  .sermon {
    color: var(--accent-fg);
    text-decoration: underline;
    text-decoration-color: color-mix(in srgb, var(--accent-fg) 45%, transparent);
    text-underline-offset: 2px;
  }
  .sermon:hover {
    text-decoration-color: currentColor;
  }
  cite {
    font-style: italic;
  }
  .year,
  .loading {
    color: var(--text-secondary);
  }
  .unknown {
    color: var(--text-secondary);
    font-style: italic;
  }
</style>
