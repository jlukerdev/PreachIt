'use strict';

/**
 * File changes and the database change that goes with them, as one operation:
 * both happen or neither does.
 *
 * What is about to be done is first written to
 * .preachit/journal/<id>.<computer>.json.
 * The database change then carries the operation's id (index_metadata,
 * MARKER), in the same transaction. So whatever is interrupted, and whenever,
 * the next start can tell: with the id in the database the operation was
 * finished, without it the files go back.
 *
 * The library is synced, so a journal can be another computer's, perhaps
 * still at work: each computer only settles its own.
 */

const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { FileError } = require('./file-ops');

const VERSION = 1;
const MARKER = 'file_operation';

/**
 * @param {object} deps
 * @param {ReturnType<import('./file-ops').createFileOps>} deps.files
 * @param {*} deps.database DatabaseService
 * @param {string} deps.computer this computer's id
 * @param {(problems: string[]) => void} [deps.report] told, once, about files
 *   that couldn't be put back and never will be: the user has to look
 */
function createJournal({ files, database, computer, report = () => {} }) {
  const EXTENSION = `.${computer}.json`;
  // One marker per computer: another's operation mustn't hide that ours was finished
  const marker = `${MARKER}:${computer}`;

  function isCommitted(id) {
    return database.queryOne('SELECT value FROM index_metadata WHERE key = ?', [marker])?.value === id;
  }

  const temporaryName = (id, index) => `${id}-${index}`;

  async function save(entry) {
    const folder = await files.appFolder('journal');
    const file = path.join(folder, entry.id + EXTENSION);
    const handle = await fsp.open(`${file}.tmp`, 'w');
    try {
      await handle.writeFile(JSON.stringify(entry, null, 2));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fsp.rename(`${file}.tmp`, file);
    return file;
  }

  /**
   * Put everything back, last step first. Goes on past a step that can't be
   * undone. blocked: worth trying again (a document in use)
   */
  async function putBack(steps) {
    const problems = [];
    let blocked = false;
    for (const step of [...steps].reverse()) {
      try {
        await files.reverse(step);
      } catch (error) {
        problems.push(error.message);
        // (outside: a folder on the way was replaced by a link)
        if (!(error instanceof FileError && ['conflict', 'outside'].includes(error.code))) blocked = true;
      }
    }
    return { problems, blocked };
  }

  /** Keep the journal of what can't be put back, as a record */
  const setAside = (file) => fsp.rename(file, file.replace(/\.json$/, '.unresolved.json'));

  /** This computer's unfinished operations, oldest first: their files */
  async function unfinished() {
    const names = (await files.list('.preachit/journal')).filter((n) => n.endsWith(EXTENSION)).sort();
    if (!names.length) return [];
    const folder = await files.appFolder('journal');
    return names.map((name) => path.join(folder, name));
  }

  /**
   * Settle what an earlier run of the app left unfinished.
   * @returns {Promise<{settled: number, problems: string[], pending: boolean}>}
   *   problems: for the user; pending: something is still to be settled, so
   *   nothing else may change files or index them
   */
  async function recover() {
    const result = { settled: 0, problems: [], pending: false };
    for (const file of await unfinished()) {
      let text;
      try {
        text = await fsp.readFile(file, 'utf8');
      } catch (error) {
        // Never passed over: the next operation would replace the id that says this one was finished
        result.problems.push(`The record of an interrupted file operation can’t be read just now: ${error.message}`);
        result.pending = true;
        break;
      }
      let entry;
      try {
        entry = JSON.parse(text);
      } catch {
        const problem = `The record of an interrupted file operation is damaged (${path.basename(file)}). Check that the last files you filed or moved are where they should be.`;
        await setAside(file);
        result.problems.push(problem);
        report([problem]);
        continue;
      }
      if (entry.version !== VERSION) {
        result.problems.push('A newer version of Preach It was interrupted while moving files. Open the library with that version.');
        result.pending = true;
        break;
      }
      let committed;
      try {
        committed = isCommitted(entry.id);
      } catch (error) {
        result.problems.push(`An interrupted file operation can’t be settled until the database can be read: ${error.message}`);
        result.pending = true;
        break;
      }
      const { problems, blocked } = committed ? { problems: [], blocked: false } : await putBack(entry.steps);
      result.problems.push(...problems);
      if (blocked) {
        // Later operations started from where this one left things: wait for it
        result.pending = true;
        break;
      }
      const tmp = await files.appFolder('tmp');
      for (const index of entry.steps.keys()) await fsp.rm(path.join(tmp, temporaryName(entry.id, index)), { force: true });
      if (problems.length) {
        await setAside(file);
        report(problems);
      } else {
        await fsp.rm(file, { force: true });
      }
      result.settled += 1;
    }
    return result;
  }

  /**
   * Do an operation. If anything fails, the files go back and it throws.
   * @template T
   * @param {object} operation
   * @param {string} operation.kind what it is, for the record
   * @param {object[]} operation.steps see createFileOps().prepare
   * @param {(database: *) => T} [operation.write] the database change (not async), in a transaction
   * @returns {Promise<T|undefined>} what write returned
   */
  async function run({ kind, steps, write }) {
    const before = await recover();
    if (before.pending) throw new Error(before.problems.join(' '));

    const prepared = await files.prepare(steps);
    const id = `${new Date().toISOString().replace(/[-:.]/g, '')}-${crypto.randomBytes(4).toString('hex')}`;
    const file = await save({ version: VERSION, id, computer, kind, startedAt: new Date().toISOString(), steps: prepared });
    let written;
    try {
      for (const [index, step] of prepared.entries()) await files.apply(step, temporaryName(id, index));
      database.transaction(() => {
        written = write ? write(database) : undefined;
        if (typeof written?.then === 'function') throw new Error('The database change must not be async');
        database.run('INSERT INTO index_metadata (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [marker, id]);
      });
    } catch (error) {
      let committed;
      try {
        committed = isCommitted(id);
      } catch {
        // Can't tell: the journal stays, and the next start settles it
        throw new Error(`${error.message} The files will be put back when the database can be read again.`);
      }
      if (!committed) {
        const { problems, blocked } = await putBack(prepared);
        if (!blocked) {
          if (problems.length) await setAside(file);
          else await fsp.rm(file, { force: true });
        }
        if (problems.length) throw new Error(`${error.message} Not everything could be put back: ${problems.join(' ')}`);
        throw error;
      }
    }
    try {
      await fsp.rm(file, { force: true });
    } catch (error) {
      // Done all the same: the id in the database says so when it is next looked at
      console.error(`[library] Couldn't remove a finished journal: ${error.message}`);
    }
    return written;
  }

  return { run, recover };
}

module.exports = { createJournal, MARKER };
