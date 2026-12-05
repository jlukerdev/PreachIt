#!/usr/bin/env node
'use strict';

// Phase 4 acceptance (docs/ui-refresh-plan.md, Phase 4) against a COPY of the
// real library with the consolidation proposal applied
// (consolidate_topics.py apply -d <copy>): never point it at the original. It
// writes one user topic choice to the copy to check that applying keeps it.
//
//   node tests/acceptance/phase4.js <copy of sermon_index.db, topics applied>
//
// Prints each item with PASS/FAIL (CHECK for what only you can judge) and
// the timings of the topic calls; exits 1 if any item fails.

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const ROOT = path.resolve(__dirname, '..', '..');
const APP = path.join(ROOT, 'src/Application/App/electron');
const DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
const Q = require(path.join(APP, 'src/main/db/queries'));
const W = require(path.join(APP, 'src/main/db/topic-writes.js'));
const { checkCountsMatchClicks } = require(path.join(ROOT, 'tests/js/helpers/invariants.js'));

let failed = 0;
function item(name, ok, detail, check = false) {
  if (!ok && !check) failed += 1;
  console.log(`${ok ? 'PASS ' : check ? 'CHECK' : 'FAIL '} ${name}${detail ? `\n      ${detail}` : ''}`);
}
const elapsed = (fn) => {
  const t = performance.now();
  fn();
  return performance.now() - t;
};

async function openQuietly(dbPath) {
  const svc = new DatabaseService(dbPath, '/library');
  const log = console.log;
  console.log = () => {};
  try {
    await svc.open();
  } finally {
    console.log = log;
  }
  return svc;
}

