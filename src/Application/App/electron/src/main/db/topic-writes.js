'use strict';

/**
 * Topic writes from the new UI: a sermon's own topics, the vocabulary admin
 * (topics, groups, aliases) and the review queue. The model and its rules
 * are the indexer's (src/Application/Indexer/topics.py); DERIVE_SQL here is
 * the same statement, so the app and the indexer tag a sermon identically
 * (tests/js/topics.test.js checks them against each other).
 *
 * Every function runs in one write transaction. A change to one sermon
 * takes its full-text entry out and puts it back; a change to the
 * vocabulary (names, aliases, merges) rebuilds the index, which reads every
 * sermon's topic names (milliseconds at this library's size).
 */

const { forgetVocabulary } = require('./queries/suggest');
const { EFFECTIVE_KIND, MAX_NAME_LENGTH, asciiLower } = require('./queries/common');

const KIND_POSITION = "(CASE r.kind WHEN 'topic' THEN 0 WHEN 'theme' THEN 1 WHEN 'category' THEN 2 ELSE 3 END) * 1000 + r.ordinal";


// Keep in step with topics.DERIVE_SQL
const DERIVE_SQL = `
INSERT INTO sermon_topics (sermon_id, topic_id, rank, source)
SELECT :id, topic_id, ROW_NUMBER() OVER (ORDER BY first, topic_id) - 1, 'ai'
FROM (
    SELECT topic_id, MIN(pos) AS first FROM (
        SELECT t.id AS topic_id, ${KIND_POSITION} AS pos
        FROM sermon_raw_themes r JOIN topics t ON t.name = r.raw
        WHERE r.sermon_id = :id AND ${EFFECTIVE_KIND}
        UNION ALL
        SELECT a.topic_id, ${KIND_POSITION}
        FROM sermon_raw_themes r JOIN topic_aliases a ON a.alias = r.raw
        WHERE r.sermon_id = :id AND ${EFFECTIVE_KIND} AND NOT EXISTS (SELECT 1 FROM topics t WHERE t.name = r.raw)
    )
    GROUP BY topic_id
)
`;
const UNMAPPED_SQL = `
SELECT r.raw FROM sermon_raw_themes r
WHERE r.sermon_id = :id AND r.kind != 'suggestion' AND ${EFFECTIVE_KIND}
  AND NOT EXISTS (SELECT 1 FROM topics t WHERE t.name = r.raw)
  AND NOT EXISTS (SELECT 1 FROM topic_aliases a WHERE a.alias = r.raw)
ORDER BY CASE r.kind WHEN 'topic' THEN 0 WHEN 'theme' THEN 1 ELSE 2 END, r.ordinal
`;

/** A topic or group name: trimmed, spaces collapsed, no '|' (topic links use it as a separator). */
function cleanName(value, what = 'Name') {
  if (typeof value !== 'string') throw new Error(`${what} is required`);
  const name = value.replace(/\s+/g, ' ').trim();
  if (!name) throw new Error(`${what} is required`);
  if (name.includes('|')) throw new Error(`${what} can’t contain “|”`);
  if (name.length > MAX_NAME_LENGTH) throw new Error(`${what} is too long (at most ${MAX_NAME_LENGTH} characters)`);
  return name;
}

function cleanDescription(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error('Invalid description');
  return value.trim().slice(0, 500) || null;
}

function slugify(name) {
  const slug = name.toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'topic';
}

function uniqueSlug(svc, name, table, excludeId = null) {
  const base = slugify(name);
  let slug = base;
  for (let n = 2; svc.queryOne(`SELECT 1 AS taken FROM ${table} WHERE slug = ? AND id IS NOT ?`, [slug, excludeId]); n += 1) {
    slug = `${base}-${n}`;
  }
  return slug;
}

const positiveId = (value, what) => {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`Invalid ${what} id`);
  return value;
};

