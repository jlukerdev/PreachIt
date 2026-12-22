'use strict';

/**
 * The managed library's files: operations that can be undone (journal.js),
 * database backups (backups.js), and the lock that keeps them and the indexer
 * apart. Does nothing for a library in another layout: that folder is the
 * user's own, and the app never writes to it.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const DatabaseService = require('../../utils/databaseService');
const { getStoredLayout } = require('../db/layout-store');
const { createFileOps, whenFree, APP_FOLDER } = require('./file-ops');
const { createJournal } = require('./journal');
const { createBackups, checkDatabase } = require('./backups');
const folders = require('./folder');

/** This computer's id, made once and kept in the app's own folder (which isn't synced) */
function computerId(configDir) {
  const file = path.join(configDir, 'computer-id');
  try {
    const id = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{16}$/.test(id)) return id;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const id = crypto.randomBytes(8).toString('hex');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(file, id);
  return id;
}

/**
 * @param {object} deps
 * @param {*} deps.database DatabaseService, with the library's folder as its root
 * @param {ReturnType<import('./lock').createLibraryLock>} deps.lock
 * @param {string} deps.configDir
 * @param {(problems: string[]) => void} [deps.report] files the user has to look at (journal.js)
 * @param {() => Date} [deps.now]
 */
function createLibrary({ database, lock, configDir, report, now }) {
  /**
   * The library folder if it is a managed library, else null. Its database is
   * in it: the folder and the database are separate settings, so the open
   * database may be another library's.
   */
  function managedRoot() {
    const root = database.rootFolder;
    if (!root || !database.dbPath || !fs.existsSync(root)) return null;
    if (path.resolve(path.dirname(database.dbPath)) !== path.resolve(root)) return null;
    if (database.isConnected()) {
      try {
        return getStoredLayout(database).layout.mode === 'managed' ? root : null;
      } catch {
        // unreadable: as below
      }
    }
    // A damaged database can't say. Only a managed library has the app's folder
    return fs.existsSync(path.join(root, APP_FOLDER)) ? root : null;
  }

  /**
   * The library as a whole, for the interface. kind: 'managed', 'old' (its
   * files aren't the app's to change) or 'none' (nothing chosen). problem:
   * 'folder-missing' | 'database-missing' | null; either may only not have
   * synced yet, so nothing is made in their place.
   * @param {{ownDatabase: boolean}} options the settings name a database apart from the folder
   */
  function status({ ownDatabase }) {
    const folder = database.rootFolder;
    if (!folder && !database.dbPath) return { kind: 'none', folder: null, problem: null };
    const folderThere = !!folder && fs.existsSync(folder);
    let managed = !ownDatabase;
    if (database.isConnected()) {
      try {
        managed = getStoredLayout(database).layout.mode === 'managed' && path.resolve(path.dirname(database.dbPath)) === path.resolve(folder ?? '');
      } catch {
        // unreadable: as the settings say
      }
    }
    const problem = folder && !folderThere ? 'folder-missing' : !fs.existsSync(database.dbPath) ? 'database-missing' : null;
    return { kind: managed ? 'managed' : 'old', folder, problem };
  }

  /** Make the Inbox again if it has gone from the open library. Whether it did. */
  async function ensureInbox() {
    if (lock.holder() || !database.isConnected() || !fs.existsSync(database.dbPath)) return false;
    const root = managedRoot();
    return root ? folders.ensureInbox(root) : false;
  }

  const journalOf = (root) => createJournal({ files: createFileOps(root), database, computer: computerId(configDir), report });

  // Kept per folder, so backups of one library take turns
  let backupsFor = { root: null, backups: null };
  function backupsOf(root) {
    if (backupsFor.root !== root) {
      backupsFor = { root, backups: createBackups({ folder: () => createFileOps(root).appFolder('backups'), now }) };
    }
    return backupsFor.backups;
  }

  // The other problems have gone to report()
  const stillPending = ({ pending, problems }) => (pending ? problems : []);

  function requireManaged() {
    const root = managedRoot();
    if (!root) throw new Error('This library isn’t one whose files Preach It manages');
    return root;
  }

  /**
   * Change files and the database together (journal.js run()). bulk: it
   * changes many sermons, so the database is backed up first.
   */
  async function runOperation({ kind, steps, write, bulk = false }) {
    const release = lock.acquire('files');
    try {
      const root = requireManaged();
      if (bulk) await backupsOf(root).create(database.dbPath, 'files');
      return await journalOf(root).run({ kind, steps, write });
    } finally {
      release();
    }
  }

  /** Finish or reverse what was interrupted. Why it can't be yet, for the user. Does nothing while something else is at work. */
  async function settle() {
    if (lock.holder()) return [];
    const release = lock.acquire('files');
    try {
      const root = managedRoot();
      return root ? stillPending(await journalOf(root).recover()) : [];
    } finally {
      release();
    }
  }

  /** Today's backup if one is due. Not while something is at work: the next check makes it. */
  async function backupIfDue() {
    const root = lock.holder() || !database.isConnected() ? null : managedRoot();
    return root ? backupsOf(root).createIfDue(database.dbPath) : null;
  }

  /**
   * Before an indexer run on the open library (the caller holds the lock):
   * nothing may be left half moved, and a run that rewrites every sermon has
   * a backup first. Throws if either can't be done: the run mustn't start.
   * @param {{databaseLocation?: string}} options the indexer's options
   */
  async function beforeIndexing(options) {
    const root = managedRoot();
    if (!root || !options.databaseLocation || path.resolve(options.databaseLocation) !== path.resolve(database.dbPath)) return;
    const { pending, problems } = await journalOf(root).recover();
    if (pending) throw new Error(problems.join(' '));
    const reason = options.reindex ? 'reindex'
      : options.reapplyLayout || options.applyTopics || options.reanalyze ? 'update' : null;
    if (!reason) return;
    try {
      await backupsOf(root).create(database.dbPath, reason);
    } catch (error) {
      throw new Error(`The library couldn’t be backed up first, so nothing was changed: ${error.message}`);
    }
  }

  /** {available, backups}: available is false for a library whose files the app doesn't manage */
  async function listBackups() {
    const root = managedRoot();
    if (!root) return { available: false, backups: [] };
    const backups = await backupsOf(root).list();
    return { available: true, backups: backups.map(({ modified, ...backup }) => backup) };
  }

  /**
   * Put a backup in the database's place. The database as it is now is backed
   * up first; one too damaged for that is kept as a file.
   */
  async function restoreBackup(id) {
    const release = lock.acquire('restore');
    try {
      const root = requireManaged();
      const backups = backupsOf(root);
      const files = createFileOps(root);
      const { dbPath } = database;
      const backup = await backups.fileOf(id);
      const info = DatabaseService.inspect(backup);
      if (!info.valid) throw new Error(`That backup can’t be used: ${info.error}`);
      if (info.newerThanApp) throw new Error('That backup was made by a newer version of Preach It');
      checkDatabase(backup);

      if (!database.isConnected()) await database.open(dbPath).catch(() => {}); // it may only have been locked for a moment
      let damaged = false;
      try {
        checkDatabase(dbPath);
      } catch (error) {
        if (!error.damaged) throw new Error(`The library as it is now couldn’t be backed up first: ${error.message}`);
        damaged = true;
      }
      if (!damaged) {
        const waiting = stillPending(await journalOf(root).recover());
        if (waiting.length) throw new Error(waiting.join(' '));
        await backups.create(dbPath, 'restore', { keep: id });
      } else {
        await backups.setAside(dbPath);
      }

      // Beside the database, so taking its place is a rename: the old one or the new, never part of one
      const incoming = `${dbPath}.restoring`;
      try {
        await fsp.copyFile(backup, incoming);
        checkDatabase(incoming);
        database.close();
        try {
          // Left by a crash, these would be applied to the restored file
          for (const suffix of ['-journal', '-wal', '-shm']) await fsp.rm(dbPath + suffix, { force: true });
          await whenFree(path.basename(dbPath), () => fsp.rename(incoming, dbPath));
        } finally {
          await database.open(dbPath);
        }
      } finally {
        await fsp.rm(incoming, { force: true });
      }
      // An operation the damaged database couldn't settle: the restored one can
      return stillPending(await journalOf(root).recover());
    } finally {
      release();
    }
  }

  return { managedRoot, status, ensureInbox, runOperation, settle, backupIfDue, beforeIndexing, listBackups, restoreBackup };
}

module.exports = { createLibrary, computerId };
