'use strict';

// Topics (schema v6) in the query layer and the app's topic writes, against
// tests/fixtures/make_topics_db.py (a curated vocabulary applied by the
// indexer; its docstring tabulates the sermons) and, for the raw
// vocabulary, make_query_db.py. Skipped when Python or better-sqlite3 (built
// for this Node) is unavailable.
// Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, buildDatabase } = require('./helpers/python_db');
const { checkCountsMatchClicks } = require('./helpers/invariants');

const APP = path.join(ROOT, 'src/Application/App/electron');

let DatabaseService = null;
let Q = null;
let W = null;
let loadError = null;
try {
  require(path.join(APP, 'node_modules/better-sqlite3'))(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
  Q = require(path.join(APP, 'src/main/db/queries'));
  W = require(path.join(APP, 'src/main/db/topic-writes.js'));
} catch (error) {
  loadError = `better-sqlite3 unavailable under this Node: ${error.message.split('\n')[0]}`;
}

const curatedDb = DatabaseService
  ? buildDatabase([path.join(ROOT, 'tests/fixtures/make_topics_db.py')])
  : { dbPath: null, reason: loadError, cleanup: () => {} };
const rawDb = DatabaseService && !curatedDb.reason
  ? buildDatabase([path.join(ROOT, 'tests/fixtures/make_query_db.py')])
  : { dbPath: null, reason: curatedDb.reason || loadError, cleanup: () => {} };
const skip = curatedDb.reason || rawDb.reason || false;

async function open(file) {
  const svc = new DatabaseService(file, '/library');
  const log = console.log;
  console.log = () => {};
  try {
    await svc.open();
  } finally {
    console.log = log;
  }
  return svc;
}

let db = null;
let raw = null;
test.before(async () => {
  if (skip) return;
  db = await open(curatedDb.dbPath);
  raw = await open(rawDb.dbPath);
});
test.after(() => {
  if (db) db.close();
  if (raw) raw.close();
  curatedDb.cleanup();
  rawDb.cleanup();
});

const tagRows = (svc) => svc.db.prepare(
  'SELECT st.sermon_id, t.name, st.source, st.rank FROM sermon_topics st JOIN topics t ON t.id = st.topic_id ORDER BY 1, 4'
).all();
const topicsOf = (svc, id) => tagRows(svc).filter((r) => r.sermon_id === id).map((r) => r.name);
const topicId = (svc, name) => svc.db.prepare('SELECT id FROM topics WHERE name = ?').get(name)?.id;
const listed = (svc, filters) => Q.listSermons(svc, { filters }).map((r) => r.id);
const ftsHas = (svc, word) => svc.db.prepare('SELECT rowid FROM sermons_fts WHERE sermons_fts MATCH ? ORDER BY rowid').all(word).map((r) => r.rowid);

// ------------------------------------------------------------ reads

test('topics:list: groups in order, counts and aliases; curated', { skip }, () => {
  const v = Q.listTopics(db);
  assert.equal(v.curated, true);
  assert.ok(v.appliedAt);
  assert.equal(v.topicCount, 4);
  assert.deepEqual(v.groups.map((g) => g.name), ['Gospel', 'Christian Life']);
  const life = v.groups[1];
  assert.equal(life.description, 'Living it out');
  assert.deepEqual(life.topics.map((t) => [t.name, t.count]), [['Hope', 2], ['Prayer', 0]]);
  assert.deepEqual(life.topics[0].aliases, ['Assurance']);
  assert.equal(life.count, 2);
  const gospel = v.groups[0];
  assert.deepEqual(gospel.topics.map((t) => [t.name, t.count]), [['Grace', 3], ['Salvation', 2]]);
  assert.deepEqual(gospel.topics.find((t) => t.name === 'Salvation').aliases, ['New Birth', 'Predestination']);
  assert.equal(v.pendingSuggestions, 2);
  // Archived sermon 4 has Hope
  assert.equal(Q.listTopics(db, { filters: { includeArchived: true } }).groups[1].topics[0].count, 3);
  assert.equal(Q.listTopics(raw).curated, false);
});

test('topic filter: all vs any, case-insensitive', { skip }, () => {
  assert.deepEqual(listed(db, { topic: 'hope' }), [1, 2]);
  assert.deepEqual(listed(db, { topic: ['Hope', 'Salvation'] }), [1]);
  assert.deepEqual(listed(db, { topic: ['Hope', 'Salvation'], topicMatch: 'any' }).sort(), [1, 2, 6]);
  assert.throws(() => listed(db, { topic: 'Hope', topicMatch: 'some' }), /topicMatch/);
});

test('topics:browse: selection, counts on the result, related, missing names, text', { skip }, () => {
  const none = Q.browseTopics(db, {});
  assert.equal(none.total, 9);
  assert.equal(none.counts[topicId(db, 'Grace')], 3);
  const hope = Q.browseTopics(db, { topics: ['Hope'] });
  assert.deepEqual(hope.selected.map((t) => t.name), ['Hope']);
  assert.equal(hope.total, 2);
  assert.deepEqual(hope.hits.map((h) => h.id).sort(), [1, 2]);
  // Within the result: adding Salvation leaves sermon 1
  assert.equal(hope.counts[topicId(db, 'Salvation')], 1);
  assert.deepEqual(hope.related, [{ id: topicId(db, 'Salvation'), name: 'Salvation', count: 1 }]);
  assert.equal(hope.facets.source, 'topics');
  const any = Q.browseTopics(db, { topics: ['Hope', 'Grace'], match: 'any' });
  assert.equal(any.total, 5);
  // Any: each count is the union once the topic is added; chosen ones count on their own
  assert.equal(any.counts[topicId(db, 'Salvation')], 6);
  assert.equal(any.counts[topicId(db, 'Salvation')],
    Q.browseTopics(db, { topics: ['Hope', 'Grace', 'Salvation'], match: 'any' }).total);
  assert.equal(any.counts[topicId(db, 'Hope')], 2);
  assert.deepEqual(any.related, []);
  const gone = Q.browseTopics(db, { topics: ['Hope', 'Nonexistent'] });
  assert.deepEqual(gone.missing, ['Nonexistent']);
  assert.equal(gone.total, 2);
  assert.throws(() => Q.browseTopics(db, { match: 'most' }), /match/);
  // Text narrows the result and returns snippets
  const text = Q.browseTopics(db, { topics: ['Grace'], q: 'grace' });
  assert.ok(text.hits.every((h) => 'snippet' in h));
  assert.ok(text.total <= 3);
});

test('topics:suggestions: pending with sermons and origins; rejected', { skip }, () => {
  const s = Q.listSuggestions(db);
  assert.deepEqual(s.pending.map((p) => [p.name, p.origins, p.sermons.map((x) => x.id)]),
    [['Lament', ['suggested'], [2]], ['Zeal', ['unknown'], [5]]]);
  assert.deepEqual(s.rejected, []);
});

test('sermon detail: topic tags with groups, edited flag, raw terms', { skip }, () => {
  const one = Q.getSermonDetail(db, 1);
  assert.deepEqual(one.topics, ['Hope', 'Salvation']);
  assert.deepEqual(one.topicTags.map((t) => [t.name, t.groupName]), [['Hope', 'Christian Life'], ['Salvation', 'Gospel']]);
  assert.equal(one.topicsEdited, false);
  assert.deepEqual(one.rawTopics, ['Assurance', 'Predestination', 'Salvation']);
  assert.equal(Q.getSermonDetail(db, 3).topicsEdited, true);
});

test('every count equals the number of results its click returns (curated)', { skip }, () => {
  for (const filters of [{}, { includeArchived: true }, { location: 'OGBC' }]) {
    const { mismatches } = checkCountsMatchClicks(Q, db, { filters, queries: ['grace', 'hope'] });
    assert.deepEqual(mismatches, [], JSON.stringify(filters));
  }
});

// ------------------------------------------------------------ parity with the indexer

test('deriving in the app gives what the indexer gave (DERIVE_SQL parity)', { skip }, () => {
  for (const svc of [db, raw]) {
    const before = tagRows(svc);
    const sermons = svc.db.prepare('SELECT id FROM sermons').all().map((r) => r.id);
    svc.transaction(() => sermons.forEach((id) => W.deriveSermon(svc, id)));
    assert.deepEqual(tagRows(svc), before);
  }
  const python = fs.readFileSync(path.join(ROOT, 'src/Application/Indexer/topics.py'), 'utf8');
  const squash = (sql) => sql.replace(/\s+/g, ' ').trim();
  const pyDerive = python.match(/DERIVE_SQL = f"""([\s\S]*?)"""/)[1].replace('{_KIND_POSITION}', '${KIND}').replace('{_KIND_POSITION}', '${KIND}');
  const kindPy = python.match(/_KIND_POSITION = "([^"]+)"/)[1];
  const [, effectiveA, effectiveB] = python.match(/EFFECTIVE_KIND = \("([^"]+)"\s*"([^"]+)"\)/);
  const jsDerive = W.DERIVE_SQL;
  assert.equal(squash(jsDerive),
    squash(pyDerive.replaceAll('${KIND}', kindPy).replaceAll('{EFFECTIVE_KIND}', effectiveA + effectiveB)));
});