function requireTopic(svc, id) {
  const topic = svc.queryOne('SELECT id, name, parent_id FROM topics WHERE id = ?', [positiveId(id, 'topic')]);
  if (!topic) throw new Error('Topic not found');
  return topic;
}

function requireGroup(svc, id) {
  const group = svc.queryOne('SELECT id, name FROM topic_groups WHERE id = ?', [positiveId(id, 'group')]);
  if (!group) throw new Error('Group not found');
  return group;
}

function groupOrNull(svc, value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return requireGroup(svc, value).id;
}

function nameTaken(svc, name, excludeId = null) {
  return !!svc.queryOne('SELECT 1 AS taken FROM topics WHERE name = ? AND id IS NOT ?', [name, excludeId]);
}


const isCurated = (svc) => !!svc.queryOne("SELECT 1 AS applied FROM index_metadata WHERE key = 'topics_applied'");
const hasUserTopics = (svc, sermonId) =>
  !!svc.queryOne("SELECT 1 AS edited FROM sermon_topics WHERE sermon_id = ? AND source = 'user' LIMIT 1", [sermonId]);

/** Rebuild the full-text index (topic names changed for many sermons). */
function rebuildSearch(svc) {
  if (svc.hasSearchIndex()) svc.run("INSERT INTO sermons_fts (sermons_fts) VALUES ('rebuild')");
  forgetVocabulary(svc);
}

/**
 * Re-derive a sermon's 'ai' topics from its raw themes, as the indexer does
 * (topics.derive_sermon_topics): nothing for a sermon whose topics the user
 * chose; while the vocabulary is raw (or with createUnknown), unmapped terms
 * become new topics.
 */
function deriveSermon(svc, sermonId, { createUnknown = !isCurated(svc) } = {}) {
  if (hasUserTopics(svc, sermonId)) return false;
  svc.run('DELETE FROM sermon_topics WHERE sermon_id = ?', [sermonId]);
  if (createUnknown) {
    for (const { raw } of svc.statement(UNMAPPED_SQL).all({ id: sermonId })) {
      if (!nameTaken(svc, raw)) {
        svc.run('INSERT INTO topics (name, slug) VALUES (?, ?)', [raw, uniqueSlug(svc, raw, 'topics')]);
      }
    }
  }
  svc.statement(DERIVE_SQL).run({ id: sermonId });
  return true;
}

/**
 * Queue `term` for review on every sermon that uses it and that nothing
 * maps any more (curated vocabulary only; a rejected name stays rejected),
 * as the indexer's topics.queue_unmapped would.
 */
function queueTerm(svc, term) {
  if (!isCurated(svc)) return;
  if (svc.queryOne('SELECT 1 AS rejected FROM topic_rejections WHERE name = ?', [term])) return;
  svc.run(`
    INSERT INTO topic_suggestions (name, sermon_id, origin, created_at)
    SELECT r.raw, r.sermon_id, CASE WHEN MIN(r.kind = 'suggestion') = 1 THEN 'suggested' ELSE 'unknown' END, ?
    FROM sermon_raw_themes r
    WHERE r.raw = ? COLLATE NOCASE AND ${EFFECTIVE_KIND}
      AND NOT EXISTS (SELECT 1 FROM topics t WHERE t.name = r.raw)
      AND NOT EXISTS (SELECT 1 FROM topic_aliases a WHERE a.alias = r.raw)
    GROUP BY r.sermon_id
    ON CONFLICT(name, sermon_id) DO NOTHING
  `, [new Date().toISOString().slice(0, 19), term]);
}

/**
 * Re-derive every sermon one of whose raw terms is `term` (case-insensitive),
 * plus `extraIds`. Never creates topics, even while the vocabulary is raw: a
 * vocabulary change shouldn't bring back a name the user just removed.
 */
