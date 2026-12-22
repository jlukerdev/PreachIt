'use strict';

/**
 * Backups of a managed library's database, in .preachit/backups: the last 10,
 * named sermon_index-<local date>-<time>-<reason>.db. They matter because
 * dates, places and titles the user confirmed are only in the database.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const Database = require('better-sqlite3');

const KEEP = 10;
const REASONS = ['daily', 'reindex', 'update', 'files', 'restore'];
const NAME = new RegExp(`^sermon_index-(\\d{4})(\\d{2})(\\d{2})-(\\d{2})(\\d{2})(\\d{2})-(${REASONS.join('|')})\\.db$`);

const pad = (n) => String(n).padStart(2, '0');
const day = (date) => `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
const stamp = (date) => `${day(date)}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;

/** Throws when the file isn't a whole SQLite database: `damaged` is set on the error unless it just couldn't be read now */
function checkDatabase(file) {
  let db = null;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true, timeout: 5000 });
    const result = db.pragma('quick_check(1)', { simple: true });
    if (result !== 'ok') throw Object.assign(new Error(`The database is damaged: ${result}`), { damaged: true });
  } catch (error) {
    if (/^SQLITE_(CORRUPT|NOTADB)/.test(error.code) || !fs.existsSync(file)) error.damaged = true;
    throw error;
  } finally {
    if (db) db.close();
  }
}

/** @param {{folder: () => Promise<string>, now?: () => Date}} deps folder: the backups folder, made if needed */
function createBackups({ folder, now = () => new Date() }) {
  /** Newest first: [{id, createdAt, reason, size, modified}] (id: the file's name) */
  async function list() {
    const dir = await folder();
    const found = [];
    for (const id of await fsp.readdir(dir)) {
      const m = NAME.exec(id);
      if (!m) continue;
      const stat = await fsp.stat(path.join(dir, id));
      const createdAt = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).toISOString();
      found.push({ id, createdAt, reason: m[7], size: stat.size, modified: stat.mtimeMs });
    }
    return found.sort((a, b) => (a.id < b.id ? 1 : -1));
  }

  // One at a time: two would prune each other's
  let last = Promise.resolve();
  const inTurn = (action) => {
    const result = last.then(action);
    last = result.catch(() => {});
    return result;
  };

  async function write(databasePath, reason, keep) {
    const dir = await folder();
    let time = now();
    while (fs.readdirSync(dir).some((n) => n.startsWith(`sermon_index-${stamp(time)}`))) time = new Date(time.getTime() + 1000);
    const id = `sermon_index-${stamp(time)}-${reason}.db`;
    const temporary = path.join(dir, `${id}.tmp`);
    try {
      // Its own connection, so the app can go on using (or reopen) the other one
      const source = new Database(databasePath, { readonly: true, fileMustExist: true, timeout: 5000 });
      try {
        // In one go: nothing can change the database halfway through
        await source.backup(temporary, { progress: () => 0x7fffffff });
      } finally {
        source.close();
      }
      checkDatabase(temporary);
      await fsp.rename(temporary, path.join(dir, id));
    } finally {
      await fsp.rm(temporary, { force: true });
    }
    for (const old of (await list()).slice(KEEP)) {
      if (old.id !== keep) await fsp.rm(path.join(dir, old.id), { force: true });
    }
    return id;
  }

  /** Back the database up now. keep: a backup not to drop for this one. */
  const create = (databasePath, reason, { keep = null } = {}) => inTurn(() => write(databasePath, reason, keep));

  /** Today's backup, unless there is one or nothing has changed since the last of any kind. Its id, or null. */
  const createIfDue = (databasePath) => inTurn(async () => {
    const existing = await list();
    const today = existing.some((b) => b.reason === 'daily' && b.id.startsWith(`sermon_index-${day(now())}-`));
    if (today || (existing.length && existing[0].modified >= (await fsp.stat(databasePath)).mtimeMs)) return null;
    return write(databasePath, 'daily', null);
  });

  /** A damaged database can't be backed up: keep the file itself, which is neither listed nor dropped. */
  async function setAside(databasePath) {
    const target = path.join(await folder(), `sermon_index-${stamp(now())}-damaged.db`);
    for (const suffix of ['', '-journal', '-wal']) {
      if (fs.existsSync(databasePath + suffix)) await fsp.copyFile(databasePath + suffix, target + suffix, fs.constants.COPYFILE_EXCL);
    }
  }

  /** The path of a listed backup */
  async function fileOf(id) {
    if (!(await list()).some((b) => b.id === id)) throw new Error('That backup isn’t there any more');
    return path.join(await folder(), id);
  }

  return { list, create, createIfDue, setAside, fileOf };
}

module.exports = { createBackups, checkDatabase, KEEP };