// ------------------------------------------------------------ writes (in order: each builds on the last)

test('a sermon’s own topics: set by id (user), kept in search, reverted', { skip }, () => {
  W.setSermonTopics(db, 6, [topicId(db, 'Prayer'), topicId(db, 'Salvation')]);
  assert.deepEqual(topicsOf(db, 6), ['Prayer', 'Salvation']);
  assert.ok(tagRows(db).filter((r) => r.sermon_id === 6).every((r) => r.source === 'user'));
  assert.ok(ftsHas(db, 'topics:prayer').includes(6));
  assert.throws(() => W.setSermonTopics(db, 6, []), /at least one/);
  assert.throws(() => W.setSermonTopics(db, 6, [9999]), /not found/i);
  W.revertSermonTopics(db, 6);
  assert.deepEqual(topicsOf(db, 6), ['Salvation']);
  assert.ok(!ftsHas(db, 'topics:prayer').includes(6));
});

test('rename keeps the old name as an alias; the new name can’t clash', { skip }, () => {
  const id = topicId(db, 'Hope');
  W.updateTopic(db, id, { name: 'Christian Hope' });
  assert.deepEqual(topicsOf(db, 2), ['Christian Hope']);
  const v = Q.listTopics(db);
  assert.deepEqual(v.groups[1].topics.find((t) => t.id === id).aliases, ['Assurance', 'Hope']);
  assert.ok(ftsHas(db, 'topics:christian').includes(2));
  assert.throws(() => W.updateTopic(db, id, { name: 'grace' }), /already a topic/);
  // Re-group and describe
  W.updateTopic(db, id, { groupId: null, description: 'Waiting' });
  assert.equal(Q.listTopics(db).ungrouped[0].name, 'Christian Hope');
  W.updateTopic(db, id, { groupId: Q.listTopics(db).groups[1].id });
});