function rederiveForTerm(svc, term, extraIds = []) {
  const rows = svc.queryAll('SELECT DISTINCT sermon_id FROM sermon_raw_themes WHERE raw = ? COLLATE NOCASE', [term]);
  for (const id of new Set([...rows.map((r) => r.sermon_id), ...extraIds])) {
    deriveSermon(svc, id, { createUnknown: false });
  }
}

// ------------------------------------------------------------------ one sermon

function requireSermon(svc, id) {
  positiveId(id, 'sermon');
  if (!svc.queryOne('SELECT 1 AS present FROM sermons WHERE id = ?', [id])) throw new Error('Sermon not found');
}

/**
 * Set a sermon's topics (in this order) as the user's choice. Re-indexing
 * keeps them; revertSermonTopics goes back to what indexing found.
 * @param {number[]} topicIds at least one
 */
function setSermonTopics(svc, sermonId, topicIds) {
  if (!Array.isArray(topicIds) || topicIds.length === 0) {
    throw new Error('Choose at least one topic (or revert to the indexed topics)');
  }
  const ids = [...new Set(topicIds.map((id) => requireTopic(svc, id).id))];
  svc.transaction(() => {
    requireSermon(svc, sermonId);
    svc.searchIndexRemove(sermonId);
    svc.run('DELETE FROM sermon_topics WHERE sermon_id = ?', [sermonId]);
    ids.forEach((id, rank) => svc.run(
      "INSERT INTO sermon_topics (sermon_id, topic_id, rank, source) VALUES (?, ?, ?, 'user')", [sermonId, id, rank]));
    svc.searchIndexAdd(sermonId);
  });
}

/** Drop the user's topic choice: the topics come from indexing again. */
function revertSermonTopics(svc, sermonId) {
  svc.transaction(() => {
    requireSermon(svc, sermonId);
    svc.searchIndexRemove(sermonId);
    svc.run("DELETE FROM sermon_topics WHERE sermon_id = ? AND source = 'user'", [sermonId]);
    deriveSermon(svc, sermonId);
    svc.searchIndexAdd(sermonId);
  });
}

// ------------------------------------------------------------------ vocabulary

/** @returns {{id: number}} */
function createTopic(svc, { name, groupId = null, description = null } = {}) {
  const clean = cleanName(name, 'Topic name');
  return svc.transaction(() => {
    if (nameTaken(svc, clean)) throw new Error(`There is already a topic called “${clean}”`);
    const id = Number(svc.run('INSERT INTO topics (name, slug, parent_id, description) VALUES (?, ?, ?, ?)',
      [clean, uniqueSlug(svc, clean, 'topics'), groupOrNull(svc, groupId) ?? null, cleanDescription(description) ?? null])
      .lastInsertRowid);
    // Sermons whose analysis used this name (e.g. queued as unknown) get it now
    svc.run('DELETE FROM topic_aliases WHERE alias = ?', [clean]);
    rederiveForTerm(svc, clean);
    svc.run('DELETE FROM topic_suggestions WHERE name = ?', [clean]);
    rebuildSearch(svc);
    return { id };
  });
}

/**
 * Rename, re-group or describe a topic. A rename keeps the old name as an
 * alias, so the indexer still maps it.
 */
function updateTopic(svc, id, changes = {}) {
  if (!changes || typeof changes !== 'object') throw new Error('Invalid changes');
  svc.transaction(() => {
    const topic = requireTopic(svc, id);
    if (changes.name !== undefined) {
      const name = cleanName(changes.name, 'Topic name');
      if (name !== topic.name) {
        if (nameTaken(svc, name, topic.id)) {
          throw new Error(`There is already a topic called “${name}”: merge into it instead`);
        }
        svc.run('UPDATE topics SET name = ?, slug = ? WHERE id = ?', [name, uniqueSlug(svc, name, 'topics', topic.id), topic.id]);
        if (asciiLower(name) !== asciiLower(topic.name)) {
          svc.run('INSERT OR IGNORE INTO topic_aliases (alias, topic_id) VALUES (?, ?)', [topic.name, topic.id]);
        }
        // The new name is a topic now, not an alias of anything; sermons
        // whose analysis used it get it, and it's no longer waiting for review
        svc.run('DELETE FROM topic_aliases WHERE alias = ?', [name]);
        rederiveForTerm(svc, name);
        svc.run('DELETE FROM topic_suggestions WHERE name = ?', [name]);
        rebuildSearch(svc);
      }
    }
    const groupId = groupOrNull(svc, changes.groupId);
    if (groupId !== undefined) svc.run('UPDATE topics SET parent_id = ? WHERE id = ?', [groupId, topic.id]);
    const description = cleanDescription(changes.description);
    if (description !== undefined) svc.run('UPDATE topics SET description = ? WHERE id = ?', [description, topic.id]);
  });
}

