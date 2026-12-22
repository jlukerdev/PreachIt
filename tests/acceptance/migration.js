#!/usr/bin/env node
'use strict';

// Migration acceptance: a real library copied into the managed structure.
//
//   node tests/acceptance/migration.js <copy of sermon_index.db> <sermon folder> [--keep <empty folder>]
//
// Goes through the steps the app goes through, with no Claude calls, into a
// temporary folder (or the one given with --keep, to look at afterwards).
// The sermon folder is only read, and so is the database: every file's
// contents are compared before and after. Prints each item with PASS/FAIL;
// exits 1 if any item fails.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const APP = path.join(ROOT, 'src/Application/App/electron');
const INDEXER = path.join(ROOT, 'src/Application/Indexer/sermon_indexer.py');
const DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
const { createLibraryLock } = require(path.join(APP, 'src/main/library/lock.js'));
const { createMigration } = require(path.join(APP, 'src/main/migration'));
const { runIndexer } = require(path.join(APP, 'src/main/migration/run-indexer.js'));
const { compareWithIndex } = require(path.join(APP, 'src/main/library-scan.js'));
const { findPython } = require(path.join(ROOT, 'tests/js/helpers/python_db.js'));

const say = console.log;
console.log = (...args) => (String(args[0]).startsWith('[db]') ? undefined : say(...args));

let failed = 0;
function item(name, ok, detail) {
  if (!ok) failed += 1;
  say(`${ok ? 'PASS ' : 'FAIL '} ${name}${detail ? `\n      ${detail}` : ''}`);
}

