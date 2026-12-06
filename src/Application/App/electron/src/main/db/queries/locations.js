'use strict';

/**
 * Locations admin (Settings › Locations): every place sermons were preached,
 * merged as the user chose (locations + location_aliases, applied by
 * v_sermons), how each is written in the documents, and suggested merges.
 */

const { asciiLower } = require('./common');

const DISMISSED_KEY = 'location_merges_dismissed';

const USES_SQL = `
SELECT s.preached_location AS name, s.preached_location_written AS written,
       IFNULL(s.archived, 0) != 0 AS archived
FROM v_sermons s
WHERE trim(IFNULL(s.preached_location, '')) != ''
`;
const ALIASES_SQL = `
SELECT l.id, l.name, a.alias
FROM locations l LEFT JOIN location_aliases a ON a.location_id = l.id
ORDER BY l.id, a.alias COLLATE NOCASE
`;

// ----- suggested merges

const SMALL_WORDS = new Set(['of', 'the', 'and', 'at', 'in', 'on', 'for']);

/** Lowercased, without a parenthetical or what follows a comma or " - ". */
function baseOf(name) {
  return asciiLower(name)
    .replace(/\([^)]*\)/g, ' ')
    .split(/,| - /)[0]
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '');
}

/** "Rising Star Baptist Church" → "rising star bc" (how footers abbreviate). */
const contracted = (base) => base.replace(/\bbaptist church\b/g, 'bc').replace(/\bfirst bc\b/g, 'fbc');

/** "Oak Grove Baptist Church" → "ogbc"; null for a single word. */
function acronymOf(base) {
  const words = base.split(' ').filter((w) => w && !SMALL_WORDS.has(w));
  return words.length >= 2 ? words.map((w) => w[0]).join('') : null;
}

/**
 * Groups of names that look like one place: same name once a parenthetical,
 * a comma part and "Baptist Church"/"BC" are set aside, or one is the other's
 * initials ("OGBC" / "Oak Grove Baptist Church"). Each group merges into its
 * most used name. Groups the user dismissed (same names) are left out.
 * @param {Array<{name: string, total: number, merged?: boolean}>} names
 * @param {string[]} [dismissed] signatures (suggestionKey) to leave out
 * @returns {Array<{into: string, names: string[], key: string}>}
 */
function suggestMerges(names, dismissed = []) {
  const parent = names.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a, b) => { parent[find(a)] = find(b); };
  const byKey = new Map();
  const link = (key, i) => {
    if (!key) return;
    if (byKey.has(key)) union(i, byKey.get(key));
    else byKey.set(key, i);
  };
  const info = names.map((n) => {
    const base = baseOf(n.name);
    return { base, short: contracted(base), acronym: acronymOf(base) };
  });
  info.forEach((k, i) => {
    link(`b:${k.base}`, i);
    link(`b:${k.short}`, i);
  });
  // Initials only meet a single-word name ("ogbc"), never other initials
  info.forEach((k, i) => {
    const j = k.acronym ? byKey.get(`b:${k.acronym}`) : undefined;
    if (j !== undefined && !info[j].base.includes(' ')) union(i, j);
  });

  const groups = new Map();
  names.forEach((n, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(n);
  });
  const skip = new Set(dismissed);
  const out = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const ordered = [...group].sort((a, b) => b.total - a.total || (b.merged ? 1 : 0) - (a.merged ? 1 : 0)
      || a.name.length - b.name.length || a.name.localeCompare(b.name));
    const key = suggestionKey(group.map((g) => g.name));
    if (skip.has(key)) continue;
    out.push({ into: ordered[0].name, names: ordered.slice(1).map((g) => g.name), key });
  }
  return out.sort((a, b) => a.into.localeCompare(b.into));
}

/** One signature per set of names, whatever the order or case. */
function suggestionKey(names) {
  return [...new Set(names.map((n) => asciiLower(n.trim())))].sort().join('|');
}

function dismissedKeys(svc) {
  const row = svc.queryOne('SELECT value FROM index_metadata WHERE key = ?', [DISMISSED_KEY]);
  if (!row) return [];
  try {
    const list = JSON.parse(row.value);
    return Array.isArray(list) ? list.filter((k) => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

// ----- the admin list

/**
 * Every location in use (archived sermons included), merged, most used first,
 * then merged locations no sermon uses any more.
 * `count` leaves archived sermons out (= the Sermons list filtered by it);
 * `variants` are the other ways it is written, with how many sermons
 * (archived included) write it so; `aliases` every name merged into it, used
 * or not.
 * @param {*} svc DatabaseService
 * @returns {import('./types').LocationVocabulary}
 */
function listLocationVocabulary(svc) {
  const byName = new Map();
  for (const use of svc.statement(USES_SQL).all()) {
    let entry = byName.get(use.name);
    if (!entry) {
      entry = { id: null, name: use.name, count: 0, archivedCount: 0, written: new Map(), aliases: [] };
      byName.set(use.name, entry);
    }
    if (use.archived) entry.archivedCount += 1;
    else entry.count += 1;
    const written = String(use.written ?? '').trim();
    if (written && written !== use.name) entry.written.set(written, (entry.written.get(written) || 0) + 1);
  }

  const merged = new Map();
  for (const row of svc.statement(ALIASES_SQL).all()) {
    if (!merged.has(row.name)) merged.set(row.name, { id: row.id, aliases: [] });
    if (row.alias) merged.get(row.name).aliases.push(row.alias);
  }
  for (const [name, { id, aliases }] of merged) {
    const entry = byName.get(name);
    if (entry) {
      entry.id = id;
      entry.aliases = aliases;
    } else if (aliases.length) {
      // Merged names no sermon writes any more (documents changed): listed,
      // with no sermons, so they can still be separated
      byName.set(name, { id, name, count: 0, archivedCount: 0, written: new Map(), aliases });
    }
  }

  const locations = [...byName.values()]
    .map((e) => ({
      id: e.id,
      name: e.name,
      count: e.count,
      archivedCount: e.archivedCount,
      variants: [...e.written].map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      aliases: e.aliases,
    }))
    .sort((a, b) => b.count + b.archivedCount - (a.count + a.archivedCount) || a.name.localeCompare(b.name));

  const suggestions = suggestMerges(
    locations.filter((l) => l.count + l.archivedCount > 0)
      .map((l) => ({ name: l.name, total: l.count + l.archivedCount, merged: l.id !== null })),
    dismissedKeys(svc),
  );
  return { locations, suggestions };
}

module.exports = {
  DISMISSED_KEY,
  listLocationVocabulary,
  suggestMerges,
  suggestionKey,
  dismissedKeys,
  baseOf,
};