test('aliases: adding one re-tags sermons that used the term; removing it un-tags them', { skip }, () => {
  const grace = topicId(db, 'Grace');
  W.addAlias(db, grace, 'Zeal');
  assert.deepEqual(topicsOf(db, 5), ['Grace']);
  assert.equal(Q.listSuggestions(db).pending.some((p) => p.name === 'Zeal'), false);
  assert.throws(() => W.addAlias(db, grace, 'Salvation'), /is a topic itself/);
  W.removeAlias(db, grace, 'Zeal');
  assert.deepEqual(topicsOf(db, 5), []);
  // Unmapped again: back in the review queue
  assert.deepEqual(Q.listSuggestions(db).pending.find((p) => p.name === 'Zeal').sermons.map((x) => x.id), [5]);
  assert.throws(() => W.removeAlias(db, grace, 'Zeal'), /No such alias/);
});

test('merge: sermons, aliases and the name move to the target', { skip }, () => {
  const salvation = topicId(db, 'Salvation');
  const grace = topicId(db, 'Grace');
  W.mergeTopics(db, salvation, grace);
  assert.equal(topicId(db, 'Salvation'), undefined);
  assert.deepEqual(topicsOf(db, 6), ['Grace']);
  assert.deepEqual(topicsOf(db, 1), ['Christian Hope', 'Grace']);
  const aliases = Q.listTopics(db).groups[0].topics.find((t) => t.id === grace).aliases;
  assert.deepEqual(aliases, ['New Birth', 'Predestination', 'Salvation']);
  assert.throws(() => W.mergeTopics(db, grace, grace), /itself/);
  // Re-deriving after the merge agrees (the raw term Salvation maps to Grace now)
  db.transaction(() => W.deriveSermon(db, 1));
  assert.deepEqual(topicsOf(db, 1), ['Christian Hope', 'Grace']);
});

