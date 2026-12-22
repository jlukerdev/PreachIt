'use strict';

// src/main/library: changing files in a managed library. Whatever fails, and
// wherever the app is stopped, every file ends up whole, in one place, and
// where the database says it is.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP = path.resolve(__dirname, '../../src/Application/App/electron');

let Database = null;
let DatabaseService = null;
let L = null;
let skip = false;
try {
  Database = require(path.join(APP, 'node_modules/better-sqlite3'));
  new Database(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
  L = {
    ...require(path.join(APP, 'src/main/library/file-ops.js')),
    ...require(path.join(APP, 'src/main/library/journal.js')),
    ...require(path.join(APP, 'src/main/library/backups.js')),
    ...require(path.join(APP, 'src/main/library/lock.js')),
    ...require(path.join(APP, 'src/main/library')),
  };
} catch (error) {
  skip = `better-sqlite3 unavailable under this Node: ${error.message.split('\n')[0]}`;
}

const log = console.log;
async function quiet(fn) {
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
  }
}

/** A small managed library with one sermon in the inbox, in a folder with an extra */
async function library(t, { layout = 'managed' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-files-'));
  const root = path.join(dir, 'Library');
  const file = path.join(root, 'sermon_index.db');
  const write = (relative, text = relative) => {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), text);
  };
  write('Inbox/new/draft.docx', 'the sermon');
  write('Inbox/new/Slides.pptx', 'the slides');
  write('Inbox/new/.DS_Store', '');
  write('2024/Old.docx', 'old');
  const db = new Database(file);
  db.exec(`CREATE TABLE index_metadata (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE sermons (id INTEGER PRIMARY KEY, filepath TEXT)`);
  db.prepare('INSERT INTO index_metadata VALUES (?, ?)').run('library_layout', JSON.stringify({ version: 1, mode: layout }));
  db.prepare('INSERT INTO sermons (filepath) VALUES (?)').run('Inbox/new/draft.docx');
  db.close();
  const svc = new DatabaseService(file, root);
  await quiet(() => svc.open());
  t.after(() => {
    svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  /** The user's files: path -> contents (folders end in "/") */
  const tree = () => {
    const found = {};
    const walk = (folder) => {
      for (const e of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
        const relative = folder ? `${folder}/${e.name}` : e.name;
        if (e.name === '.preachit' || e.name === '.DS_Store' || relative.startsWith('sermon_index.db')) continue;
        if (e.isSymbolicLink()) {
          found[relative] = null;
        } else if (e.isDirectory()) {
          found[`${relative}/`] = null;
          walk(relative);
        } else {
          found[relative] = fs.readFileSync(path.join(root, relative), 'utf8');
        }
      }
    };
    walk('');
    return found;
  };
  const inApp = (folder) => {
    const at = path.join(root, '.preachit', folder);
    return fs.existsSync(at) ? fs.readdirSync(at) : [];
  };
  const files = L.createFileOps(root);
  return { dir, root, file, svc, write, tree, inApp, files, stored: () => svc.queryOne('SELECT filepath FROM sermons WHERE id = 1').filepath };
}

const FILED = '2025/Series/Hope/Grace/Grace.docx';
/** Every kind of step: new folders, moves, a copy from outside, an emptied folder */
function filing(lib) {
  const source = path.join(lib.dir, 'Handout.pdf');
  fs.writeFileSync(source, 'the handout');
  return {
    kind: 'file',
    steps: [
      { op: 'move', from: 'Inbox/new/draft.docx', to: FILED },
      { op: 'move', from: 'Inbox/new/Slides.pptx', to: '2025/Series/Hope/Grace/Slides.pptx' },
      { op: 'copy', source, to: '2025/Series/Hope/Grace/Handout.pdf' },
      { op: 'removeFolder', path: 'Inbox/new' },
    ],
    write: (svc) => svc.run('UPDATE sermons SET filepath = ? WHERE id = 1', [FILED]),
  };
}
const AFTER = {
  '2024/': null, '2024/Old.docx': 'old', '2025/': null, '2025/Series/': null, '2025/Series/Hope/': null,
  '2025/Series/Hope/Grace/': null, [FILED]: 'the sermon', '2025/Series/Hope/Grace/Slides.pptx': 'the slides',
  '2025/Series/Hope/Grace/Handout.pdf': 'the handout', 'Inbox/': null,
};
const STEPS = 8; // 4 folders, 2 moves, 1 copy, 1 emptied folder

const journal = (lib, { files = lib.files, database = lib.svc, computer = 'me', report } = {}) => L.createJournal({ files, database, computer, report });

test('an operation changes the files and the database, and leaves no journal', { skip }, async (t) => {
  const lib = await library(t);
  const result = await journal(lib).run({ ...filing(lib), write: (svc) => (filing(lib).write(svc), 'written') });
  assert.equal(result, 'written');
  assert.deepEqual(lib.tree(), AFTER);
  assert.equal(lib.stored(), FILED);
  assert.deepEqual([lib.inApp('journal'), lib.inApp('tmp')], [[], []]);
});

test('a failure at any step, or in the database, puts everything back', { skip }, async (t) => {
  for (let failAt = 0; failAt <= STEPS; failAt += 1) {
    const lib = await library(t);
    const before = lib.tree();
    let step = 0;
    const files = { ...lib.files, apply: (...args) => {
      if (step === failAt) throw new Error('no luck');
      step += 1;
      return lib.files.apply(...args);
    } };
    const operation = filing(lib);
    if (failAt === STEPS) {
      const { write } = operation;
      operation.write = (svc) => { write(svc); throw new Error('no luck'); };
    }
    await assert.rejects(journal(lib, { files }).run(operation), /no luck/);
    assert.equal(step, failAt);
    assert.deepEqual(lib.tree(), before, `step ${failAt}`);
    assert.equal(lib.stored(), 'Inbox/new/draft.docx');
    assert.deepEqual(lib.inApp('journal'), []);
  }
});

test('stopped at any point, the next start finishes or reverses it', { skip }, async (t) => {
  // STEPS: in the transaction; STEPS + 1: after it, before the journal is removed
  for (let stopAt = 0; stopAt <= STEPS + 1; stopAt += 1) {
    const lib = await library(t);
    const before = lib.tree();
    let step = 0;
    let dead = false;
    const stop = () => { dead = true; throw new Error('stopped'); };
    const alive = (fn) => (...args) => (dead ? stop() : fn(...args));
    const files = Object.fromEntries(Object.entries(lib.files).map(([k, fn]) => [k, typeof fn === 'function' ? alive(fn) : fn]));
    files.apply = alive((...args) => {
      if (step === stopAt) stop();
      step += 1;
      return lib.files.apply(...args);
    });
    const database = {
      queryOne: alive((...args) => lib.svc.queryOne(...args)),
      run: (...args) => lib.svc.run(...args),
      transaction: (fn) => {
        lib.svc.transaction(() => { fn(); if (stopAt === STEPS) stop(); });
        stop();
      },
    };
    await assert.rejects(journal(lib, { files, database }).run(filing(lib)), /stopped/);
    assert.equal(lib.inApp('journal').length, 1);
    if (stopAt === 6) lib.write(`.preachit/tmp/${lib.inApp('journal')[0].replace('.me.json', '')}-6`, 'half a cop');

    const result = await journal(lib).recover();
    assert.deepEqual(result, { settled: 1, problems: [], pending: false });
    const finished = stopAt > STEPS;
    assert.deepEqual(lib.tree(), finished ? AFTER : before, `stopped at ${stopAt}`);
    assert.equal(lib.stored(), finished ? FILED : 'Inbox/new/draft.docx');
    assert.deepEqual([lib.inApp('journal'), lib.inApp('tmp')], [[], []]);
  }
});

/** An operation stopped after its files were moved, before the database changed */
async function interrupted(lib, computer = 'me') {
  const database = { ...lib.svc, queryOne: () => { throw new Error('gone'); }, transaction: () => { throw new Error('gone'); } };
  // Its first look at the journals doesn't read the database
  await assert.rejects(journal(lib, { database, computer }).run(filing(lib)), /gone/);
}

test('another computer\'s unfinished operation is left alone', { skip }, async (t) => {
  const lib = await library(t);
  await interrupted(lib, 'theirs');
  const during = lib.tree();
  assert.deepEqual(await journal(lib).recover(), { settled: 0, problems: [], pending: false });
  assert.deepEqual(lib.tree(), during);
  assert.equal(lib.inApp('journal').length, 1);
});

test('what can\'t be put back is reported once, kept as a record, and doesn\'t stop the rest', { skip }, async (t) => {
  const lib = await library(t);
  await interrupted(lib);
  lib.write('Inbox/new/draft.docx', 'another one');
  const reported = [];
  const result = await journal(lib, { report: (p) => reported.push(...p) }).recover();
  assert.deepEqual(reported, result.problems);
  assert.equal(result.pending, false);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /couldn’t be put back/);
  assert.equal(lib.tree()['Inbox/new/draft.docx'], 'another one');
  assert.equal(lib.tree()[FILED], 'the sermon');
  assert.equal(lib.tree()['Inbox/new/Slides.pptx'], 'the slides');
  assert.match(lib.inApp('journal')[0], /unresolved/);
  assert.deepEqual(await journal(lib).recover(), { settled: 0, problems: [], pending: false });
});

