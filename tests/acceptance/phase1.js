#!/usr/bin/env node
'use strict';

// Phase 1 acceptance (docs/ui-refresh-plan.md §6) against a schema-v5 COPY of
// the real library: never point it at the original (it opens read/write,
// like the app, but only reads).
//
//   node tests/acceptance/phase1.js <copy of sermon_index.db>
//
// Prints each item with PASS/FAIL and the timings of every query-layer call;
// exits 1 if any item fails.

const path = require('node:path');
const { performance } = require('node:perf_hooks');

const ROOT = path.resolve(__dirname, '..', '..');
const APP = path.join(ROOT, 'src/Application/App/electron');
const DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
const Q = require(path.join(APP, 'src/main/db/queries'));
const { checkCountsMatchClicks } = require(path.join(ROOT, 'tests/js/helpers/invariants.js'));

const ROLE_WEIGHT = { main: 3, reading: 2, supporting: 1, mention: 0 };
let failed = 0;
function item(name, ok, detail) {
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `\n      ${detail}` : ''}`);
}

const elapsed = (fn) => {
  const t = performance.now();
  fn();
  return performance.now() - t;
};

// Every query-layer call, as a function of an open service
const CALLS = {
  'search:query "rom 8 suffering"': (svc) => Q.searchUnified(svc, { q: 'rom 8 suffering' }),
  'search:query "forgivness"': (svc) => Q.searchUnified(svc, { q: 'forgivness' }),
  'search:query "faith works" newest': (svc) => Q.searchUnified(svc, { q: 'faith works', sort: 'newest' }),
  'search:query "Romans 8"': (svc) => Q.searchUnified(svc, { q: 'Romans 8' }),
  'search:query "f" (1 letter)': (svc) => Q.searchUnified(svc, { q: 'f' }),
  'scripture:passage Romans': (svc) => Q.scripturePassage(svc, { bookId: 45 }),
  'scripture:passage Rom 8:30': (svc) => Q.scripturePassage(svc, { q: 'Rom 8:30' }),
  'scripture:books': (svc) => Q.bookStats(svc),
  'scripture:chapters Psalms': (svc) => Q.chapterStats(svc, 19),
  'scripture:parse': (svc) => Q.parseScripture(svc, 'rom 8 hope', { prefix: true }),
  'sermons:list (all rows)': (svc) => Q.listSermons(svc),
  'sermons:list archived, by title': (svc) => Q.listSermons(svc, { filters: { includeArchived: true }, sort: 'title' }),
  'sermons:list topic + testament': (svc) => Q.listSermons(svc, { filters: { topic: 'Grace', testament: 'NT' } }),
  'sermons:detail': (svc) => Q.getSermonDetail(svc, Q.listSermons(svc)[0].id),
  'series:list': (svc) => Q.listSeries(svc),
  'locations:list': (svc) => Q.listLocations(svc),
  'stats:overview': (svc) => Q.overviewStats(svc),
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
    console.error('usage: node tests/acceptance/phase1.js <copy of sermon_index.db>');
    process.exit(2);
  }

  // First calls, each on a fresh connection: nothing prepared, no parser yet
  const cold = {};
  for (const [name, fn] of Object.entries(CALLS)) {
    const fresh = await openQuietly(dbPath);
    cold[name] = elapsed(() => fn(fresh));
    fresh.close();
  }

  const svc = await openQuietly(dbPath);
  const schema = svc.getSchemaStatus();
  console.log(`Database ${dbPath}: schema v${schema.version}, `
    + `${svc.queryOne('SELECT COUNT(*) AS n FROM sermons').n} sermons\n`);

  const passage = (q) => Q.scripturePassage(svc, { q });
  const titles = (hits, n = 8) => hits.slice(0, n).map((h) => `${h.title} [${h.role}]`).join('; ');

  // Scripture
  const rom830 = passage('Rom 8:30');
  item('"Rom 8:30" finds the overlapping sermons (expected 7: the plan\'s 6 + one citing Romans 1-11)',
    rom830.total === 7, `${rom830.total}: ${titles(rom830.hits)}`);
  const jn317 = passage('Jn 3:17');
  item('"Jn 3:17" finds 6', jn317.total === 6, `${jn317.total}: ${titles(jn317.hits)}`);
  const jn31 = passage('John 3:1');
  const oneJohn = jn31.hits.filter((h) => h.matches.some((m) => /^1 John/.test(m.ref)));
  item('"John 3:1" does not match 1 John', jn31.refs[0].bookId === 43 && oneJohn.length === 0,
    `${jn31.total} hits, matched refs: ${[...new Set(jn31.hits.flatMap((h) => h.matches.map((m) => m.ref)))].join(', ')}`);
  const rom8 = passage('Romans 8');
  const distinct = new Set(rom8.hits.map((h) => h.id)).size === rom8.total;
  const mainFirst = rom8.hits.every((h, i) => i === 0 || ROLE_WEIGHT[rom8.hits[i - 1].role] >= ROLE_WEIGHT[h.role]);
  item('"Romans 8" returns 52 distinct sermons (51 + "Romans 1-11"), main texts first',
    rom8.total === 52 && distinct && mainFirst,
    `${rom8.total} hits, distinct=${distinct}, main-first=${mainFirst}, byRole=${JSON.stringify(rom8.byRole)}; top: ${titles(rom8.hits, 4)}`);

  // Full text
  for (const q of ['forgivness', 'prodigal son', 'faith works']) {
    const { text } = Q.searchUnified(svc, { q, limit: 5 });
    const ranked = text.hits.every((h, i) => i === 0 || text.hits[i - 1].score <= h.score);
    const snippets = text.hits.every((h) => h.snippet.includes('<mark>'));
    item(`FTS "${q}" returns ranked hits with snippets`, text.total > 0 && ranked && snippets,
      `${text.total} hits (mode ${text.mode}); top: ${text.hits.slice(0, 3).map((h) => `${h.title} (${h.score.toFixed(2)}, in ${h.matchedIn.join('/')})`).join('; ')}`
      + `\n      snippet: ${text.hits[0] ? text.hits[0].snippet.slice(0, 160) : '-'}`);
  }

  // Book stats
  const books = Q.bookStats(svc);
  const psalms = books.filter((b) => /^psalm/i.test(b.name));
  item('Book stats: 66 books, canonical ids, Psalms merged',
    books.length === 66 && books.every((b, i) => b.id === i + 1) && psalms.length === 1 && psalms[0].name === 'Psalms',
    `${books.length} books; Psalms ${psalms.map((b) => `${b.name}=${b.sermonCount}/${b.mainCount}`).join(', ')}; `
    + `${books.filter((b) => b.sermonCount > 0).length} cited, ${books.filter((b) => b.mainCount > 0).length} with a main text`);

  // Count == click, default filters and with archived included
  const queries = ['rom 8 suffering', 'Romans 8', 'grace', 'forgivness', 'prodigal son', 'faith works', 'John 3:16 love'];
  for (const filters of [{}, { includeArchived: true }]) {
    const t = performance.now();
    const { checks, mismatches } = checkCountsMatchClicks(Q, svc, { filters, queries });
    item(`Every count equals what its click returns (${JSON.stringify(filters)})`, mismatches.length === 0,
      `${checks} counts checked in ${Math.round(performance.now() - t)} ms${mismatches.length ? `; ${mismatches.slice(0, 5).join('; ')}` : ''}`);
  }

  // Unified search
  const unified = Q.searchUnified(svc, { q: 'rom 8 suffering', limit: 5 });
  item('searchUnified("rom 8 suffering"): Romans 8 passage narrowed by "suffering", text hits, chips, facets',
    unified.passage && unified.passage.display === 'Romans 8' && unified.passage.textFilter === 'suffering'
      && unified.passage.total > 0 && unified.passage.total < unified.passage.passageTotal && unified.text.total > 0,
    `passage ${unified.passage.display}: ${unified.passage.total} of ${unified.passage.passageTotal} also match "suffering" `
    + `(${titles(unified.passage.hits, 4)})\n      text: ${unified.text.total} hits for "suffering" (${unified.text.hits.slice(0, 3).map((h) => h.title).join('; ')})`
    + `\n      topics: ${unified.entities.topics.map((t) => `${t.name} ${t.count}`).join(', ')}; series: ${unified.entities.series.map((s) => s.name).join(', ') || '-'}`
    + `\n      facets (${unified.facets.source}): years ${unified.facets.years.map((f) => `${f.value}:${f.count}`).join(' ')}; `
    + `locations ${unified.facets.locations.map((f) => `${f.value}:${f.count}`).join(', ')}; books ${unified.facets.books.length}`);

  // Timings
  console.log('\nTimings in ms (first call on a fresh connection / median / max of 20 warm; budget 100):');
  let slowest = 0;
  for (const [name, fn] of Object.entries(CALLS)) {
    const samples = Array.from({ length: 20 }, () => elapsed(() => fn(svc))).sort((a, b) => a - b);
    const [median, max] = [samples[10], samples[19]];
    slowest = Math.max(slowest, cold[name], max);
    console.log(`  ${name.padEnd(36)} ${cold[name].toFixed(1).padStart(6)} ${median.toFixed(1).padStart(6)} ${max.toFixed(1).padStart(6)}`);
  }
  item('Every call well under 100 ms', slowest < 100, `slowest single call ${slowest.toFixed(1)} ms`);

  svc.close();
  console.log(failed ? `\n${failed} item(s) FAILED` : '\nAll items pass');
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
