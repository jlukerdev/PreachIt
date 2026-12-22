#!/usr/bin/env node
'use strict';

// Managed library acceptance: a real library, reorganized and then worked in.
//
//   node tests/acceptance/managed.js <copy of sermon_index.db> <copy of the sermon folder> [--keep <empty folder>]
//
// Copies the library into the managed structure, then files sermons from the
// Inbox, takes one back, adds an extra file, moves and renames, and indexes
// again, with no Claude calls. Then what can go wrong around it: the app
// killed halfway through a move, a document open in Word, very long names,
// and the same library on two computers. Runs in a temporary folder (or the
// one given with --keep, to look at afterwards). Prints each item with
// PASS/FAIL; exits 1 if any item fails.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { APP, DatabaseService, say, item, failures, contents, sameContents, index, migrationOf } = require('./helpers.js');
const { findPython } = require('../js/helpers/python_db.js');
const { createLibrary } = require(path.join(APP, 'src/main/library'));
const { createLibraryLock } = require(path.join(APP, 'src/main/library/lock.js'));
const { createInbox } = require(path.join(APP, 'src/main/library/inbox.js'));
const { createRefile } = require(path.join(APP, 'src/main/library/refile.js'));

/** The library as one computer has it open */
async function computer(root, configDir) {
  fs.mkdirSync(configDir, { recursive: true });
  const svc = new DatabaseService(path.join(root, 'sermon_index.db'), root);
  await svc.open();
  const library = createLibrary({ database: svc, lock: createLibraryLock(), configDir, report: () => {} });
  const one = (sql, ...values) => svc.queryOne(sql, values);
  return {
    svc, library, one,
    inbox: createInbox({ database: svc, library }),
    refile: createRefile({ database: svc, library }),
    sermon: (id) => one('SELECT * FROM v_sermons WHERE id = ?', id),
    close: () => svc.close(),
  };
}

function makeDocument(file, line) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const made = spawnSync(findPython(), ['-c', 'import sys, docx\nd = docx.Document()\nd.add_paragraph(sys.argv[2])\nd.save(sys.argv[1])', file, line], { encoding: 'utf8' });
  if (made.status !== 0) throw new Error(made.stderr);
}

const message = (promise) => promise.then(() => null, (error) => error.message);
const NOTHING = ['new', 'updated', 'missing', 'needsChoice', 'outside', 'errors'];

/** Run as a child: file the first Inbox entry, and be killed once its document has been moved */
async function killedWhileFiling(root, configDir, request) {
  const { inbox } = await computer(root, configDir);
  const { rename } = fs.promises;
  fs.promises.rename = async (from, to) => {
    await rename.call(fs.promises, from, to);
    if (String(to).endsWith('.docx')) process.kill(process.pid, 'SIGKILL');
  };
  await inbox.file(JSON.parse(request));
}