test('a file that has come under the old name in another case is a conflict, not something to wait for', { skip }, async (t) => {
  const lib = await library(t);
  await interrupted(lib);
  lib.write('Inbox/new/DRAFT.docx', 'another one');
  const result = await journal(lib).recover();
  assert.equal(result.pending, false);
  assert.match(result.problems[0], /couldn’t be put back as/);
  assert.equal(lib.tree()[FILED], 'the sermon');
});

test('when it can\'t be told whether a file was moved, it is reported', { skip }, async (t) => {
  const lib = await library(t);
  await interrupted(lib);
  // Both replaced by a sync client: neither is the file that was recorded
  lib.write('Inbox/new/draft.docx', 'synced');
  lib.write('spare', 'the sermon');
  fs.renameSync(path.join(lib.root, 'spare'), path.join(lib.root, FILED));
  assert.match((await journal(lib).recover()).problems[0], /couldn’t be put back/);
});

test('a journal that can\'t be read blocks the next operation; a damaged one is reported and set aside', { skip }, async (t) => {
  const lib = await library(t);
  lib.write('.preachit/journal/1.me.json/x', ''); // reading a folder fails
  assert.equal((await journal(lib).recover()).pending, true);
  await assert.rejects(journal(lib).run({ kind: 'x', steps: [] }), /can’t be read just now/);
  fs.rmSync(path.join(lib.root, '.preachit/journal/1.me.json'), { recursive: true });
  lib.write('.preachit/journal/1.me.json', '{"id":');
  const reported = [];
  const result = await journal(lib, { report: (p) => reported.push(...p) }).recover();
  assert.equal(result.pending, false);
  assert.match(reported[0], /damaged/);
  assert.deepEqual(lib.inApp('journal'), ['1.me.unresolved.json']);
});

