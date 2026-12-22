'use strict';

// src/main/library/folder.js and status(): what a chosen folder is, making a
// library in an empty one, and a library that isn't (all) there. Nothing may
// make a second library where one may only not have synced yet.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { INDEXER_DIR, buildDatabase, findPython } = require('./helpers/python_db.js');

const APP = path.resolve(__dirname, '../../src/Application/App/electron');
const MANAGED = { version: 1, mode: 'managed' };

/** As main's makeLibraryDatabase(): the indexer makes it */
const makeDatabase = async (file, libraryLayout = MANAGED) => {
  const options = { databaseLocation: file, migrateOnly: true, createDatabase: true, libraryLayout };
  const result = spawnSync(findPython(), ['sermon_indexer.py', JSON.stringify(options)], {
    cwd: INDEXER_DIR, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (result.status !== 0) throw new Error(result.stdout + result.stderr);
};

let F = null;
let DatabaseService = null;
let createLibrary = null;
let createLibraryLock = null;
let Database = null;
let skip = false;
let built = { cleanup() {} };
try {
  Database = require(path.join(APP, 'node_modules/better-sqlite3'));
  new Database(':memory:').close();
  F = require(path.join(APP, 'src/main/library/folder.js'));
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
  ({ createLibrary } = require(path.join(APP, 'src/main/library')));
  ({ createLibraryLock } = require(path.join(APP, 'src/main/library/lock.js')));
  built = buildDatabase(['-c', 'import sys, sqlite3, migrations; migrations.run_migrations(sqlite3.connect(sys.argv[1]), None)']);
  if (built.reason) skip = built.reason;
} catch (error) {
  skip = `better-sqlite3 unavailable under this Node: ${error.message.split('\n')[0]}`;
}
test.after(() => built.cleanup());

const log = console.log;
async function quiet(fn) {
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
  }
}

function folder(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-folder-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (relative, text = '') => {
    fs.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
    fs.writeFileSync(path.join(dir, relative), text);
  };
  /** A library database in a folder, with a stored layout (undefined: none) */
  const database = (relative, layout) => {
    fs.mkdirSync(path.join(dir, relative), { recursive: true });
    const file = path.join(dir, relative, 'sermon_index.db');
    fs.copyFileSync(built.dbPath, file);
    if (layout !== undefined) {
      const db = new Database(file);
      db.prepare("INSERT OR REPLACE INTO index_metadata (key, value) VALUES ('library_layout', ?)").run(JSON.stringify(layout));
      db.close();
    }
    return file;
  };
  return { dir, at: (relative) => path.join(dir, relative), write, database, kind: async (relative, options) => (await F.inspectLibraryFolder(path.join(dir, relative), options)).kind };
}

test('what a chosen folder is', { skip }, async (t) => {
  const { dir, at, write, database, kind } = folder(t);
  fs.mkdirSync(at('Empty'));
  assert.equal(await kind('Empty'), 'empty');
  write('Seen/.DS_Store');
  write('Seen/desktop.ini');
  assert.equal(await kind('Seen'), 'empty'); // only what the system leaves in a folder
  write('Sermons/2024/Grace.docx');
  assert.equal(await kind('Sermons'), 'other');
  assert.equal(await kind('Nowhere'), 'missing');
  assert.equal(await kind('Seen/.DS_Store'), 'missing');

  database('Managed', MANAGED);
  assert.deepEqual(await F.inspectLibraryFolder(at('Managed')), { kind: 'library', folder: at('Managed'), sermons: 0 });
  database('Old');
  assert.equal(await kind('Old'), 'old-library');
  database('Levels', { version: 1, mode: 'levels', levels: ['year'] });
  assert.equal(await kind('Levels'), 'old-library');
  database('Later', { version: 2, mode: 'cloud' });
  assert.equal(await kind('Later'), 'unusable');
  write('Broken/sermon_index.db', 'not sqlite at all, just text that is long enough to have a header');
  assert.equal(await kind('Broken'), 'unusable');

  // Synced in part: never taken for an empty folder
  fs.mkdirSync(at('Partly/Inbox'), { recursive: true });
  assert.equal(await kind('Partly'), 'incomplete');
  fs.mkdirSync(at('Hidden/.preachit'), { recursive: true });
  assert.equal(await kind('Hidden'), 'incomplete');

  write('Cloud/.sermon_index.db.icloud');
  assert.equal(await kind('Cloud'), 'incomplete');
  write('Downloading/.Grace.docx.icloud');
  assert.equal(await kind('Downloading'), 'other');

  // Inside a library, or in the folder of the open one, whose database is elsewhere
  fs.mkdirSync(at('Managed/2025/New'), { recursive: true });
  assert.deepEqual(await F.inspectLibraryFolder(at('Managed/2025/New')), { kind: 'inside', folder: at('Managed/2025/New'), parent: at('Managed') });
  fs.mkdirSync(at('Sermons/New'));
  assert.equal(await kind('Sermons/New'), 'empty');
  assert.equal(await kind('Sermons/New', { current: at('Sermons') }), 'inside');
  assert.equal(await kind('Empty', { current: at('Empty') }), 'incomplete'); // the open library's folder, emptied: still syncing
  // An older library's database can be kept anywhere: the folders beside it are free
  fs.mkdirSync(at('Old/New'));
  assert.equal(await kind('Old/New'), 'empty');
  assert.equal(await kind('Empty', { current: path.join(dir, 'Gone') }), 'empty');
});

test('a library whose last write was cut off can still be opened', { skip }, async (t) => {
  const { at, database, kind } = folder(t);
  const file = database('Live', MANAGED);
  const db = new Database(file);
  db.pragma('cache_size = 1'); // so the open transaction reaches the file
  db.exec('BEGIN IMMEDIATE; CREATE TABLE filler (x)');
  const insert = db.prepare('INSERT INTO filler VALUES (zeroblob(3000))');
  for (let n = 0; n < 200; n += 1) insert.run();
  fs.mkdirSync(at('Cut'));
  for (const suffix of ['', '-journal']) fs.copyFileSync(file + suffix, at(`Cut/sermon_index.db${suffix}`));
  db.exec('ROLLBACK');
  db.close();
  assert.equal(DatabaseService.inspect(at('Cut/sermon_index.db')).valid, false);
  assert.equal(await kind('Cut'), 'library');
  assert.ok(fs.existsSync(at('Cut/sermon_index.db-journal'))); // looking changes nothing
});

test('a new library: its database and Inbox, and it opens by its folder', { skip }, async (t) => {
  const { at, kind } = folder(t);
  fs.mkdirSync(at('New'));
  await F.createLibraryIn(at('New'), { makeDatabase });
  assert.deepEqual(fs.readdirSync(at('New')).sort(), ['Inbox', 'sermon_index.db']);
  assert.equal(await kind('New'), 'library');
  // Moved, as on another computer
  fs.renameSync(at('New'), at('Elsewhere'));
  assert.equal(await kind('Elsewhere'), 'library');
  await assert.rejects(F.createLibraryIn(at('Elsewhere'), { makeDatabase }), /empty folder/);
});

test('a library that can’t be made leaves the folder empty; one that syncs in meanwhile is left alone', { skip }, async (t) => {
  const { at, write, kind } = folder(t);
  fs.mkdirSync(at('New'));
  await assert.rejects(F.createLibraryIn(at('New'), { makeDatabase: async () => { throw new Error('no Python'); } }), /no Python/);
  await assert.rejects(F.createLibraryIn(at('New'), { makeDatabase: async (file) => fs.writeFileSync(file, 'half') }), /couldn’t be made/);
  await assert.rejects(F.createLibraryIn(at('New'), { makeDatabase: (file) => makeDatabase(file, { version: 1, mode: 'markers' }) }), /couldn’t be made/);
  assert.equal(await kind('New'), 'empty');
  assert.deepEqual(fs.readdirSync(at('New')), []);

  await assert.rejects(F.createLibraryIn(at('New'), {
    makeDatabase: async (file) => {
      await makeDatabase(file);
      write('New/sermon_index.db', 'the one from the other computer');
    },
  }), /isn’t empty any more/);
  assert.equal(fs.readFileSync(at('New/sermon_index.db'), 'utf8'), 'the one from the other computer');
});

test('status and the Inbox: what is missing is said, and only the Inbox is made again', { skip }, async (t) => {
  const { dir, at, write, database } = folder(t);
  const file = database('Library', MANAGED);
  const svc = new DatabaseService(file, at('Library'));
  t.after(() => svc.close());
  const lock = createLibraryLock();
  const library = createLibrary({ database: svc, lock, configDir: at('config') });
  const status = (ownDatabase = false) => {
    const { kind, problem } = library.status({ ownDatabase });
    return [kind, problem];
  };
  // Not open: as the settings say, and nothing is made
  assert.deepEqual(status(), ['managed', null]);
  assert.deepEqual(status(true), ['old', null]);
  assert.equal(await library.ensureInbox(), false);

  await quiet(() => svc.open());
  const release = lock.acquire('files');
  assert.equal(await library.ensureInbox(), false); // files are being moved
  release();
  assert.equal(await library.ensureInbox(), true);
  assert.equal(await library.ensureInbox(), false);
  fs.renameSync(at('Library/Inbox'), at('Library/inbox-old'));
  fs.renameSync(at('Library/inbox-old'), at('Library/INBOX')); // another case is the same folder
  assert.equal(await library.ensureInbox(), false);
  fs.rmdirSync(at('Library/INBOX'));
  write('Library/Inbox', 'a file');
  await assert.rejects(library.ensureInbox(), /is a file/);
  fs.rmSync(at('Library/Inbox'));

  // The database, then the folder, go: neither is made again, nor an Inbox
  svc.close();
  fs.renameSync(file, at('kept.db'));
  assert.deepEqual(status(), ['managed', 'database-missing']);
  assert.equal(await library.ensureInbox(), false);
  fs.renameSync(at('Library'), at('Away'));
  assert.deepEqual(status(), ['managed', 'folder-missing']);
  assert.equal(await library.ensureInbox(), false);
  assert.equal(fs.existsSync(at('Library')), false);

  // An older library: its database is elsewhere, and it gets no Inbox
  fs.mkdirSync(at('Sermons'));
  const old = new DatabaseService(database('data'), at('Sermons'));
  t.after(() => old.close());
  await quiet(() => old.open());
  const oldLibrary = createLibrary({ database: old, lock, configDir: at('config') });
  assert.deepEqual([oldLibrary.status({ ownDatabase: true }).kind, await oldLibrary.ensureInbox()], ['old', false]);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'Sermons')), []);

  const none = createLibrary({ database: new DatabaseService(), lock, configDir: at('config') });
  assert.deepEqual(none.status({ ownDatabase: false }), { kind: 'none', folder: null, problem: null });
});

test('a managed library takes no other layout, even with no sermons', { skip }, async (t) => {
  const { database, at } = folder(t);
  const { saveLibraryLayout } = require(path.join(APP, 'src/main/db/queries/layout.js'));
  const svc = new DatabaseService(database('Library', MANAGED), at('Library'));
  t.after(() => svc.close());
  await quiet(() => svc.open());
  assert.throws(() => saveLibraryLayout(svc, { version: 1, mode: 'markers' }), /can’t be changed/);
  assert.equal(saveLibraryLayout(svc, MANAGED).mode, 'managed');
});
