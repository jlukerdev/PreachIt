'use strict';

/**
 * Topics (schema v6; the model is described in the indexer's topics.py):
 * the vocabulary with counts, the Topics view's combined selection, the
 * review queue, and a preview of a consolidation proposal.
 */

const {
  FILTER_SQL, filterParams, sortOption, fetchSermonRows, rowComparator, asciiLower, intOption,
  EFFECTIVE_KIND, MAX_NAME_LENGTH,
} = require('./common');
const { textSearch, facetsFor } = require('./search');

/** @typedef {import('./types').Filters} Filters */

const MAX_RELATED = 8;

const APPLIED_SQL = "SELECT value FROM index_metadata WHERE key = 'topics_applied'";
const GROUPS_SQL = 'SELECT id, name, slug, description, position FROM topic_groups ORDER BY position, name COLLATE NOCASE, id';
const TOPICS_SQL = `
SELECT t.id, t.name, t.slug, t.description, t.parent_id,
       (SELECT json_group_array(a.alias ORDER BY a.alias COLLATE NOCASE)
        FROM topic_aliases a WHERE a.topic_id = t.id) AS aliases
FROM topics t
ORDER BY t.name COLLATE NOCASE, t.id
`;
// Sermons under the filters, one row per (sermon, topic)
const TAGGED_SQL = `
SELECT st.sermon_id, st.topic_id
FROM sermon_topics st
JOIN v_sermons s ON s.id = st.sermon_id
WHERE ${FILTER_SQL}
`;
const IDS_SQL = `SELECT s.id FROM v_sermons s WHERE ${FILTER_SQL}`;

/** The applied consolidation (index_metadata 'topics_applied'), or null while the vocabulary is raw. */
function appliedInfo(svc) {
  const row = svc.statement(APPLIED_SQL).get();
  if (!row) return null;
  try {
    const value = JSON.parse(row.value);
    return { appliedAt: value.appliedAt ?? null, model: value.model ?? null };
  } catch {
    return { appliedAt: null, model: null };
  }
}

/** Filters without any topic selection (the base set the Topics view narrows). */
function withoutTopics(filters) {
  const { topic, topicMatch, ...rest } = filters ?? {};
  return rest;
}

/** sermon id -> Set of topic ids, for sermons under the filters. */
function tagsBySermon(svc, params) {
  const map = new Map();
  for (const row of svc.statement(TAGGED_SQL).all(params)) {
    if (!map.has(row.sermon_id)) map.set(row.sermon_id, new Set());
    map.get(row.sermon_id).add(row.topic_id);
  }
  return map;
}

/**
 * The vocabulary, grouped, with counts under the filters (topics:list).
 * @param {*} svc DatabaseService
 * @param {{filters?: Filters}} [options]
 * @returns {import('./types').TopicVocabulary}
 */
function listTopics(svc, { filters } = {}) {
  const params = filterParams(withoutTopics(filters));
  const tags = tagsBySermon(svc, params);
  const perTopic = new Map();
  for (const [sermonId, ids] of tags) {
    for (const id of ids) {
      if (!perTopic.has(id)) perTopic.set(id, new Set());
      perTopic.get(id).add(sermonId);
    }
  }
  const groups = svc.statement(GROUPS_SQL).all().map((g) => ({
    id: g.id, name: g.name, slug: g.slug, description: g.description ?? null, count: 0, topics: [],
  }));
  const byId = new Map(groups.map((g) => [g.id, g]));
  const ungrouped = [];
  let topicCount = 0;
  for (const t of svc.statement(TOPICS_SQL).all()) {
    topicCount++;
    const group = t.parent_id === null ? null : byId.get(t.parent_id) ?? null;
    const topic = {
      id: t.id,
      name: t.name,
      slug: t.slug,
      description: t.description ?? null,
      groupId: group ? group.id : null,
      groupName: group ? group.name : null,
      count: perTopic.get(t.id)?.size ?? 0,
      aliases: t.aliases ? JSON.parse(t.aliases) : [],
    };
    (group ? group.topics : ungrouped).push(topic);
  }
  for (const g of groups) {
    const sermons = new Set();
    for (const t of g.topics) for (const id of perTopic.get(t.id) ?? []) sermons.add(id);
    g.count = sermons.size;
  }
  const applied = appliedInfo(svc);
  return {
    curated: applied !== null,
    appliedAt: applied?.appliedAt ?? null,
    topicCount,
    groups,
    ungrouped,
    pendingSuggestions: svc.statement("SELECT COUNT(DISTINCT name) AS n FROM topic_suggestions").get().n,
  };
}

const TOPIC_BY_NAME_SQL = `
SELECT t.id, t.name, t.parent_id, g.name AS group_name
FROM topics t LEFT JOIN topic_groups g ON g.id = t.parent_id
WHERE t.name = :name
`;