test('while a file can\'t be put back yet, nothing else is started', { skip }, async (t) => {
  const lib = await library(t);
  await interrupted(lib);
  const files = { ...lib.files, reverse: async (step) => {
    if (step.op === 'move') throw new L.FileError('busy', 'It is open.');
    return lib.files.reverse(step);
  } };
  const blocked = await journal(lib, { files }).recover();
  assert.equal(blocked.pending, true);
  await assert.rejects(journal(lib, { files }).run({ kind: 'x', steps: [{ op: 'folder', path: '2030' }] }), /It is open/);
  assert.equal(lib.tree()['2030/'], undefined);
  assert.equal((await journal(lib).recover()).pending, false);
  assert.equal(lib.tree()['Inbox/new/draft.docx'], 'the sermon');
});

test('refused before anything is done: taken, open, missing, leaving the library', { skip }, async (t) => {
  const lib = await library(t);
  const outside = path.join(lib.dir, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'x.docx'), 'x');
  lib.write('2024/My Open One.docx');
  lib.write('2024/~$ Open One.docx');
  lib.write('2024/Cafe\u0301.docx');
  let links = true;
  try {
    fs.symlinkSync(outside, path.join(lib.root, 'Link'), 'junction');
  } catch {
    links = false;
  }
  const before = lib.tree;
  const kept = JSON.stringify(before());
  const cases = [
    [{ op: 'move', from: 'Inbox/new/draft.docx', to: '2024/Old.docx' }, /already exists/],
    [{ op: 'move', from: 'Inbox/new/draft.docx', to: '2024/OLD.docx' }, /already exists/],
    [{ op: 'move', from: 'Inbox/new/draft.docx', to: '2024/CAFÉ.docx' }, /already exists/],
    [{ op: 'copy', from: 'Inbox/new/draft.docx', to: '2024/Old.docx' }, /already exists/],
    [{ op: 'move', from: 'Inbox/new/draft.docx', to: '2024/Old.docx/x.docx' }, /not a folder/],
    [{ op: 'move', from: '2024/My Open One.docx', to: '2025/a.docx' }, /open in another program/],
    [{ op: 'move', from: '2024', to: '2023' }, /open in another program/],
    [{ op: 'move', from: 'Inbox/gone.docx', to: '2025/a.docx' }, /isn’t there/],
    [{ op: 'move', from: 'Inbox/new', to: 'Inbox/new/deeper' }, /into itself/],
    [{ op: 'move', from: 'Inbox/new/draft.docx', to: '../a.docx' }, /Not a path/],
    [{ op: 'move', from: '../outside/x.docx', to: '2025/a.docx' }, /Not a path/],
    [{ op: 'move', from: 'Inbox/new/draft.docx', to: '/tmp/a.docx' }, /Not a path/],
    [{ op: 'move', from: 'Inbox/new/draft.docx', to: '.preachit/a.docx' }, /belongs to Preach It/],
    [{ op: 'move', from: 'sermon_index.db', to: '2025/a.db' }, /belongs to Preach It/],
    ...(links ? [
      [{ op: 'move', from: 'Inbox/new/draft.docx', to: 'Link/a.docx' }, /is a link/],
      [{ op: 'move', from: 'Link/x.docx', to: '2025/a.docx' }, /is a link/],
    ] : []),
  ];
  for (const [step, message] of cases) {
    // A good step beside the refused one isn't done either
    const good = { op: 'move', from: 'Inbox/new/Slides.pptx', to: '2026/Slides.pptx' };
    await assert.rejects(journal(lib).run({ kind: 'x', steps: [good, step] }), message, JSON.stringify(step));
    assert.equal(JSON.stringify(before()), kept);
  }
  await assert.rejects(journal(lib).run({ kind: 'x', steps: [
    { op: 'move', from: 'Inbox/new/draft.docx', to: '2025/a.docx' }, { op: 'move', from: '2024/Old.docx', to: '2025/A.docx' },
  ] }), /Two files/);
  assert.deepEqual(lib.inApp('journal'), []);
});