/**
 * Merge one topic into another: its sermons, aliases and name (as an
 * alias) go to the target, and it is deleted.
 */
function mergeTopics(svc, sourceId, targetId) {
  svc.transaction(() => {
    const source = requireTopic(svc, sourceId);
    const target = requireTopic(svc, targetId);
    if (source.id === target.id) throw new Error('A topic can’t be merged into itself');
    // A sermon with both keeps the target, at the better of the two ranks
    svc.run(`
      UPDATE sermon_topics SET rank = MIN(rank, (SELECT s2.rank FROM sermon_topics s2
        WHERE s2.sermon_id = sermon_topics.sermon_id AND s2.topic_id = ?))
      WHERE topic_id = ? AND sermon_id IN (SELECT sermon_id FROM sermon_topics WHERE topic_id = ?)
    `, [source.id, target.id, source.id]);
    svc.run(`
      UPDATE sermon_topics SET topic_id = ?
      WHERE topic_id = ? AND sermon_id NOT IN (SELECT sermon_id FROM sermon_topics WHERE topic_id = ?)
    `, [target.id, source.id, target.id]);
    svc.run('DELETE FROM sermon_topics WHERE topic_id = ?', [source.id]);
    svc.run('INSERT OR IGNORE INTO topic_aliases (alias, topic_id) SELECT alias, ? FROM topic_aliases WHERE topic_id = ?',
      [target.id, source.id]);
    svc.run('DELETE FROM topic_aliases WHERE topic_id = ?', [source.id]);
    svc.run('INSERT OR IGNORE INTO topic_aliases (alias, topic_id) VALUES (?, ?)', [source.name, target.id]);
    svc.run('DELETE FROM topics WHERE id = ?', [source.id]);
    rebuildSearch(svc);
  });
}

/**
 * Delete a topic: sermons lose it; its aliases go with it. The names that
 * meant it (its own and its aliases) wait for review where sermons use them.
 */
function deleteTopic(svc, id) {
  svc.transaction(() => {
    const topic = requireTopic(svc, id);
    const names = [topic.name, ...svc.queryAll('SELECT alias FROM topic_aliases WHERE topic_id = ?', [topic.id]).map((a) => a.alias)];
    const tagged = svc.queryAll('SELECT sermon_id FROM sermon_topics WHERE topic_id = ?', [topic.id]).map((r) => r.sermon_id);
    svc.run('DELETE FROM sermon_topics WHERE topic_id = ?', [topic.id]);
    svc.run('DELETE FROM topic_aliases WHERE topic_id = ?', [topic.id]);
    svc.run('DELETE FROM topics WHERE id = ?', [topic.id]);
    // Re-derive the sermons that had it too: one whose own choice was only
    // this topic has no 'user' rows left, so it goes back to its indexed topics
    names.forEach((name, i) => rederiveForTerm(svc, name, i === 0 ? tagged : []));
    names.forEach((name) => queueTerm(svc, name));
    rebuildSearch(svc);
  });
}