const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
/** Every file in a folder, hidden ones too: path -> contents and time */
function contents(folder) {
  const found = new Map();
  for (const entry of fs.readdirSync(folder, { withFileTypes: true, recursive: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isFile()) found.set(path.relative(folder, file), `${hash(file)} ${fs.statSync(file).mtimeMs}`);
  }
  return found;
}
const sameContents = (a, b) => a.size === b.size && [...a].every(([file, value]) => b.get(file) === value);

const SHOWN = `SELECT v.id, v.title, v.summary, v.preached_date, v.preached_location, v.archived, v.file_hash,
  (SELECT group_concat(topic_id || source, ',') FROM (SELECT * FROM sermon_topics WHERE sermon_id = v.id ORDER BY topic_id)) AS topics,
  (SELECT group_concat(raw || role, ',') FROM (SELECT * FROM scripture_refs WHERE sermon_id = v.id ORDER BY id)) AS refs
  FROM v_sermons v ORDER BY v.id`;
async function sermonsOf(file, root) {
  const svc = new DatabaseService(file, root);
  await svc.open();
  try {
    return { svc, rows: svc.queryAll(SHOWN), all: svc.queryAll('SELECT * FROM v_sermons') };
  } finally {
    svc.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--keep');
  const kept = at < 0 ? null : path.resolve(args.splice(at, 2)[1]);
  if (args.length !== 2) {
    say('usage: node tests/acceptance/migration.js <copy of sermon_index.db> <sermon folder> [--keep <empty folder>]');
    process.exit(2);
  }
  const [database, folder] = args.map((a) => path.resolve(a));
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-migration-')));
  const target = kept ?? path.join(work, 'New Library');
  fs.mkdirSync(target, { recursive: true });
  const python = findPython();
  const claude = [];
  let opened = null;
  const migration = createMigration({
    configDir: path.join(work, 'config'),
    lock: createLibraryLock(),
    current: () => ({ folder, database, old: true }),
    runIndexer: (options, hooks) => {
      if (hooks.claude || options.enableClaudeIntegration) claude.push(options);
      const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
      delete env.ANTHROPIC_API_KEY;
      return runIndexer({ command: python, args: [INDEXER], env }, options, hooks);
    },
    openLibrary: async (to) => { opened = to; },
  });
  const step = async (start) => {
    await start;
    await migration.idle();
    const { failure } = migration.status();
    if (failure) throw new Error(failure);
  };

  try {
    const before = contents(folder);
    const databaseBefore = hash(database);
    say(`${folder}: ${before.size} files`);

    const began = await migration.begin();
    say(`${began.counts.sermons} sermons in the database, ${began.counts.toRead} documents to read\n`);
    await step(migration.prepare({ claude: false }));
    let plan = await migration.plan();
    const undated = plan.sermons.filter((s) => !s.date);
    item('Every sermon has a place', plan.sermons.length + plan.leftSermons.length >= began.counts.sermons,
      `${plan.totals.sermons} sermons, ${plan.totals.series} series, ${plan.totals.inbox} to the Inbox, ${plan.totals.extras} extra files, ${plan.totals.left} files left behind`);
    item('Undated sermons go to their series, or the Inbox', undated.every((s) => s.reason !== 'year' || s.year),
      undated.map((s) => `${s.path} → ${s.to}`).join('\n      '));
    say(`      identical: ${plan.duplicates.map((g) => g.map((s) => s.path).join(' = ')).join('; ') || 'none'}`);

    // Decide something of each kind
    const suggested = Object.fromEntries(plan.files.filter((f) => f.suggestion).map((f) => [f.path, f.suggestion]));
    const [twins] = plan.duplicates;
    const dropped = twins ? twins.find((s) => s.archived) ?? twins[1] : null;
    plan = await migration.decide({ files: suggested, ...(dropped ? { sermons: { [dropped.path]: { leave: true } } } : {}) });
    item('Suggested files are taken along', Object.keys(suggested).every((f) => plan.files.find((e) => e.path === f)?.to || dropped),
      `${Object.keys(suggested).length} suggested, ${plan.totals.extras} extra files now`);
    if (dropped) item('One of two identical sermons is left behind', plan.leftSermons.some((s) => s.id === dropped.id), dropped.path);

    ({ plan } = await migration.setTarget(target));
    await step(migration.copy(plan.signature));
    const { report } = migration.status();
    item('The new library is opened, once checked', opened === target && migration.status().step === 'done', target);

    const old = await sermonsOf(database, folder);
    const now = await sermonsOf(path.join(target, 'sermon_index.db'), target);
    const left = new Set(report.leftSermons.map((s) => s.id));
    const expected = old.rows.filter((r) => !left.has(r.id));
    const text = (row) => JSON.stringify(row, (key, value) => (value === '' ? null : value));
    const byId = new Map(now.rows.map((r) => [r.id, r]));
    const differ = began.counts.toRead ? [] : expected.filter((r) => text(r) !== text(byId.get(r.id)));
    item('Every sermon keeps its title, summary, date, place, topics, references and archived flag',
      differ.length === 0 && now.rows.length >= expected.length, `${now.rows.length} sermons${differ.length ? `; differ: ${differ.slice(0, 3).map((r) => r.title).join(', ')}` : ''}`);
    item('Every sermon’s document is there', now.all.every((r) => fs.existsSync(path.join(target, r.filepath))));

    const changes = await compareWithIndex(target, now.all, (stored) => path.join(target, stored), { claude: true, layout: { version: 1, mode: 'managed' } });
    const waiting = { new: changes.newCount, changed: changes.changedCount, missing: changes.missingCount, choice: changes.needsChoiceCount, outside: changes.outsideCount, replaced: changes.replacedCount };
    item('The next index run finds nothing to do', Object.values(waiting).every((n) => n === 0), JSON.stringify(waiting));
    const summary = await runIndexer({ command: python, args: [INDEXER], env: { ...process.env, ANTHROPIC_API_KEY: '' } },
      { sermonFolder: target, databaseLocation: path.join(target, 'sermon_index.db') }, { signal: new AbortController().signal });
    const after = await sermonsOf(path.join(target, 'sermon_index.db'), target);
    item('...and does nothing', !summary.new && !summary.updated && JSON.stringify(after.rows) === JSON.stringify(now.rows), JSON.stringify(summary));

    item('The old folder is exactly as it was', sameContents(before, contents(folder)), `${before.size} files compared`);
    item('The old database is exactly as it was', hash(database) === databaseBefore);
    item('Claude was never called', claude.length === 0);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  say(failed ? `\n${failed} item(s) failed` : '\nAll items passed');
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
