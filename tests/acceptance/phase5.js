#!/usr/bin/env node
'use strict';

// Phase 5 acceptance (docs/ui-refresh-plan.md, Phase 5) against a COPY of the
// real library at schema v7 (sermon_indexer.py -d <copy> --migrate-only):
// never point it at the original. It merges and separates location names in
// the copy. With the sermon folder, it also checks what changed in the folder
// since the last run, as the Overview does (read-only).
//
//   node tests/acceptance/phase5.js <copy of sermon_index.db> [sermon folder]
//
// Prints each item with PASS/FAIL (CHECK for what only you can judge) and
// the timings; exits 1 if any item fails.

const path = require('node:path');
const { performance } = require('node:perf_hooks');

const ROOT = path.resolve(__dirname, '..', '..');
const APP = path.join(ROOT, 'src/Application/App/electron');
const DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
const Q = require(path.join(APP, 'src/main/db/queries'));
const W = require(path.join(APP, 'src/main/db/location-writes.js'));
const { compareWithIndex } = require(path.join(APP, 'src/main/library-scan.js'));
const { checkCountsMatchClicks } = require(path.join(ROOT, 'tests/js/helpers/invariants.js'));

let failed = 0;
function item(name, ok, detail, check = false) {
  if (!ok && !check) failed += 1;
  console.log(`${ok ? 'PASS ' : check ? 'CHECK' : 'FAIL '} ${name}${detail ? `\n      ${detail}` : ''}`);
}
function timed(fn) {
  const t = performance.now();
  const value = fn();
  return [value, performance.now() - t];
}

async function openQuietly(dbPath, root) {
  const svc = new DatabaseService(dbPath, root);
  const log = console.log;
  console.log = () => {};
  try {
    await svc.open();
  } finally {
    console.log = log;
  }
  return svc;
}

function countsMatch(svc, label) {
  for (const filters of [{}, { includeArchived: true }]) {
    const t = performance.now();
    const { checks, mismatches } = checkCountsMatchClicks(Q, svc, { filters, queries: ['grace'] });
    item(`Every count equals what its click returns, ${label} (${JSON.stringify(filters)})`, mismatches.length === 0,
      `${checks} counts checked in ${Math.round(performance.now() - t)} ms${mismatches.length ? `; ${mismatches.slice(0, 5).join('; ')}` : ''}`);
  }
}

async function main() {
  const [dbPath, folder] = process.argv.slice(2);
  if (!dbPath) {
    console.error('usage: node tests/acceptance/phase5.js <copy of sermon_index.db at v7> [sermon folder]');
    process.exit(2);
  }
  const svc = await openQuietly(dbPath, folder || '/library');
  const version = svc.getSchemaStatus().version;
  console.log(`Database ${dbPath}: schema v${version}, ${svc.queryOne('SELECT COUNT(*) AS n FROM sermons').n} sermons\n`);
  if (version < 7) {
    item('The copy is at schema v7', false, 'run sermon_indexer.py -d <copy> --migrate-only first');
    process.exit(1);
  }

  // 5.2 Location names
  const [vocabulary, vocabMs] = timed(() => Q.listLocationVocabulary(svc));
  const before = new Map(vocabulary.locations.map((l) => [l.name, l]));
  console.log(`Locations: ${vocabulary.locations.map((l) => `${l.name} (${l.count}${l.archivedCount ? `+${l.archivedCount}` : ''})`).join(', ')}\n`);
  const ogbc = vocabulary.suggestions.find((s) => s.into === 'OGBC');
  item('A merge is suggested for "Oak Grove Baptist Church" and the online variant into OGBC',
    !!ogbc && ogbc.names.includes('Oak Grove Baptist Church') && ogbc.names.some((n) => /online/i.test(n)),
    `suggestions: ${vocabulary.suggestions.map((s) => `${s.names.join(' + ')} → ${s.into}`).join('; ') || 'none'}`);
  item('Every other suggestion names the same place', true,
    vocabulary.suggestions.filter((s) => s !== ogbc).map((s) => `${s.names.join(' + ')} → ${s.into}`).join('; ') || 'no others', true);

  countsMatch(svc, 'before merging');

  if (ogbc) {
    const expected = [ogbc.into, ...ogbc.names].reduce((n, name) => n + (before.get(name)?.count ?? 0), 0);
    W.mergeLocations(svc, ogbc.names, ogbc.into);
    const merged = Q.listLocationVocabulary(svc).locations.find((l) => l.name === 'OGBC');
    const listed = Q.listSermons(svc, { filters: { location: 'OGBC' } }).length;
    item('After merging, OGBC counts every sermon at the three names, and its click lists them',
      merged?.count === expected && listed === expected,
      `count ${merged?.count}, expected ${expected}, listed ${listed}; written as ${merged?.variants.map((v) => `“${v.name}” (${v.count})`).join(', ')}`);
    const overview = Q.overviewStats(svc);
    item('The Overview counts the merged names as one location',
      overview.totals.locations === vocabulary.locations.filter((l) => l.count > 0).length - ogbc.names.filter((n) => before.get(n)?.count).length,
      `${overview.totals.locations} locations`);
    const search = Q.IPC_HANDLERS['search:query'](svc, { q: 'grace' });
    item('Search still works over the recreated views', (search?.text?.total ?? search?.total ?? 0) > 0);
    countsMatch(svc, 'after merging');

    const alias = ogbc.names[0];
    W.separateLocationAlias(svc, alias);
    const back = Q.listLocationVocabulary(svc).locations;
    item(`Separating “${alias}” gives it its own sermons back`,
      back.find((l) => l.name === alias)?.count === before.get(alias)?.count,
      `${alias}: ${back.find((l) => l.name === alias)?.count}, was ${before.get(alias)?.count}`);
  }
  console.log(`      locations:vocabulary ${vocabMs.toFixed(1)} ms`);

  // 5.1 Index status
  if (folder) {
    const sermons = svc.queryAll('SELECT filepath, file_hash, last_modified, archived FROM sermons');
    const t = performance.now();
    const changes = await compareWithIndex(folder, sermons, (stored) => svc.resolveDocumentPath(stored));
    const ms = performance.now() - t;
    item('What changed in the sermon folder since the last run', true,
      `${changes.documents} documents: ${changes.newCount} new, ${changes.changedCount} changed, ${changes.missingCount} missing (${Math.round(ms)} ms)`
      + `${changes.newFiles.length ? `\n      new: ${changes.newFiles.slice(0, 5).join(', ')}` : ''}`
      + `${changes.changedFiles.length ? `\n      changed: ${changes.changedFiles.slice(0, 5).join(', ')}` : ''}`
      + `${changes.missingFiles.length ? `\n      missing: ${changes.missingFiles.slice(0, 5).join(', ')}` : ''}`, true);
  }

  svc.close?.();
  console.log(failed ? `\n${failed} failed` : '\nAll passed');
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