test('a file renamed only in case, and undone', { skip }, async (t) => {
  const lib = await library(t);
  const steps = [{ op: 'move', from: '2024/Old.docx', to: '2024/OLD.docx' }];
  await assert.rejects(journal(lib).run({ kind: 'x', steps, write: () => { throw new Error('no'); } }), /no/);
  assert.deepEqual(fs.readdirSync(path.join(lib.root, '2024')), ['Old.docx']);
  await journal(lib).run({ kind: 'x', steps });
  assert.deepEqual(fs.readdirSync(path.join(lib.root, '2024')), ['OLD.docx']);
});

test('a copy that doesn\'t match its original isn\'t kept; a good one keeps its time and can be edited', { skip }, async (t) => {
  const lib = await library(t);
  const source = path.join(lib.dir, 'a.pdf');
  fs.writeFileSync(source, 'one');
  const [folder, step] = await lib.files.prepare([{ op: 'copy', source, to: '2025/a.pdf' }]);
  await lib.files.apply(folder);
  fs.writeFileSync(source, 'two');
  await assert.rejects(lib.files.apply(step, 't'), /doesn’t match/);
  assert.equal(lib.tree()['2025/a.pdf'], undefined);
  assert.deepEqual(lib.inApp('tmp'), []);

  fs.utimesSync(source, new Date(2020, 1, 1), new Date(2020, 1, 1));
  fs.chmodSync(source, 0o444);
  await journal(lib).run({ kind: 'x', steps: [{ op: 'copy', source, to: '2025/a.pdf' }] });
  const copied = fs.statSync(path.join(lib.root, '2025/a.pdf'));
  assert.equal(Math.round(copied.mtimeMs), new Date(2020, 1, 1).getTime()); // (the same microsecond, not nanosecond)
  assert.ok(copied.mode & 0o200);
});

test('a file chosen from a folder the app can\'t list is copied', { skip: skip || process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const lib = await library(t);
  const folder = path.join(lib.dir, 'Downloads');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.pdf'), 'a');
  fs.chmodSync(folder, 0o300);
  try {
    await journal(lib).run({ kind: 'x', steps: [{ op: 'copy', source: path.join(folder, 'a.pdf'), to: '2025/a.pdf' }] });
  } finally {
    fs.chmodSync(folder, 0o700);
  }
  assert.equal(lib.tree()['2025/a.pdf'], 'a');
});