/**
 * The Topics view (topics:browse): sermons having the selected topics (all
 * of them, or any with match 'any'), optionally narrowed by text and the
 * usual filters; per-topic counts for the list; related topics; facets.
 * @param {*} svc DatabaseService
 * @param {import('./types').TopicBrowseParams} [params]
 * @returns {import('./types').TopicBrowseResult}
 */
function browseTopics(svc, params = {}) {
  const match = params.match === 'any' ? 'any' : 'all';
  if (params.match !== undefined && params.match !== null && params.match !== 'all' && params.match !== 'any') {
    throw new Error('match must be all or any');
  }
  const names = Array.isArray(params.topics) ? params.topics : params.topics ? [params.topics] : [];
  const selected = [];
  const missing = [];
  for (const raw of names) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const row = svc.statement(TOPIC_BY_NAME_SQL).get({ name: raw.trim() });
    if (!row) missing.push(raw);
    else if (!selected.some((s) => s.id === row.id)) {
      selected.push({ id: row.id, name: row.name, groupId: row.parent_id ?? null, groupName: row.group_name ?? null });
    }
  }
  const q = typeof params.q === 'string' ? params.q.trim().slice(0, 500) : '';
  const sort = sortOption(params.sort, ['relevance', 'newest', 'oldest', 'title'], q ? 'relevance' : 'newest');
  const limit = intOption(params.limit, 1, 500, 500);
  const base = withoutTopics(params.filters);
  const baseParams = filterParams(base);
  const narrowed = selected.length
    ? { ...base, topic: selected.map((s) => s.name), topicMatch: match }
    : base;
  const narrowedParams = filterParams(narrowed);

  const tags = tagsBySermon(svc, baseParams);
  const selectedIds = selected.map((s) => s.id);
  const inResult = (topicIds) => !selectedIds.length
    || (match === 'all' ? selectedIds.every((id) => topicIds.has(id)) : selectedIds.some((id) => topicIds.has(id)));
  const keep = (id) => inResult(tags.get(id) ?? new Set());

  // Base set B (filters + text, no topics) and the result R (B with the
  // selection). With text, one search: R is its matches narrowed to the
  // selection, so both use the same all/any word mode.
  let baseIds;
  let resultIds;
  let hits;
  let total;
  let textMode = null;
  if (q) {
    const found = textSearch(svc, q, {
      params: baseParams, sort: sort === 'title' ? 'relevance' : sort, limit, offset: 0, keep,
    });
    baseIds = found.matchedIds;
    resultIds = found.ids;
    hits = found.hits;
    total = found.total;
    textMode = found.mode;
  } else {
    baseIds = svc.statement(IDS_SQL).all(baseParams).map((r) => r.id);
    resultIds = baseIds.filter(keep);
    const rows = fetchSermonRows(svc, { params: narrowedParams });
    rows.sort(rowComparator(sort === 'relevance' ? 'newest' : sort));
    total = rows.length;
    hits = rows.slice(0, limit);
  }
  const baseSet = new Set(baseIds);
  const resultSet = new Set(resultIds);

  // counts[t] = the total once t is chosen too (what clicking it gives):
  // nothing chosen, or a chosen topic: its sermons in B; 'all': its sermons
  // in R; 'any': R plus its sermons outside R. Groups: their sermons in B
  // (in R with 'all').
  const counts = {};
  const groupSermons = new Map();
  const within = selectedIds.length && match === 'all' ? resultSet : baseSet;
  const anyMode = selectedIds.length > 0 && match === 'any';
  const topicGroup = new Map(svc.statement('SELECT id, parent_id FROM topics').all().map((t) => [t.id, t.parent_id]));
  for (const [sermonId, topicIds] of tags) {
    if (!baseSet.has(sermonId)) continue;
    for (const id of topicIds) {
      if (anyMode && !selectedIds.includes(id)) {
        if (!resultSet.has(sermonId)) counts[id] = (counts[id] ?? resultIds.length) + 1;
      } else if (within.has(sermonId)) {
        counts[id] = (counts[id] ?? 0) + 1;
      }
      const group = topicGroup.get(id);
      if (within.has(sermonId) && group !== null && group !== undefined) {
        if (!groupSermons.has(group)) groupSermons.set(group, new Set());
        groupSermons.get(group).add(sermonId);
      }
    }
  }
  if (anyMode) {
    // a topic all of whose sermons are already in R: choosing it changes nothing
    for (const { id } of svc.statement('SELECT id FROM topics').all()) {
      if (!selectedIds.includes(id) && counts[id] === undefined) counts[id] = resultIds.length;
    }
  }
  const groupCounts = {};
  for (const [group, sermons] of groupSermons) groupCounts[group] = sermons.size;

  // Related ('all' only): topics most often found with the selection, in the
  // result; each count is the result once it is added
  const related = [];
  if (selectedIds.length && match === 'all') {
    const together = new Map();
    for (const id of resultIds) {
      for (const t of tags.get(id) ?? []) {
        if (!selectedIds.includes(t)) together.set(t, (together.get(t) ?? 0) + 1);
      }
    }
    const names = new Map(svc.statement('SELECT id, name FROM topics').all().map((t) => [t.id, t.name]));
    for (const [id, count] of together) related.push({ id, name: names.get(id), count });
    related.sort((a, b) => b.count - a.count || asciiLower(a.name).localeCompare(asciiLower(b.name)));
    related.splice(MAX_RELATED);
  }

  return {
    selected,
    missing,
    match,
    q,
    total,
    hits,
    textMode,
    counts,
    groupCounts,
    related,
    facets: facetsFor(svc, 'topics', resultIds),
  };
}

