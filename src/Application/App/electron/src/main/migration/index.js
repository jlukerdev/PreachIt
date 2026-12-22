'use strict';

/**
 * Bringing an old library, or a folder of sermons, into the managed structure
 * by copying it into a new folder. The old library is never changed: its
 * database is copied to the config folder (which isn't synced) and brought up
 * to date there, the plan (plan.js) is made and decided on, the files are
 * copied (copy.js), and the changed database (database.js) goes into the new
 * folder last, once everything has been checked. So the new folder is a whole
 * library or none.
 *
 * It is kept in <config folder>/migration/state.json at every step, and can
 * be left and come back to. step:
 * - 'layout': a folder that was never indexed; how is it organized?
 * - 'prepare': ready to read the documents that aren't in the database yet,
 * - 'review': the plan can be looked at and decided on,
 * - 'copy': files are being copied, or were when it was stopped,
 * - 'done': the new library is open (report).
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const DatabaseService = require('../../utils/databaseService');
const { getStoredLayout, saveLayout } = require('../db/layout-store');
const { suggestLayout } = require('../db/queries/layout');
const layoutRules = require('../library-layout');
const { compareWithIndex } = require('../library-scan');
const { inspectLibraryFolder, isInside, realPath } = require('../library/folder');
const { hashFile } = require('../library/file-ops');
const { checkDatabase } = require('../library/backups');
const { DATABASE_NAME } = require('../library/paths');
const { listFiles, listSermons, hashUnindexed, hasDocuments } = require('./scan');
const { buildPlan } = require('./plan');
const { applyPlan, check, details } = require('./database');
const copying = require('./copy');

const VERSION = 1;
const STOPPED = 'Stopped';
const MAX_NAME = 200;
const NO_DECISIONS = () => ({ sermons: {}, series: {}, files: {} });

/** A database as it is now, whole, in a new file */
async function copyDatabase(from, to) {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  const temporary = `${to}.tmp`;
  await fsp.rm(temporary, { force: true });
  const db = new Database(from, { readonly: true, fileMustExist: true, timeout: 5000 });
  try {
    await db.backup(temporary, { progress: () => 0x7fffffff });
  } finally {
    db.close();
  }
  checkDatabase(temporary);
  await fsp.rename(temporary, to);
}

/** Check what the renderer sent as a decision about one thing; null takes it back */
function checkDecision(kind, value) {
  if (value === null) return null;
  const bad = () => new Error('Not a decision Preach It knows');
  if (typeof value !== 'object' || Array.isArray(value)) throw bad();
  const year = (v) => v === null || (Number.isInteger(v) && layoutRules.YEAR_FOLDER.test(String(v)));
  const string = (v) => typeof v === 'string';
  const allowed = {
    sermons: { year, leave: (v) => typeof v === 'boolean' },
    series: { year, name: (v) => v === null || (string(v) && v.length <= MAX_NAME), standalone: (v) => v === null || typeof v === 'boolean' },
    files: { to: (v) => ['sermon', 'series', 'inbox', 'none'].includes(v), sermon: string, series: string },
  }[kind];
  for (const [key, v] of Object.entries(value)) {
    if (!Object.hasOwn(allowed, key)) throw bad();
    if (!allowed[key](v)) throw new Error(key === 'year' ? 'The year must be from 1900 to 2100' : 'Not a decision Preach It knows');
  }
  return value;
}

/**
 * @param {object} deps
 * @param {string} deps.configDir
 * @param {ReturnType<import('../library/lock').createLibraryLock>} deps.lock
 * @param {() => {folder: string|null, database: string|null, old: boolean}} deps.current the open library
 * @param {(options: object, hooks: {signal: AbortSignal, progress?: Function, claude: boolean}) => Promise<object>} deps.runIndexer
 * @param {(folder: string) => Promise<void>} deps.openLibrary make the new library the open one
 * @param {(status: object) => void} [deps.emit] told of every change
 */
