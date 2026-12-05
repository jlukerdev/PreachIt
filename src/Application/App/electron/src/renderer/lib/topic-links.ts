// Links into the Topics view. A selection of several topics travels in one
// query parameter, `t`, joined with '|' (topic names never contain one: the
// indexer and the topic admin replace it with '/').

import { href } from './router.svelte';

export const TOPIC_SEPARATOR = '|';

/** #/topics?t=Hope|Grief (plus any other parameters: match, q, sermon) */
export function topicsHref(names: string[], extra: Record<string, string | number | null | undefined> = {}): string {
  return href('/topics', { t: names.join(TOPIC_SEPARATOR), ...extra });
}

/** The `t` parameter → the selected names (trimmed, no empties, no case-insensitive repeats) */
export function parseTopicParam(value: string | undefined | null): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of (value ?? '').split(TOPIC_SEPARATOR)) {
    const name = raw.trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}