// ----- review queue

const SUGGESTIONS_SQL = `
SELECT g.name, g.origin, g.created_at, g.sermon_id, s.title, s.filename
FROM topic_suggestions g JOIN v_sermons s ON s.id = g.sermon_id
ORDER BY g.name COLLATE NOCASE, g.created_at, g.sermon_id
`;

/**
 * Names waiting for review, grouped by name (topics:suggestions), and the
 * names rejected so far.
 * @returns {{pending: import('./types').TopicSuggestion[], rejected: string[]}}
 */
function listSuggestions(svc) {
  const pending = new Map();
  for (const row of svc.statement(SUGGESTIONS_SQL).all()) {
    const key = asciiLower(row.name);
    if (!pending.has(key)) {
      pending.set(key, { name: row.name, origins: [], firstSeen: row.created_at, sermons: [] });
    }
    const entry = pending.get(key);
    if (!entry.origins.includes(row.origin)) entry.origins.push(row.origin);
    if (row.created_at < entry.firstSeen) entry.firstSeen = row.created_at;
    entry.sermons.push({ id: row.sermon_id, title: row.title || row.filename });
  }
  const rejected = svc.statement('SELECT name FROM topic_rejections ORDER BY name COLLATE NOCASE').all().map((r) => r.name);
  return {
    pending: [...pending.values()].sort((a, b) => b.sermons.length - a.sermons.length
      || asciiLower(a.name).localeCompare(asciiLower(b.name))),
    rejected,
  };
}

// ----- consolidation proposal (the file is read by main.js)

// The terms that count, as topics.EFFECTIVE_KIND has it (suggestions tag a
// sermon when they name a topic, but aren't terms to map)
const RAW_TERMS_SQL = `
SELECT r.raw, r.sermon_id, r.kind = 'suggestion' AS suggestion, IFNULL(s.archived, 0) AS archived
FROM sermon_raw_themes r JOIN sermons s ON s.id = r.sermon_id
WHERE ${EFFECTIVE_KIND}
`;

// Aliases made since the last apply, which applying carries over (topics.apply_proposal)
const CURRENT_ALIASES_SQL = `
SELECT a.alias, t.name FROM topic_aliases a JOIN topics t ON t.id = a.topic_id
`;

/** As topics.clean_name: whitespace collapsed, '|' -> '/', at most 60 characters. */
const clean = (value) => (typeof value === 'string'
  ? value.replace(/\s+/g, ' ').trim().replaceAll('|', '/').slice(0, MAX_NAME_LENGTH).trim()
  : '');

/**
 * What applying a proposal would give (topics:proposal): its groups and
 * topics with the sermons each would have (non-archived, from the raw
 * themes through the mapping), the terms mapped to each, unmapped terms,
 * and problems. Read-only; the indexer's topics.py applies it (and is the
 * final word on validity).
 * @param {*} svc DatabaseService
 * @param {*} proposal parsed JSON
 * @returns {import('./types').ProposalPreview}
 */