test('groups: create, rename, reorder, delete (topics stay, ungrouped)', { skip }, () => {
  const { id } = W.createGroup(db, { name: 'Church' });
  assert.throws(() => W.createGroup(db, { name: 'church' }), /already a group/);
  W.updateGroup(db, id, { name: 'The Church', description: 'Body of Christ' });
  const ids = Q.listTopics(db).groups.map((g) => g.id);
  W.reorderGroups(db, [id]);
  assert.deepEqual(Q.listTopics(db).groups.map((g) => g.id), [id, ...ids.filter((g) => g !== id)]);
  const { id: missions } = W.createTopic(db, { name: 'Missions', groupId: id });
  assert.equal(Q.listTopics(db).groups[0].topics[0].name, 'Missions');
  W.deleteGroup(db, id);
  assert.ok(Q.listTopics(db).ungrouped.some((t) => t.id === missions));
  assert.throws(() => W.createTopic(db, { name: 'missions' }), /already a topic/);
  assert.throws(() => W.createTopic(db, { name: '  ' }), /required/i);
  W.deleteTopic(db, missions);
});

test('review queue: approve (with a new name: alias), map, reject, un-reject', { skip }, () => {
  W.approveSuggestion(db, 'Lament', { topicName: 'Lament & Grief' });
  assert.deepEqual(topicsOf(db, 2), ['Christian Hope', 'Lament & Grief']);
  assert.ok(Q.listTopics(db).ungrouped.find((t) => t.name === 'Lament & Grief').aliases.includes('Lament'));
  W.mapSuggestion(db, 'Zeal', topicId(db, 'Prayer'));
  assert.deepEqual(topicsOf(db, 5), ['Prayer']);
  assert.deepEqual(Q.listSuggestions(db).pending, []);
  assert.throws(() => W.rejectSuggestion(db, 'Zeal'), /No such suggestion/);
  // Queue one again by hand (as the indexer would), then reject and un-reject it
  db.run("INSERT INTO topic_suggestions (name, sermon_id, origin, created_at) VALUES ('Stewardship', 8, 'unknown', '2026-01-01')");
  W.rejectSuggestion(db, 'Stewardship');
  assert.deepEqual(Q.listSuggestions(db).rejected, ['Stewardship']);
  assert.equal(Q.listSuggestions(db).pending.some((p) => p.name === 'Stewardship'), false);
  // Rejections live apart from sermons (re-indexing everything keeps them)
  assert.ok(db.queryOne("SELECT 1 AS present FROM topic_rejections WHERE name = 'stewardship'"));
  assert.throws(() => W.unrejectSuggestion(db, 'Nothing'), /No such rejected name/);
  W.unrejectSuggestion(db, 'Stewardship');
  assert.deepEqual(Q.listSuggestions(db).rejected, []);
});

test('deleting a topic takes it off its sermons; the names that meant it go to review', { skip }, () => {
  W.deleteTopic(db, topicId(db, 'Prayer'));
  assert.deepEqual(topicsOf(db, 5), []);
  assert.deepEqual(Q.listSuggestions(db).pending.map((p) => [p.name, p.origins]), [['Zeal', ['unknown']]]);
  assert.throws(() => W.deleteTopic(db, 9999), /not found/i);
});

test('renaming a topic to a queued name tags its sermons and clears it from review', { skip }, () => {
  const { id } = W.createTopic(db, { name: 'Placeholder' });
  W.updateTopic(db, id, { name: 'Zeal' });
  assert.deepEqual(topicsOf(db, 5), ['Zeal']);
  assert.equal(Q.listSuggestions(db).pending.some((p) => p.name === 'Zeal'), false);
  // Deleting it again: off sermon 5, back in review
  W.deleteTopic(db, id);
  assert.deepEqual(topicsOf(db, 5), []);
  assert.ok(Q.listSuggestions(db).pending.some((p) => p.name === 'Zeal'));
});

test('deleting the only topic a sermon was given brings back its indexed topics', { skip }, () => {
  const { id } = W.createTopic(db, { name: 'Temporary' });
  const indexed = topicsOf(db, 2);
  W.setSermonTopics(db, 2, [id]);
  W.deleteTopic(db, id);
  assert.deepEqual(topicsOf(db, 2), indexed);
  assert.deepEqual(indexed, ['Christian Hope', 'Lament & Grief']);
  assert.ok(tagRows(db).filter((r) => r.sermon_id === 2).every((r) => r.source === 'ai'));
});