/** Make `alias` (an old term) map to the topic, re-tagging the sermons that used it. */
function addAlias(svc, topicId, alias) {
  const clean = cleanName(alias, 'Alias');
  svc.transaction(() => {
    const topic = requireTopic(svc, topicId);
    const named = svc.queryOne('SELECT name FROM topics WHERE name = ?', [clean]);
    if (named) throw new Error(`“${named.name}” is a topic itself: merge it instead`);
    svc.run('INSERT OR IGNORE INTO topic_aliases (alias, topic_id) VALUES (?, ?)', [clean, topic.id]);
    rederiveForTerm(svc, clean);
    svc.run('DELETE FROM topic_suggestions WHERE name = ?', [clean]);
    rebuildSearch(svc);
  });
}

/**
 * Stop `alias` mapping to the topic; sermons that used it are re-tagged
 * without it, and the name waits for review if nothing else maps it.
 */
function removeAlias(svc, topicId, alias) {
  if (typeof alias !== 'string' || !alias) throw new Error('Alias is required');
  svc.transaction(() => {
    const topic = requireTopic(svc, topicId);
    if (svc.run('DELETE FROM topic_aliases WHERE alias = ? AND topic_id = ?', [alias, topic.id]).changes === 0) {
      throw new Error('No such alias');
    }
    rederiveForTerm(svc, alias);
    queueTerm(svc, alias);
    rebuildSearch(svc);
  });
}

// ------------------------------------------------------------------ groups

function createGroup(svc, { name, description = null } = {}) {
  const clean = cleanName(name, 'Group name');
  return svc.transaction(() => {
    if (svc.queryOne('SELECT 1 AS taken FROM topic_groups WHERE name = ?', [clean])) {
      throw new Error(`There is already a group called “${clean}”`);
    }
    const position = (svc.queryOne('SELECT MAX(position) AS p FROM topic_groups')?.p ?? -1) + 1;
    const id = Number(svc.run('INSERT INTO topic_groups (name, slug, description, position) VALUES (?, ?, ?, ?)',
      [clean, uniqueSlug(svc, clean, 'topic_groups'), cleanDescription(description) ?? null, position]).lastInsertRowid);
    return { id };
  });
}

function updateGroup(svc, id, changes = {}) {
  if (!changes || typeof changes !== 'object') throw new Error('Invalid changes');
  svc.transaction(() => {
    const group = requireGroup(svc, id);
    if (changes.name !== undefined) {
      const name = cleanName(changes.name, 'Group name');
      if (svc.queryOne('SELECT 1 AS taken FROM topic_groups WHERE name = ? AND id != ?', [name, group.id])) {
        throw new Error(`There is already a group called “${name}”`);
      }
      svc.run('UPDATE topic_groups SET name = ?, slug = ? WHERE id = ?',
        [name, uniqueSlug(svc, name, 'topic_groups', group.id), group.id]);
    }
    const description = cleanDescription(changes.description);
    if (description !== undefined) svc.run('UPDATE topic_groups SET description = ? WHERE id = ?', [description, group.id]);
  });
}

/** Put the groups in this order (ids not listed keep their place after them). */
function reorderGroups(svc, ids) {
  if (!Array.isArray(ids)) throw new Error('Invalid order');
  svc.transaction(() => {
    const listed = ids.map((id) => requireGroup(svc, id).id);
    const rest = svc.queryAll('SELECT id FROM topic_groups ORDER BY position, id').map((g) => g.id)
      .filter((id) => !listed.includes(id));
    [...listed, ...rest].forEach((id, position) => svc.run('UPDATE topic_groups SET position = ? WHERE id = ?', [position, id]));
  });
}

/** Delete a group; its topics become ungrouped. */
function deleteGroup(svc, id) {
  svc.transaction(() => {
    const group = requireGroup(svc, id);
    svc.run('UPDATE topics SET parent_id = NULL WHERE parent_id = ?', [group.id]);
    svc.run('DELETE FROM topic_groups WHERE id = ?', [group.id]);
  });
}

// ------------------------------------------------------------------ review queue