test('an emptied folder that can\'t be removed doesn\'t undo the filing', { skip }, async (t) => {
  const lib = await library(t);
  const { rmdir } = fs.promises;
  fs.promises.rmdir = async () => { throw Object.assign(new Error('in use'), { code: 'EBUSY' }); };
  const { error } = console;
  console.error = () => {};
  try {
    await journal(lib).run(filing(lib));
  } finally {
    fs.promises.rmdir = rmdir;
    console.error = error;
  }
  assert.deepEqual(lib.tree(), { ...AFTER, 'Inbox/new/': null });
});

test('a folder with something still in it is left', { skip }, async (t) => {
  const lib = await library(t);
  await journal(lib).run({ kind: 'x', steps: [
    { op: 'move', from: 'Inbox/new/draft.docx', to: '2025/a.docx' }, { op: 'removeFolder', path: 'Inbox/new' }] });
  assert.equal(lib.tree()['Inbox/new/Slides.pptx'], 'the slides');
});

test('a missing library folder is never made', { skip }, async (t) => {
  const lib = await library(t);
  const files = L.createFileOps(path.join(lib.dir, 'Not synced'));
  await assert.rejects(files.appFolder('journal'), /isn’t there/);
  assert.equal(fs.existsSync(path.join(lib.dir, 'Not synced')), false);
});

// ---- Backups, and the library as main uses it

function app(lib, clock = { now: new Date(2026, 0, 5, 9, 0, 0) }) {
  const lock = L.createLibraryLock();
  return { clock, lock, library: L.createLibrary({ database: lib.svc, lock, configDir: path.join(lib.dir, 'config'), now: () => clock.now }) };
}
/** Change the database, at the clock's time as far as its file says */
function edit(lib, clock, filepath) {
  lib.svc.run('UPDATE sermons SET filepath = ? WHERE id = 1', [filepath]);
  const later = new Date(Date.now() + 60000 + (clock.now - new Date(2026, 0, 5)));
  fs.utimesSync(lib.file, later, later);
}
const reasons = async (library) => (await library.listBackups()).backups.map((b) => b.reason);

test('a daily backup: once a day, and only when something changed', { skip }, async (t) => {
  const lib = await library(t);
  const { library: it, clock } = app(lib);
  assert.match(await it.backupIfDue(), /^sermon_index-20260105-090000-daily\.db$/);
  edit(lib, clock, 'a');
  assert.equal(await it.backupIfDue(), null); // one today already
  clock.now = new Date(2026, 0, 6, 9, 0, 0);
  assert.match(await it.backupIfDue(), /20260106/);
  const { backups } = await it.listBackups();
  const newest = path.join(lib.root, '.preachit/backups', backups[0].id);
  fs.utimesSync(newest, fs.statSync(lib.file).mtime, fs.statSync(lib.file).mtime);
  clock.now = new Date(2026, 0, 7, 9, 0, 0);
  assert.equal(await it.backupIfDue(), null); // unchanged
  assert.equal(backups[0].createdAt, new Date(2026, 0, 6, 9, 0, 0).toISOString());
});

test('the last 10 are kept, and a run that changes every sermon has one first', { skip }, async (t) => {
  const lib = await library(t);
  const { library: it, clock } = app(lib);
  await it.beforeIndexing({ databaseLocation: lib.file });
  assert.deepEqual(await reasons(it), []);
  for (let n = 0; n < 12; n += 1) await it.beforeIndexing({ databaseLocation: lib.file, reindex: true }); // the same second
  assert.equal((await reasons(it)).length, L.KEEP);
  clock.now = new Date(2026, 0, 6);
  await it.beforeIndexing({ databaseLocation: lib.file, reapplyLayout: true });
  assert.deepEqual([(await reasons(it))[0], (await reasons(it)).length], ['update', L.KEEP]);
  // Another database isn't this library's to back up
  await it.beforeIndexing({ databaseLocation: path.join(lib.dir, 'other.db'), reindex: true });
  assert.equal((await reasons(it))[0], 'update');
});

