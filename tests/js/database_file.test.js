'use strict';

// DatabaseService when a sync client (OneDrive) replaces the database file
// with a new one while it is open: the old connection would read the old file
// and every write would fail with SQLITE_READONLY_DBMOVED ("attempt to write
// a readonly database"). It reconnects instead.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP = path.resolve(__dirname, '../../src/Application/App/electron');

let Database = null;
let DatabaseService = null;
let skip = false;
try {
  Database = require(path.join(APP, 'node_modules/better-sqlite3'));
  new Database(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
} catch (error) {
  skip = `better-sqlite3 unavailable under this Node: ${error.message.split('\n')[0]}`;
}

function library() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-dbfile-'));
  const file = path.join(dir, 'sermon_index.db');
  const db = new Database(file);
  db.exec('CREATE TABLE notes (text TEXT)');
  db.close();
  // What a sync client does: write a new file and rename it over the old one
  const replace = (change) => {
    const copy = `${file}.sync`;
    fs.copyFileSync(file, copy);
    if (change) {
      const other = new Database(copy);
      other.prepare('INSERT INTO notes VALUES (?)').run(change);
      other.close();
    }
    fs.renameSync(copy, file);
  };
  return { file, replace, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function quietOpen(file) {
  const svc = new DatabaseService(file, path.dirname(file));
  const log = console.log;
  console.log = () => {};
  try {
    await svc.open();
  } finally {
    console.log = log;
  }
  return svc;
}

// Windows refuses to replace a file that is open, so it can't happen there
const cannot = () => skip || (process.platform === 'win32' && 'Windows doesn’t let an open file be replaced');

const quietly = (fn) => {
  const log = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
  }
};

test('a write after the file was replaced reconnects and succeeds (transaction and run)', { skip: cannot() }, async () => {
  const lib = library();
  const svc = await quietOpen(lib.file);
  try {
    svc.transaction(() => svc.run('INSERT INTO notes VALUES (?)', ['before']));
    lib.replace();
    quietly(() => svc.transaction(() => svc.run('INSERT INTO notes VALUES (?)', ['after, in a transaction'])));
    lib.replace();
    quietly(() => svc.run('INSERT INTO notes VALUES (?)', ['after, on its own']));
    const check = new Database(lib.file, { readonly: true });
    assert.deepEqual(check.prepare('SELECT text FROM notes').all().map((r) => r.text),
      ['before', 'after, in a transaction', 'after, on its own']);
    check.close();
  } finally {
    svc.close();
    lib.cleanup();
  }
});

test('refreshIfReplaced: reads see the new file; nothing happens while it is unchanged or missing', { skip: cannot() }, async () => {
  const lib = library();
  const svc = await quietOpen(lib.file);
  try {
    assert.equal(svc.refreshIfReplaced(), false);
    lib.replace('from another computer');
    // Still on the old file until checked
    assert.equal(svc.queryOne('SELECT COUNT(*) AS n FROM notes').n, 0);
    assert.equal(quietly(() => svc.refreshIfReplaced()), true);
    assert.equal(svc.queryOne('SELECT text FROM notes').text, 'from another computer');
    assert.equal(svc.refreshIfReplaced(), false);
    // Gone for a moment mid-swap: keep the connection
    fs.renameSync(lib.file, `${lib.file}.away`);
    assert.equal(svc.refreshIfReplaced(), false);
    assert.ok(svc.isConnected());
    fs.renameSync(`${lib.file}.away`, lib.file);
  } finally {
    svc.close();
    lib.cleanup();
  }
});