function proposalPreview(svc, proposal) {
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
    throw new Error('The proposal must be a JSON object');
  }
  for (const key of ['groups', 'topics']) {
    if (proposal[key] != null && !Array.isArray(proposal[key])) throw new Error(`The proposal’s ${key} must be a list`);
  }
  const warnings = [];
  const groupNames = new Map();
  for (const g of Array.isArray(proposal.groups) ? proposal.groups : []) {
    const name = clean(g && typeof g === 'object' ? g.name : g);
    if (name && !groupNames.has(asciiLower(name))) {
      groupNames.set(asciiLower(name), { name, description: clean(g?.description) || null });
    }
  }
  const topics = new Map();
  for (const t of Array.isArray(proposal.topics) ? proposal.topics : []) {
    const name = clean(t?.name);
    if (!name) continue;
    if (topics.has(asciiLower(name))) {
      warnings.push(`Topic “${name}” is listed twice`);
      continue;
    }
    let group = clean(t.group) || null;
    if (group && !groupNames.has(asciiLower(group))) {
      warnings.push(`Topic “${name}” names an unknown group “${group}” (it would be ungrouped)`);
      group = null;
    }
    topics.set(asciiLower(name), {
      name,
      group: group ? groupNames.get(asciiLower(group)).name : null,
      description: clean(t.description) || null,
      sermons: new Set(),
      terms: [],
    });
  }
  if (!topics.size) throw new Error('The proposal has no topics');

  const mapping = new Map();
  const rawMapping = proposal.mapping;
  const pairs = Array.isArray(rawMapping)
    ? rawMapping.map((m) => [m?.term, m?.topics])
    : rawMapping && typeof rawMapping === 'object' ? Object.entries(rawMapping) : [];
  for (const [term, targets] of pairs) {
    const name = clean(term);
    if (!name) continue;
    const list = [];
    for (const target of Array.isArray(targets) ? targets : [targets]) {
      const t = clean(target);
      if (!t) continue;
      if (!topics.has(asciiLower(t))) {
        warnings.push(`“${name}” maps to “${t}”, which is not a topic`);
        continue;
      }
      if (!list.includes(asciiLower(t))) list.push(asciiLower(t));
    }
    const known = mapping.get(asciiLower(name));
    if (known) known.targets.push(...list.filter((t) => !known.targets.includes(t)));
    else mapping.set(asciiLower(name), { term: name, targets: list });
  }
  for (const { alias, name } of svc.statement(CURRENT_ALIASES_SQL).all()) {
    const key = asciiLower(alias);
    if (mapping.has(key) || topics.has(key) || !topics.has(asciiLower(name))) continue;
    mapping.set(key, { term: alias, targets: [asciiLower(name)], carried: true });
  }

  // Terms in the library with their sermons
  const terms = new Map();
  for (const row of svc.statement(RAW_TERMS_SQL).all()) {
    const key = asciiLower(row.raw);
    if (!terms.has(key)) terms.set(key, { term: row.raw, sermons: new Set(), live: new Set(), isTerm: false });
    const entry = terms.get(key);
    if (!row.suggestion) {
      if (!entry.isTerm) entry.term = row.raw;
      entry.isTerm = true;
    }
    entry.sermons.add(row.sermon_id);
    if (!row.archived) entry.live.add(row.sermon_id);
  }
  const unmapped = [];
  const untagged = new Set();
  const tagged = new Set();
  let termCount = 0;
  for (const [key, entry] of terms) {
    if (entry.isTerm) termCount += 1;
    const targets = topics.has(key) ? [key] : mapping.get(key)?.targets ?? [];
    if (!targets.length) {
      if (!entry.isTerm) continue;
      unmapped.push({ term: entry.term, sermons: entry.live.size });
      for (const id of entry.live) untagged.add(id);
      continue;
    }
    for (const target of targets) {
      const topic = topics.get(target);
      if (entry.isTerm) topic.terms.push({ term: entry.term, sermons: entry.live.size });
      for (const id of entry.live) {
        topic.sermons.add(id);
        tagged.add(id);
      }
    }
  }
  for (const id of tagged) untagged.delete(id);

  const toTopic = (t) => ({
    name: t.name,
    description: t.description,
    count: t.sermons.size,
    terms: t.terms.sort((a, b) => b.sermons - a.sermons || a.term.localeCompare(b.term)),
  });
  const groups = [...groupNames.values()].map((g) => ({
    name: g.name,
    description: g.description,
    topics: [...topics.values()].filter((t) => t.group === g.name).map(toTopic)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  }));
  const ungrouped = [...topics.values()].filter((t) => !t.group).map(toTopic);
  const all = [...topics.values()];
  return {
    createdAt: typeof proposal.createdAt === 'string' ? proposal.createdAt : null,
    model: typeof proposal.model === 'string' ? proposal.model : null,
    groups,
    ungrouped,
    stats: {
      groups: groupNames.size,
      topics: topics.size,
      terms: termCount,
      termsMapped: termCount - unmapped.length,
      sermonsTagged: tagged.size,
      sermonsUntagged: untagged.size,
      singleUse: all.filter((t) => t.sermons.size === 1).map((t) => t.name).sort(),
      unused: all.filter((t) => t.sermons.size === 0).map((t) => t.name).sort(),
    },
    unmapped: unmapped.sort((a, b) => b.sermons - a.sermons || a.term.localeCompare(b.term)),
    warnings,
  };
}

module.exports = { listTopics, browseTopics, listSuggestions, proposalPreview, appliedInfo };