test('restore: the backup takes the database\'s place, which is backed up first', { skip }, async (t) => {
  const lib = await library(t);
  const { library: it, clock, lock } = app(lib);
  const id = await it.backupIfDue();
  edit(lib, clock, 'later');
  clock.now = new Date(2026, 0, 6);
  assert.deepEqual(await quiet(() => it.restoreBackup(id)), []);
  assert.equal(lib.stored(), 'Inbox/new/draft.docx');
  assert.deepEqual(await reasons(it), ['restore', 'daily']);
  assert.equal(lock.holder(), null);
  // ...and back again
  const undo = (await it.listBackups()).backups[0].id;
  await quiet(() => it.restoreBackup(undo));
  assert.equal(lib.stored(), 'later');
  await assert.rejects(it.restoreBackup('../../sermon_index.db'), /isn’t there/);
  assert.equal(fs.existsSync(`${lib.file}.restoring`), false);
});

test('restore when the database is damaged, with an operation it couldn\'t settle', { skip }, async (t) => {
  const lib = await library(t);
  const { library: it } = app(lib);
  const id = await it.backupIfDue();
  const computer = L.computerId(path.join(lib.dir, 'config'));
  await interrupted(lib, computer);
  lib.svc.close();
  fs.writeFileSync(lib.file, 'not a database at all'.repeat(100));
  assert.match((await it.settle())[0], /can’t be settled/);
  assert.deepEqual(await quiet(() => it.restoreBackup(id)), []);
  assert.equal(lib.stored(), 'Inbox/new/draft.docx');
  assert.equal(lib.tree()['Inbox/new/draft.docx'], 'the sermon');
  assert.ok(lib.inApp('backups').some((n) => n.endsWith('-damaged.db')));
  assert.deepEqual(await reasons(it), ['daily']);
});

test('restore with no connection to a healthy database: it is backed up like any other', { skip }, async (t) => {
  const lib = await library(t);
  const { library: it, clock } = app(lib);
  const id = await it.backupIfDue();
  edit(lib, clock, 'later');
  lib.svc.close();
  await quiet(() => it.restoreBackup(id));
  assert.deepEqual(await reasons(it), ['restore', 'daily']);
  assert.equal(lib.stored(), 'Inbox/new/draft.docx');
});

test('another library\'s database, open with this folder: nothing is written', { skip }, async (t) => {
  const lib = await library(t);
  const other = path.join(lib.dir, 'Other');
  fs.mkdirSync(path.join(other, '.preachit'), { recursive: true });
  lib.svc.setRootFolder(other);
  const { library: it } = app(lib);
  assert.equal(await it.backupIfDue(), null);
  assert.deepEqual(await it.settle(), []);
  assert.deepEqual(fs.readdirSync(path.join(other, '.preachit')), []);
});

test('a damaged backup is refused and the library stays as it is', { skip }, async (t) => {
  const lib = await library(t);
  const { library: it } = app(lib);
  const id = await it.backupIfDue();
  fs.writeFileSync(path.join(lib.root, '.preachit/backups', id), 'rubbish');
  await assert.rejects(it.restoreBackup(id), /can’t be used/);
  assert.equal(lib.stored(), 'Inbox/new/draft.docx');
});

test('one at a time: file operations, restores and the indexer', { skip }, async (t) => {
  const lib = await library(t);
  const { library: it, lock } = app(lib);
  const release = lock.acquire('indexer');
  await assert.rejects(it.runOperation(filing(lib)), /indexer is running/);
  await assert.rejects(it.restoreBackup('x'), /indexer is running/);
  assert.deepEqual(await it.settle(), []);
  release();
  const running = it.runOperation({ ...filing(lib), bulk: true });
  assert.match(lock.busy(), /moving files/);
  assert.throws(() => lock.acquire('indexer'), /moving files/);
  const idle = lock.idle();
  await running;
  await idle;
  assert.equal(lock.busy(), null);
  assert.deepEqual(lib.tree(), AFTER);
  assert.deepEqual(await reasons(it), ['files']);
});

test('a library in another layout is never written to', { skip }, async (t) => {
  const lib = await library(t, { layout: 'markers' });
  const { library: it } = app(lib);
  assert.deepEqual(await it.settle(), []);
  assert.equal(await it.backupIfDue(), null);
  await it.beforeIndexing({ databaseLocation: lib.file, reindex: true });
  assert.deepEqual(await it.listBackups(), { available: false, backups: [] });
  await assert.rejects(it.runOperation(filing(lib)), /isn’t one whose files/);
  assert.equal(fs.existsSync(path.join(lib.root, '.preachit')), false);
});