async function work(database, folder, root, dir) {
  const old = contents(folder);
  const { migration, step, claude } = migrationOf(database, folder, dir);
  await migration.begin();
  await step(migration.prepare({ claude: false }));
  await migration.plan();
  const { plan } = await migration.setTarget(root);
  await step(migration.copy(plan.signature));
  item('The library is reorganized', migration.status().step === 'done', `${plan.totals.sermons} sermons, ${plan.totals.series} series, ${plan.totals.extras} extra files`);

  const at = (...parts) => path.join(root, ...parts);
  const there = (relative) => fs.existsSync(at(relative));
  const mine = path.join(dir, 'computer-1');
  let app = await computer(root, mine);
  const count = () => app.one('SELECT COUNT(*) AS n FROM sermons').n;
  const total = count();

  // ----- filing
  makeDocument(at('Inbox/A Test of Filing.docx'), 'A test of filing, about grace');
  fs.writeFileSync(path.join(dir, 'Handout.pdf'), 'a handout');
  const beforeFiling = contents(root);
  const request = { id: 'Inbox/A Test of Filing.docx', title: 'A Test of Filing', date: '2031-03-02', location: 'Here', series: null, part: null };
  const { entries } = await app.inbox.list();
  item('A new document waits in the Inbox', entries.some((e) => e.id === request.id), `${entries.length} waiting`);
  let filed = await app.inbox.file(request);
  item('It is filed under its year', there('2031/A Test of Filing.docx') && !there(request.id) && count() === total + 1, filed.document);
  await app.inbox.undo(filed.undoId);
  const files = (map) => new Map([...map].filter(([file]) => !file.startsWith('sermon_index.db') && !file.startsWith('.preachit')));
  item('Undo puts everything back', sameContents(files(beforeFiling), files(contents(root))) && count() === total && !there('2031'));
  filed = await app.inbox.file(request);

  const undated = (await app.inbox.list()).entries.find((e) => app.one('SELECT 1 AS known FROM sermons WHERE filepath = ? OR filepath LIKE ?', e.id, `${e.id}/%`));
  if (undated) {
    const before = app.one('SELECT id, title, summary FROM v_sermons WHERE filepath = ? OR filepath LIKE ?', undated.id, `${undated.id}/%`);
    const again = await app.inbox.file({ id: undated.id, title: before.title, date: '2019-06-02', location: '', series: null, part: null });
    const now = app.sermon(again.sermonId);
    item('A sermon that came without a year is filed, and keeps what is known about it', now.id === before.id && now.summary === before.summary && there(now.filepath), `${undated.id} → ${now.filepath}`);
  }

  // ----- setting aside
  fs.writeFileSync(at('Inbox/Handwritten.pdf'), 'a scan');
  makeDocument(at('Inbox/Letter.docx'), 'Not a sermon');
  const letter = await app.inbox.setAside('Inbox/Letter.docx');
  await app.inbox.setAside('Inbox/Handwritten.pdf');
  await app.inbox.undo(letter.undoId);
  const back = there('Inbox/Letter.docx');
  await app.inbox.setAside('Inbox/Letter.docx');
  item('What isn’t a sermon is set aside, and can be taken back', back && there('Set Aside/Letter.docx') && there('Set Aside/Handwritten.pdf') && !there('Inbox/Letter.docx') && count() === total + 1);

  // ----- extras, moving, renaming
  const added = await app.refile.add(filed.sermonId, [path.join(dir, 'Handout.pdf')]);
  item('An extra file gives the sermon its own folder', there('2031/A Test of Filing/Handout.pdf') && there(added.document) && fs.existsSync(path.join(dir, 'Handout.pdf')), added.document);
  const series = app.one(`SELECT series.id, series.name, series.folder_path AS folder, COUNT(*) AS n FROM series JOIN sermons ON series_id = series.id
    GROUP BY series.id ORDER BY n DESC LIMIT 1`);
  const moved = await app.refile.move({ id: filed.sermonId, title: 'Moved', date: '2030-01-06', series: { id: series.id }, part: null });
  item('A sermon moves into a series with its extras', there(moved.document) && there(`${path.posix.dirname(moved.document)}/Handout.pdf`) && !there('2031'), moved.document);
  await app.refile.renameSeries(series.id, `${series.name} Renamed`);
  const members = app.svc.queryAll('SELECT filepath FROM sermons WHERE series_id = ?', [series.id]);
  item('A renamed series takes every document along', !there(series.folder) && members.length === series.n + 1 && members.every((m) => there(m.filepath)), `${members.length} sermons in “${series.name} Renamed”`);

  const known = JSON.stringify(app.svc.queryAll('SELECT id, title, preached_date, preached_location, filepath, archived FROM v_sermons ORDER BY id'));
  app.close();
  const first = await index(root);
  const second = await index(root);
  app = await computer(root, mine);
  item('Indexing reads only what was filed, and changes nothing the user sees', first.new === 0 && !first.outside && first.missing === 0 && first.errors === 0
    && known === JSON.stringify(app.svc.queryAll('SELECT id, title, preached_date, preached_location, filepath, archived FROM v_sermons ORDER BY id')), JSON.stringify(first));
  item('The next run finds nothing to do', NOTHING.every((k) => !second[k]), JSON.stringify(second));
  app.close();
  // It makes every row again, with new ids, and with Claude off its analysis
  // can't be made again: what is the user's is compared, by document
  const kept = (c) => ['SELECT filepath, archived, (SELECT folder_path FROM series WHERE id = series_id) AS series FROM sermons ORDER BY filepath',
    'SELECT filepath, field, value FROM sermon_overrides JOIN sermons ON id = sermon_id ORDER BY filepath, field'].map((sql) => JSON.stringify(c.svc.queryAll(sql)));
  app = await computer(root, mine);
  const [places, edits] = kept(app);
  app.close();
  const again = await index(root, { reindex: true });
  app = await computer(root, mine);
  const [placesNow, editsNow] = kept(app);
  item('A full re-index keeps every sermon, its place, archived flag and edits', places === placesNow && edits === editsNow, JSON.stringify(again));

  // ----- the app killed halfway through
  makeDocument(at('Inbox/Interrupted.docx'), 'This one is interrupted');
  const interrupted = { ...request, id: 'Inbox/Interrupted.docx', title: 'Interrupted' };
  app.close();
  const child = spawnSync(process.execPath, [__filename, '--killed', root, mine, JSON.stringify(interrupted)], { encoding: 'utf8' });
  const halfway = !there(interrupted.id) && there('2031/Interrupted.docx');
  app = await computer(root, mine);
  const left = await app.library.settle();
  item('Killed halfway through filing: the next start puts the document back', (child.signal === 'SIGKILL' || child.status !== 0) && halfway && !left.length
    && there(interrupted.id) && !there('2031') && !app.one("SELECT 1 AS n FROM sermons WHERE filename = 'Interrupted.docx'"), `ended by ${child.signal ?? child.status}`);

  // ----- open in Word
  const lockFile = at('Inbox/~$terrupted.docx');
  fs.writeFileSync(lockFile, 'someone');
  const refused = await message(app.inbox.file(interrupted));
  fs.rmSync(lockFile);
  item('A document open in Word isn’t moved, and the reason is given', /open/.test(refused ?? '') && there(interrupted.id), refused);

  // ----- long names
  const long = 'Grace upon grace for every long day '.repeat(9).trim();
  const lengthy = await app.inbox.file({ ...interrupted, title: long });
  const full = at(...lengthy.document.split('/'));
  item('A very long title gets a name every system can open', fs.existsSync(full) && path.basename(full).length < 255 && full.length < Math.max(260, root.length + 60)
    && app.sermon(lengthy.sermonId).title === long, `${full.length} characters`);

  // ----- the same library on another computer, whose copy of the database arrives by syncing
  const other = await computer(root, path.join(dir, 'computer-2'));
  await other.refile.move({ id: lengthy.sermonId, title: 'From the other computer', date: '2032-02-01', series: null, part: null });
  other.close();
  fs.copyFileSync(at('sermon_index.db'), at('synced.db'));
  fs.renameSync(at('synced.db'), at('sermon_index.db'));
  await app.svc.refreshIfReplaced();
  item('What another computer did is seen once it has synced', app.sermon(lengthy.sermonId).title === 'From the other computer');
  const after = await app.refile.move({ id: lengthy.sermonId, title: 'And from this one', date: '2032-02-01', series: null, part: null });
  item('...and this one goes on from there', there(after.document) && app.sermon(lengthy.sermonId).filepath === after.document, after.document);
  const missing = app.svc.queryAll('SELECT filepath FROM sermons').filter((s) => !there(s.filepath));
  const { integrity_check: health } = app.one('PRAGMA integrity_check');
  item('Every sermon’s document is there, and the database is sound', !missing.length && health === 'ok', missing.map((m) => m.filepath).join(', '));
  app.close();
  item('The old folder is exactly as it was', sameContents(old, contents(folder)), `${old.size} files compared`);
  item('Claude was never called', claude.length === 0);
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--killed') return killedWhileFiling(...args.slice(1));
  const keep = args.indexOf('--keep');
  const kept = keep < 0 ? null : path.resolve(args.splice(keep, 2)[1]);
  if (args.length !== 2) {
    say('usage: node tests/acceptance/managed.js <copy of sermon_index.db> <copy of the sermon folder> [--keep <empty folder>]');
    process.exit(2);
  }
  const [database, folder] = args.map((a) => path.resolve(a));
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-managed-')));
  const root = kept ?? path.join(dir, 'New Library');
  fs.mkdirSync(root, { recursive: true });
  try {
    await work(database, folder, root, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  say(failures() ? `\n${failures()} item(s) failed` : '\nAll items passed');
  process.exit(failures() ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
