'use strict';

// What the acceptance scripts for managed libraries share: PASS/FAIL items,
// comparing folders, and a migration run the way the app runs it.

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
const { findPython } = require(path.join(ROOT, 'tests/js/helpers/python_db.js'));

const say = console.log;
console.log = (...args) => (String(args[0]).startsWith('[db]') ? undefined : say(...args));

let failed = 0;
const failures = () => failed;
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

/** The indexer as the app starts it, without an API key */
const indexer = () => {
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  delete env.ANTHROPIC_API_KEY;
  return { command: findPython(), args: [INDEXER], env };
};
const index = (root, options = {}) => runIndexer(indexer(), { sermonFolder: root, databaseLocation: path.join(root, 'sermon_index.db'), ...options },
  { signal: new AbortController().signal });

/** A migration of an indexed library. claude: the runs that would have called it; opened(): the new library, once it is open */
function migrationOf(database, folder, work) {
  const claude = [];
  let opened = null;
  const migration = createMigration({
    configDir: path.join(work, 'config'),
    lock: createLibraryLock(),
    current: () => ({ folder, database, old: true }),
    runIndexer: (options, hooks) => {
      if (hooks.claude || options.enableClaudeIntegration) claude.push(options);
      return runIndexer(indexer(), options, hooks);
    },
    openLibrary: async (to) => { opened = to; },
  });
  const step = async (start) => {
    await start;
    await migration.idle();
    const { failure } = migration.status();
    if (failure) throw new Error(failure);
  };
  return { migration, step, claude, opened: () => opened };
}

module.exports = { ROOT, APP, DatabaseService, say, item, failures, hash, contents, sameContents, sermonsOf, index, migrationOf };