function createMigration({ configDir, lock, current, runIndexer, openLibrary, emit = () => {} }) {
  const work = path.join(configDir, 'migration');
  const stateFile = path.join(work, 'state.json');
  const working = path.join(work, DATABASE_NAME); // brought up to date, in the old structure
  const making = path.join(work, 'making', DATABASE_NAME); // a new one, until it has its tables
  const copied = path.join(work, 'copied.jsonl'); // the files copied so far
  const ready = path.join(work, 'new', DATABASE_NAME); // in the new structure

  let job = null; // {kind: 'index'|'copy', controller, progress, done}
  let failure = null;
  let read = null; // the old library as last read: {files, unreadable, arriving, sermons}

  // ----- state

  let state = null;
  try {
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (saved.version === VERSION) state = saved;
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('[migration] Could not read where it was left:', error.message);
  }

  function save(changes) {
    const next = { ...state, ...changes };
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(next));
    fs.renameSync(`${stateFile}.tmp`, stateFile);
    state = next;
  }

  /** For the interface: null when there is none */
  function status() {
    if (!state) return null;
    const { source, step, layout, counts, prepared, target, report, changed } = state;
    return {
      step, folder: source.folder, indexed: source.indexed, layout, counts, prepared, target, report,
      changed, finished: alreadyFinished(),
      running: job?.kind ?? null, stopping: !!job?.controller.signal.aborted, progress: job?.progress ?? null, failure,
    };
  }
  const tell = () => emit(status());

  function at(...steps) {
    if (!state) throw new Error('There is no library being reorganized');
    if (job) throw new Error('Wait until this step has finished, or stop it first');
    if (!steps.includes(state.step)) throw new Error('This can’t be done at this step');
  }

  /** Do long work, holding the lock, and tell of its progress. Resolves when it has started */
  function run(kind, action) {
    const release = lock.acquire('migrate');
    const controller = new AbortController();
    failure = null;
    let told = 0;
    const progress = (phase) => (done, total, file = null) => {
      if (!job) return;
      job.progress = { phase, done, total, file };
      const time = Date.now();
      if (done < total && time - told < 100) return;
      told = time;
      tell();
    };
    job = { kind, controller, progress: null, done: null };
    job.done = (async () => {
      try {
        await action({ signal: controller.signal, progress });
      } catch (error) {
        if (!controller.signal.aborted) console.error(`[migration] ${kind}:`, error);
        failure = controller.signal.aborted ? STOPPED : error.message;
      } finally {
        job = null;
        release();
        tell();
      }
    })();
    tell();
  }

  async function open(file, root) {
    const svc = new DatabaseService(file, root);
    await svc.open();
    return svc;
  }
  const withDatabase = async (file, root, action) => {
    const svc = await open(file, root);
    try {
      return await action(svc);
    } finally {
      svc.close();
    }
  };

  // ----- 1. the old library

  /** The old library's database as it is, to tell later whether it was changed */
  const fingerprint = (database) => (database ? hashFile(database) : null);

  /** How many sermons Claude has analyzed in the working database that the old one doesn't have: lost when it is copied again */
  function onlyHere() {
    if (!fs.existsSync(working)) return 0;
    const analyzed = (file) => {
      const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 5000 });
      try {
        return db.prepare("SELECT file_hash FROM sermons WHERE COALESCE(file_hash, '') <> ''").pluck().all();
      } finally {
        db.close();
      }
    };
    const there = new Set(analyzed(state.source.database));
    return analyzed(working).filter((hash) => !there.has(hash)).length;
  }

  /**
   * Copy the old database again if it was changed since. Not when that would
   * throw away what Claude analyzed here: the user says (refresh()).
   * @returns {Promise<boolean>} whether it was copied
   */
  async function takeChanges(signal) {
    const { database, indexed, fingerprint: known } = state.source;
    if (!indexed || (await fingerprint(database)) === known) return false;
    const changed = onlyHere();
    if (changed) {
      save({ changed });
      throw new Error('Your library was changed since it was read');
    }
    await takeCopy(signal);
    return true;
  }

  /** After the old library was changed: go on with it as it was read (keep), or read it again */
  async function refresh(keep) {
    at('prepare', 'review');
    if (!state.source.indexed) throw new Error('This can’t be done at this step');
    const release = lock.acquire('migrate');
    try {
      if (keep) save({ changed: null, source: { ...state.source, fingerprint: await fingerprint(state.source.database) } });
      else await takeCopy(new AbortController().signal);
      failure = null;
      read = null;
    } finally {
      release();
      tell();
    }
    return status();
  }

  /** A stored layout that can't be used is replaced, in the copy, by the one its folders suggest: nothing else could repair it */
  async function usableLayout(svc, folder) {
    try {
      getStoredLayout(svc);
    } catch (error) {
      if (!(error instanceof layoutRules.LayoutError)) throw error;
      console.error('[migration] The stored layout is replaced:', error.message);
      saveLayout(svc, (await suggestLayout(folder)).layout);
    }
  }

  /** Copy the old database and count what isn't in it yet: the 'prepare' step */
  async function takeCopy(signal) {
    const { folder, database } = state.source;
    const before = await fingerprint(database);
    await copyDatabase(database, working);
    await fsp.rm(ready, { force: true });
    const info = DatabaseService.inspect(working);
    if (!info.valid) throw new Error(`The library’s database can’t be used: ${info.error}`);
    if (info.newerThanApp) throw new Error('This library was made by a newer version of Preach It. Update the app first');
    if (info.layoutMode === 'managed') throw new Error('This library is in the new structure already');
    if (info.needsUpgrade) await runIndexer({ databaseLocation: working, migrateOnly: true }, { signal, claude: false });
    await withDatabase(working, folder, (svc) => usableLayout(svc, folder));
    const counts = await count();
    save({ source: { ...state.source, fingerprint: before }, counts, changed: null, step: 'prepare' });
  }

  /**
   * What is in the working database, and what a run would do: toRead, the
   * documents that are new or changed; toAnalyze, those and the ones read
   * without Claude before: the calls when it is used. exact: compare every
   * document's contents, as one that changed while Claude was off is only
   * known by them.
   */
  async function count({ layout = state.layout, exact = false } = {}) {
    const { folder, indexed } = state.source;
    if (!fs.existsSync(working)) {
      const documents = await layoutRules.collect(folder, layout);
      return { sermons: 0, toRead: documents.length, toAnalyze: documents.length };
    }
    return withDatabase(working, folder, async (svc) => {
      const rows = svc.queryAll('SELECT filepath, file_hash, last_modified, archived, additional_metadata FROM sermons')
        .map((r) => (exact ? { ...r, last_modified: null } : r));
      const found = await compareWithIndex(folder, rows, (stored) => svc.resolveDocumentPath(stored),
        { claude: true, layout: indexed ? getStoredLayout(svc).layout : layout });
      const toRead = found.newCount + found.changedCount;
      return { sermons: rows.length, toRead, toAnalyze: toRead + found.unanalyzedCount };
    });
  }

  /** Start with the open old library (no folder given), or with a folder the user chose */
  async function begin(folder = null) {
    if (state && state.step !== 'done') throw new Error('Another library is being reorganized. Finish that or cancel it first');
    if (job) throw new Error('Wait until this step has finished, or stop it first');
    const library = current();
    let source;
    if (folder === null || (library.old && library.folder && path.resolve(folder) === path.resolve(library.folder))) {
      if (!library.old || !library.folder || !library.database) throw new Error('There is no older library open');
      if (!fs.existsSync(library.folder)) throw new Error('The sermon folder isn’t there. If it is synced, wait until it has arrived');
      if (!fs.existsSync(library.database)) throw new Error('The library’s database isn’t there. If it is synced, wait until it has arrived');
      source = { folder: library.folder, database: library.database, indexed: true };
    } else {
      const { kind } = await inspectLibraryFolder(folder);
      if (kind === 'old-library') source = { folder, database: path.join(folder, DATABASE_NAME), indexed: true };
      else if (kind === 'other' && (await hasDocuments(folder))) source = { folder, database: null, indexed: false };
      else throw new Error(kind === 'other' ? 'There are no Word documents in this folder' : 'This folder can’t be reorganized');
    }
    const release = lock.acquire('migrate');
    try {
      await fsp.rm(work, { recursive: true, force: true, maxRetries: 3 });
      state = null;
      failure = null;
      read = null;
      state = {
        version: VERSION, id: crypto.randomUUID(), source, step: source.indexed ? 'prepare' : 'layout',
        layout: null, counts: null, prepared: null, decisions: NO_DECISIONS(), target: null, plan: null, report: null,
        changed: null, placing: false,
      };
      // (saved with the counts: if the app is closed before, nothing was started)
      if (source.indexed) await takeCopy(new AbortController().signal);
      else save({});
    } catch (error) {
      await forget();
      throw error;
    } finally {
      release();
      tell();
    }
    return status();
  }

  /** How a folder that was never indexed is organized */
  async function setLayout(layout) {
    at('layout', 'prepare', 'review');
    if (state.source.indexed) throw new Error('This library has a layout already');
    const valid = layoutRules.validate(layout);
    if (valid.mode === 'managed') throw new Error('Choose how the folder is organized now');
    const counts = await count({ layout: valid });
    save({ layout: valid, step: 'prepare', counts });
    tell();
    return status();
  }

  // ----- 2. the working database

  /** Read the documents that aren't in the database, or not as they are now. claude: analyze them too */
  async function prepare({ claude = false } = {}) {
    at('prepare');
    run('index', async ({ signal, progress }) => {
      const { source, layout } = state;
      if (!fs.existsSync(source.folder)) throw new Error('The sermon folder isn’t there. If it is synced, wait until it has arrived');
      const options = { sermonFolder: source.folder, databaseLocation: working };
      const agreed = state.counts.toAnalyze; // what the user saw, before anything is counted again
      await takeChanges(signal);
      if (claude) {
        // (it may have been left at this step for days)
        const now = await count({ exact: true });
        if (now.toAnalyze > agreed) {
          save({ counts: now });
          throw new Error(`There are now ${now.toAnalyze} documents to analyze, not ${agreed}. Start again if that is right`);
        }
      }
      if (!source.indexed) {
        const stored = fs.existsSync(working) ? await withDatabase(working, source.folder, (svc) => (
          { sermons: svc.queryOne('SELECT COUNT(*) AS n FROM sermons').n, ...getStoredLayout(svc) })) : null;
        if (!stored?.sermons) {
          // Made aside, so that one cut short is never taken for the library's
          await fsp.rm(path.dirname(making), { recursive: true, force: true });
          await fsp.mkdir(path.dirname(making), { recursive: true });
          await runIndexer({ databaseLocation: making, migrateOnly: true, createDatabase: true, libraryLayout: layout }, { signal, claude: false });
          signal.throwIfAborted();
          await fsp.rename(making, working);
        } else if (!stored.saved || JSON.stringify(stored.layout) !== JSON.stringify(layout)) {
          // Read under another layout: changed without reading anything again
          await runIndexer({ ...options, reapplyLayout: true, libraryLayout: layout }, { signal, claude: false });
        }
      }
      const summary = await runIndexer({ ...options, enableClaudeIntegration: claude }, { signal, claude, progress: progress('index') });
      signal.throwIfAborted();
      read = null;
      const { new: added = 0, updated = 0, errors = 0 } = summary;
      save({ step: 'review', prepared: { read: added + updated, errors, claude } });
    });
    return status();
  }

  // ----- 3. the plan

  async function readSource() {
    const { folder, database } = state.source;
    if (!fs.existsSync(folder)) throw new Error('The sermon folder isn’t there. If it is synced, wait until it has arrived');
    const found = await listFiles(folder, database);
    const { sermons, dateOrder } = await withDatabase(working, folder, (svc) => (
      { sermons: listSermons(svc), dateOrder: getStoredLayout(svc).layout.filename.date }));
    await hashUnindexed(folder, found.files, sermons);
    return { ...found, sermons, dateOrder };
  }
  const makePlan = () => buildPlan(read, state.decisions, { rootLength: state.target?.length ?? 0, dateOrder: read.dateOrder });
  const shown = () => {
    const { copies, ...plan } = makePlan();
    return { ...plan, decisions: state.decisions, unreadable: read.unreadable, arriving: read.arriving };
  };

  /** The plan as it is now, after reading the old library again */
  async function plan() {
    at('review');
    read = await readSource();
    return shown();
  }

  /** Decide something, or take it back (null): {sermons, series, files} by path. Resolves with the new plan */
  async function decide(changes) {
    at('review');
    const next = structuredClone(state.decisions);
    for (const [kind, entries] of Object.entries(changes ?? {})) {
      if (!Object.hasOwn(next, kind)) throw new Error('Not a decision Preach It knows');
      for (const [key, value] of Object.entries(entries)) {
        const decision = checkDecision(kind, value);
        if (decision === null) delete next[kind][key];
        else next[kind][key] = kind === 'files' ? decision : { ...(Object.hasOwn(next[kind], key) ? next[kind][key] : {}), ...decision };
      }
    }
    read ??= await readSource();
    save({ decisions: next });
    return shown();
  }

  /** Why the new library can't be made in a folder, or null */
  async function targetProblem(target) {
    const { kind } = await inspectLibraryFolder(target, { current: state.source.folder });
    if (kind === 'inside') return 'This folder is inside a library. Choose one outside it';
    if (kind === 'missing') return 'This folder isn’t there';
    if (kind !== 'empty') return 'The new library needs an empty folder, and this one has something in it';
    const [from, to] = [await realPath(state.source.folder), await realPath(target)];
    return from === to || isInside(to, from) || isInside(from, to) ? 'The new library has to be outside the old one' : null;
  }

  /** Choose where the new library goes. Resolves with {plan, space}: the plan fits its paths; space in bytes, null if unknown */
  async function setTarget(target) {
    at('review');
    if (typeof target !== 'string' || !path.isAbsolute(target)) throw new Error('Not a full path');
    const problem = await targetProblem(target);
    if (problem) throw new Error(problem);
    save({ target: path.resolve(target) });
    read ??= await readSource();
    tell();
    return { plan: shown(), space: await freeSpace(target) };
  }

  async function freeSpace(folder) {
    try {
      const { bavail, bsize } = await fsp.statfs(folder);
      return bavail * bsize;
    } catch {
      return null;
    }
  }

  // ----- 4. copying

  /** Copy, check and open. signature: of the plan the user saw */
  async function copy(signature) {
    at('review', 'copy');
    const resuming = state.step === 'copy';
    if (!state.target) throw new Error('Choose a folder for the new library first');
    run('copy', async ({ signal, progress }) => {
      const { source, target, id } = state;
      if (!resuming) {
        progress('check')(0, 0);
        if (await takeChanges(signal)) {
          throw new Error('Your library was changed since it was read, so it has to be read again. What you decided is kept');
        }
        read = await readSource();
        const now = makePlan();
        if (now.signature !== signature) throw new Error('Files in your library changed since you looked at the plan. Look at it again');
        const problem = await targetProblem(target);
        if (problem) throw new Error(problem);
        const space = await freeSpace(target);
        const needed = now.totals.bytes + 2 * fs.statSync(working).size;
        if (space !== null && space < needed * 1.05) throw new Error('There isn’t enough free space for the new library');
        signal.throwIfAborted();
        await fsp.rm(copied, { force: true });
        await copying.start(target, id);
        save({ step: 'copy', placing: false, plan: now, left: { unreadable: read.unreadable, arriving: read.arriving } });
      } else if (!alreadyFinished()) {
        progress('check')(0, 0);
        if (source.indexed && (await fingerprint(source.database)) !== source.fingerprint) {
          throw new Error('Your old library was changed after the copying started. Go back to bring those changes along: what you decided is kept, and the files are copied again');
        }
        const started = await copying.startedBy(target);
        if (started !== id) {
          const problem = await targetProblem(target);
          if (problem) throw new Error(`The new library’s folder isn’t as it was left. ${problem}`);
          await copying.start(target, id);
        }
      }
      if (!alreadyFinished()) {
        const report = progress('copy');
        const { copies } = state.plan;
        await copying.copyFiles({ source: source.folder, target, copies, log: copied, signal, progress: (done, file) => report(done, copies.length, file) });
        progress('check')(0, 0);
        await makeDatabase();
        signal.throwIfAborted();
        // The last thing: with it, the folder is a library
        await fsp.copyFile(ready, path.join(target, `${DATABASE_NAME}.new`));
        checkDatabase(path.join(target, `${DATABASE_NAME}.new`));
        if (fs.existsSync(path.join(target, DATABASE_NAME))) throw new Error('A database has come into the new library’s folder, so nothing was replaced');
        save({ placing: true });
        await fsp.rename(path.join(target, `${DATABASE_NAME}.new`), path.join(target, DATABASE_NAME));
      }
      await copying.finish(target);
      await openLibrary(target);
      const { totals, files, leftSermons } = state.plan;
      save({
        step: 'done', plan: null, decisions: NO_DECISIONS(),
        report: { totals, source: source.folder, target, leftFiles: files.filter((f) => !f.to).map((f) => f.path), leftSermons, ...state.left },
      });
      for (const file of [working, ready]) await fsp.rm(file, { force: true }).catch(() => {});
      read = null;
    });
    return status();
  }

  /**
   * Whether the database was already put in place, so that the new library
   * only has to be opened. It may have been used since, so this doesn't look
   * at what is in it: it is there, and no longer under the name it had before.
   */
  const alreadyFinished = () => state.step === 'copy' && state.placing
    && fs.existsSync(path.join(state.target, DATABASE_NAME)) && !fs.existsSync(path.join(state.target, `${DATABASE_NAME}.new`));

  async function makeDatabase() {
    await copyDatabase(working, ready);
    const problems = await withDatabase(ready, state.target, async (svc) => {
      const before = details(svc);
      applyPlan(svc, state.plan);
      return check(svc, state.plan, before);
    });
    if (!problems.length) return;
    console.error('[migration] The new library isn’t right:', problems);
    const more = problems.length > 3 ? ` (and ${problems.length - 3} more)` : '';
    throw new Error(`The new library didn’t pass its checks, so it isn’t used. ${problems.slice(0, 3).join('. ')}${more}`);
  }

  // ----- leaving, going back

  /** Stop what is running. What was done so far is kept */
  async function stop() {
    if (!job) return status();
    const { done, controller } = job;
    controller.abort(new Error(STOPPED));
    tell();
    await done;
    return status();
  }

  /** Remove what was copied so far; never from a finished library. Resolves with why files had to be left, a message each */
  async function takeBack() {
    if (state.step !== 'copy') return [];
    if (alreadyFinished()) {
      await copying.finish(state.target);
      return [];
    }
    const { target, plan: { copies } } = state;
    if (!fs.existsSync(target)) {
      return fs.existsSync(copied) ? [`The new folder isn’t there now, so what was copied to it couldn’t be removed: ${target}`] : [];
    }
    let owner;
    try {
      owner = await copying.startedBy(target);
    } catch (error) {
      return [`What was copied to ${target} couldn’t be removed. ${error.message}`];
    }
    // With no mark (a synced folder can lose it) the copies are still ours, unless the folder has become a library
    if (owner === null ? fs.existsSync(path.join(target, DATABASE_NAME)) : owner !== state.id) return [];
    await fsp.rm(path.join(target, `${DATABASE_NAME}.new`), { force: true });
    const problems = await copying.removeCopies({ target, copies, log: copied });
    if (problems.length) console.error('[migration] Left in the new folder:', problems);
    return problems;
  }

  /** The step before this one */
  async function back() {
    at('prepare', 'review', 'copy');
    if (alreadyFinished()) throw new Error('The new library is finished. Go on to open it');
    const release = lock.acquire('migrate');
    try {
      let left = [];
      if (state.step === 'copy') {
        const { target } = state;
        left = await takeBack();
        if (left.length) left = [`Some of what was copied is still in ${target}`, ...left.slice(0, 3)];
        save({ step: 'review', plan: null, target: null });
      } else if (state.step === 'review') {
        // (if the old library was changed, reading it again asks what to do)
        const counts = await count();
        save({ step: 'prepare', counts });
      } else if (!state.source.indexed) {
        save({ step: 'layout' });
      }
      failure = left.length ? left.join('. ') : null;
    } finally {
      release();
      tell();
    }
    return status();
  }

  async function forget() {
    state = null;
    read = null;
    failure = null;
    await fsp.rm(work, { recursive: true, force: true, maxRetries: 3 });
  }

  /**
   * Give it up (the copies made so far are removed, but not a finished
   * library), or, when done, put it away. Resolves with {left}: why files in
   * the new folder couldn't be removed.
   */
  async function discard() {
    if (!state) return { left: [] };
    at('layout', 'prepare', 'review', 'copy', 'done');
    const release = lock.acquire('migrate');
    try {
      const left = await takeBack();
      await forget();
      return { left };
    } finally {
      release();
      tell();
    }
  }

  /** Resolves when nothing is running */
  const idle = () => job?.done ?? Promise.resolve();

  return { status, begin, setLayout, refresh, prepare, plan, decide, setTarget, copy, stop, back, discard, idle, isRunning: () => job !== null };
}

module.exports = { createMigration };