function requirePending(svc, name) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Name is required');
  const row = svc.queryOne('SELECT name FROM topic_suggestions WHERE name = ? LIMIT 1', [name.trim()]);
  if (!row) throw new Error('No such suggestion');
  return row.name;
}

function requireRejected(svc, name) {
  if (typeof name !== 'string' || !name.trim()) throw new Error('Name is required');
  const row = svc.queryOne('SELECT name FROM topic_rejections WHERE name = ?', [name.trim()]);
  if (!row) throw new Error('No such rejected name');
  return row.name;
}

/**
 * Accept a queued name as a topic: `topicName` (default: the name itself)
 * is created if new, in `groupId`; a different topicName keeps the queued
 * name as its alias. Sermons that used the name are tagged.
 */
function approveSuggestion(svc, name, { topicName, groupId = null } = {}) {
  return svc.transaction(() => {
    const queued = requirePending(svc, name);
    const finalName = cleanName(topicName ?? queued, 'Topic name');
    let topic = svc.queryOne('SELECT id, name FROM topics WHERE name = ?', [finalName]);
    if (!topic) {
      const id = Number(svc.run('INSERT INTO topics (name, slug, parent_id) VALUES (?, ?, ?)',
        [finalName, uniqueSlug(svc, finalName, 'topics'), groupOrNull(svc, groupId) ?? null]).lastInsertRowid);
      topic = { id, name: finalName };
      svc.run('DELETE FROM topic_aliases WHERE alias = ?', [finalName]);
      rederiveForTerm(svc, finalName);
    }
    if (asciiLower(finalName) !== asciiLower(queued)) {
      svc.run('INSERT OR IGNORE INTO topic_aliases (alias, topic_id) VALUES (?, ?)', [queued, topic.id]);
    }
    svc.run('DELETE FROM topic_suggestions WHERE name = ?', [queued]);
    rederiveForTerm(svc, queued);
    rebuildSearch(svc);
    return { id: topic.id };
  });
}

/** Map a queued name onto an existing topic (as an alias). */
function mapSuggestion(svc, name, topicId) {
  svc.transaction(() => {
    const queued = requirePending(svc, name);
    const topic = requireTopic(svc, topicId);
    if (asciiLower(queued) !== asciiLower(topic.name)) {
      svc.run('INSERT OR IGNORE INTO topic_aliases (alias, topic_id) VALUES (?, ?)', [queued, topic.id]);
    }
    svc.run('DELETE FROM topic_suggestions WHERE name = ?', [queued]);
    rederiveForTerm(svc, queued);
    rebuildSearch(svc);
  });
}

/** Reject a queued name: it isn't queued again. */
function rejectSuggestion(svc, name) {
  svc.transaction(() => {
    const queued = requirePending(svc, name);
    svc.run('DELETE FROM topic_suggestions WHERE name = ?', [queued]);
    svc.run('INSERT OR IGNORE INTO topic_rejections (name, rejected_at) VALUES (?, ?)',
      [queued, new Date().toISOString().slice(0, 19)]);
  });
}

/** Forget a rejection: the name may be queued again by later indexing. */
function unrejectSuggestion(svc, name) {
  svc.transaction(() => {
    const rejected = requireRejected(svc, name);
    svc.run('DELETE FROM topic_rejections WHERE name = ?', [rejected]);
    // Sermons that still use it wait for review again
    queueTerm(svc, rejected);
  });
}

module.exports = {
  DERIVE_SQL,
  cleanName,
  slugify,
  deriveSermon,
  setSermonTopics,
  revertSermonTopics,
  createTopic,
  updateTopic,
  mergeTopics,
  deleteTopic,
  addAlias,
  removeAlias,
  createGroup,
  updateGroup,
  reorderGroups,
  deleteGroup,
  approveSuggestion,
  mapSuggestion,
  rejectSuggestion,
  unrejectSuggestion,
};