async function main() {
  const dbPath = process.argv[2];
  if (!dbPath) {
    console.error('usage: node tests/acceptance/phase4.js <copy of sermon_index.db, topics applied>');
    process.exit(2);
  }
  let svc = await openQuietly(dbPath);
  const vocabulary = Q.listTopics(svc);
  const all = [...vocabulary.groups.flatMap((g) => g.topics), ...vocabulary.ungrouped];
  console.log(`Database ${dbPath}: schema v${svc.getSchemaStatus().version}, `
    + `${svc.queryOne('SELECT COUNT(*) AS n FROM sermons').n} sermons\n`);

  item('The vocabulary is consolidated and at most 150 topics', vocabulary.curated && vocabulary.topicCount <= 150,
    `${vocabulary.topicCount} topics in ${vocabulary.groups.length} groups, ${vocabulary.ungrouped.length} ungrouped`);

  const single = all.filter((t) => t.count === 1).map((t) => t.name);
  const unused = all.filter((t) => t.count === 0).map((t) => t.name);
  item('No topic has only one sermon (unless deliberately kept)', single.length === 0,
    `one sermon: ${single.join(', ') || 'none'}; no sermons: ${unused.join(', ') || 'none'}`, true);

  const untagged = svc.queryOne(`SELECT COUNT(*) AS n FROM sermons s WHERE IFNULL(s.archived, 0) = 0
    AND NOT EXISTS (SELECT 1 FROM sermon_topics st WHERE st.sermon_id = s.id)`).n;
  item('Sermons left without a topic', true, `${untagged} (not archived)`, true);

  // Trust + Suffering: the AND set, and its count matches the list
  const find = (word) => all.find((t) => t.name.toLowerCase() === word) ?? all.find((t) => t.name.toLowerCase().includes(word));
  const trust = find('trust in god') ?? find('trust');
  const suffering = find('suffering');
  if (trust && suffering) {
    const alone = Q.browseTopics(svc, { topics: [trust.name] });
    const both = Q.browseTopics(svc, { topics: [trust.name, suffering.name] });
    const listed = Q.listSermons(svc, { filters: { topic: [trust.name, suffering.name] } });
    const expected = Q.listSermons(svc, { filters: { topic: trust.name } })
      .filter((r) => r.topics.some((t) => t.toLowerCase() === suffering.name.toLowerCase())).map((r) => r.id).sort();
    const ids = both.hits.map((h) => h.id).sort();
    item(`${trust.name} + ${suffering.name} returns the AND set, and its count matches the list`,
      JSON.stringify(ids) === JSON.stringify(expected) && alone.counts[suffering.id] === both.total
        && listed.length === both.total,
      `${both.total} sermons (count shown beside ${suffering.name} with ${trust.name} chosen: ${alone.counts[suffering.id]}; `
      + `list filter: ${listed.length}): ${both.hits.slice(0, 6).map((h) => h.title).join('; ')}`);
    const any = Q.browseTopics(svc, { topics: [trust.name, suffering.name], match: 'any' });
    item('Any gives the union', any.total === trust.count + suffering.count - both.total,
      `${any.total} = ${trust.count} + ${suffering.count} − ${both.total}`);
  } else {
    item('Trust and Suffering topics exist', false, `trust: ${trust?.name}, suffering: ${suffering?.name}`);
  }

  // Count == click across the library, topic counts included
  for (const filters of [{}, { includeArchived: true }]) {
    const t = performance.now();
    const { checks, mismatches } = checkCountsMatchClicks(Q, svc, { filters, queries: ['suffering', 'grace', 'trust'] });
    item(`Every count equals what its click returns (${JSON.stringify(filters)})`, mismatches.length === 0,
      `${checks} counts checked in ${Math.round(performance.now() - t)} ms${mismatches.length ? `; ${mismatches.slice(0, 5).join('; ')}` : ''}`);
  }

  // The app tags a sermon as the indexer did
  const before = svc.db.prepare('SELECT sermon_id, topic_id, rank, source FROM sermon_topics ORDER BY 1, 3').all();
  const sermonIds = svc.db.prepare('SELECT id FROM sermons').all().map((r) => r.id);
  svc.db.exec('SAVEPOINT parity');
  sermonIds.forEach((id) => W.deriveSermon(svc, id));
  const after = svc.db.prepare('SELECT sermon_id, topic_id, rank, source FROM sermon_topics ORDER BY 1, 3').all();
  svc.db.exec('ROLLBACK TO parity');
  svc.db.exec('RELEASE parity');
  item('Re-deriving every sermon in the app changes nothing', JSON.stringify(before) === JSON.stringify(after),
    `${before.length} topic tags`);

  // A user choice survives applying the proposal again (indexer, no Claude)
  const target = Q.listSermons(svc)[0];
  W.setSermonTopics(svc, target.id, [suffering.id, trust.id]);
  svc.close();
  const python = [path.join(ROOT, '.venv/bin/python'), 'python3'].find((p) => spawnSync(p, ['--version']).status === 0);
  const proposal = path.join(path.dirname(dbPath), `${path.basename(dbPath, path.extname(dbPath))}.topic_proposal.json`);
  const run = spawnSync(python, [path.join(ROOT, 'src/Application/Indexer/consolidate_topics.py'), 'apply', '-d', dbPath,
    '--proposal', proposal], { encoding: 'utf8' });
  svc = await openQuietly(dbPath);
  const kept = Q.getSermonDetail(svc, target.id);
  item('A sermon’s own topics survive re-applying the proposal', run.status === 0 && kept.topicsEdited
    && JSON.stringify(kept.topics) === JSON.stringify([suffering.name, trust.name]),
    `${target.title}: ${kept.topics.join(', ')} (edited: ${kept.topicsEdited})${run.status ? `; apply failed: ${run.stderr.trim()}` : ''}`);
  W.revertSermonTopics(svc, target.id);

  // Timings
  const calls = {
    'topics:list': () => Q.listTopics(svc),
    'topics:browse (nothing chosen)': () => Q.browseTopics(svc, { limit: 1 }),
    'topics:browse Trust + Suffering': () => Q.browseTopics(svc, { topics: [trust.name, suffering.name] }),
    'topics:browse any + text': () => Q.browseTopics(svc, { topics: [trust.name, suffering.name], match: 'any', q: 'storm' }),
    'topics:suggestions': () => Q.listSuggestions(svc),
    'sermons:detail': () => Q.getSermonDetail(svc, target.id),
  };
  console.log('\nTimings in ms (median / max of 20; budget 100):');
  let slowest = 0;
  for (const [name, fn] of Object.entries(calls)) {
    const samples = Array.from({ length: 20 }, () => elapsed(fn)).sort((a, b) => a - b);
    slowest = Math.max(slowest, samples[19]);
    console.log(`  ${name.padEnd(36)} ${samples[10].toFixed(1).padStart(6)} ${samples[19].toFixed(1).padStart(6)}`);
  }
  item('Every topic call well under 100 ms', slowest < 100, `slowest ${slowest.toFixed(1)} ms`);

  svc.close();
  console.log(failed ? `\n${failed} item(s) FAILED` : '\nAll items pass (CHECK items are for you to judge)');
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