test('the proposal preview cleans names, merges repeated terms and counts carried-over aliases', { skip }, () => {
  const preview = Q.proposalPreview(db, {
    topics: [{ name: 'Christian Hope' }, { name: 'Faith | Works' }],
    mapping: { Salvation: ['faith / works'], salvation: ['Christian Hope'] },
  });
  const all = preview.ungrouped;
  assert.ok(all.some((t) => t.name === 'Faith / Works'));
  assert.equal(preview.warnings.length, 0);
  const salvationTerm = (t) => t.terms.some((x) => x.term === 'Salvation');
  assert.ok(all.every(salvationTerm));
  // "Hope" is an alias of Christian Hope now (a rename): applying keeps it
  assert.ok(all.find((t) => t.name === 'Christian Hope').terms.some((x) => x.term === 'Hope'));
  assert.throws(() => Q.proposalPreview(db, { topics: 'Hope' }), /must be a list/);
});

test('counts still equal clicks after the edits', { skip }, () => {
  const { mismatches } = checkCountsMatchClicks(Q, db, { queries: ['grace'] });
  assert.deepEqual(mismatches, []);
  db.db.prepare("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)").run();
});

test('raw vocabulary: reverting creates topics for unmapped terms, as the indexer does', { skip }, () => {
  raw.run("INSERT INTO sermon_raw_themes (sermon_id, kind, ordinal, raw) VALUES (5, 'theme', 0, 'Zeal'), (5, 'suggestion', 0, 'Lament')");
  W.revertSermonTopics(raw, 5);
  assert.deepEqual(topicsOf(raw, 5), ['Zeal']);
  assert.equal(topicId(raw, 'Lament'), undefined);
  // Deleting a topic doesn't bring it back from the sermons' terms
  W.deleteTopic(raw, topicId(raw, 'Zeal'));
  assert.equal(topicId(raw, 'Zeal'), undefined);
  assert.deepEqual(topicsOf(raw, 5), []);
});

test('once an analysis has a topics list, its themes and category no longer tag the sermon', { skip }, () => {
  raw.run("INSERT INTO sermon_raw_themes (sermon_id, kind, ordinal, raw) VALUES (9, 'topic', 0, 'Hope')");
  W.revertSermonTopics(raw, 9);
  assert.deepEqual(topicsOf(raw, 9), ['Hope']);
});

test('the proposal preview reads a proposal against the raw terms', { skip }, () => {
  const proposal = {
    groups: [{ name: 'Gospel' }],
    topics: [{ name: 'Salvation', group: 'Gospel' }, { name: 'Hope', group: 'Nowhere' }],
    mapping: { Salvation: ['Salvation'], Predestination: ['Salvation'], Hope: ['Hope'], Assurance: ['Hope', 'Missing'] },
  };
  const preview = Q.proposalPreview(raw, proposal);
  assert.equal(preview.stats.topics, 2);
  assert.ok(preview.ungrouped.some((t) => t.name === 'Hope'));
  assert.ok(preview.warnings.length >= 1);
  assert.ok(preview.unmapped.some((u) => u.term === 'Grace'));
});

test('deleting a sermon removes it and everything on it; the document is reported missing first', { skip }, () => {
  const id = 9;
  const detail = Q.getSermonDetail(raw, id);
  assert.equal(detail.documentExists, false);    // the fixture's documents aren't on disk
  const children = ['scripture_refs', 'sermon_text', 'sermon_raw_themes', 'sermon_topics', 'sermon_themes', 'sermon_overrides'];
  assert.ok(children.some((t) => raw.queryOne(`SELECT COUNT(*) AS n FROM ${t} WHERE sermon_id = ?`, [id]).n > 0));
  assert.equal(Q.WRITE_HANDLERS['sermons:delete'](raw, id), null);
  assert.equal(Q.getSermonDetail(raw, id), null);
  for (const t of children) assert.equal(raw.queryOne(`SELECT COUNT(*) AS n FROM ${t} WHERE sermon_id = ?`, [id]).n, 0, t);
  assert.ok(!Q.listSermons(raw, { filters: { includeArchived: true } }).some((r) => r.id === id));
  raw.db.prepare("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)").run();
  assert.throws(() => Q.WRITE_HANDLERS['sermons:delete'](raw, id), /Sermon not found/);
  assert.throws(() => Q.WRITE_HANDLERS['sermons:delete'](raw, '9'), /Invalid sermon id/);
  assert.deepEqual(checkCountsMatchClicks(Q, raw, { queries: ['grace'] }).mismatches, []);
});
