'use strict';

/**
 * One writer at a time: an indexer run, a file operation, a restore, a new
 * library being made or an old one being copied into the managed structure. The app's own edits (WRITE_HANDLERS) are refused while
 * someone holds it. It covers this app only, not another computer with the
 * same library.
 */

const BUSY = {
  indexer: 'Editing is disabled while the indexer is running',
  files: 'Preach It is moving files in the library. Try again in a moment',
  restore: 'A backup is being restored. Try again in a moment',
  create: 'A new library is being made. Try again in a moment',
  migrate: 'Preach It is making a reorganized copy of your library. Editing is off until it finishes or you stop it',
};

function createLibraryLock() {
  let holder = null;
  let waiting = [];
  return {
    /** 'indexer' | 'files' | 'restore' | 'create' | 'migrate' | null */
    holder: () => holder,
    /** Why nothing may be written now, or null */
    busy: () => (holder ? BUSY[holder] : null),
    /** Take it, or throw why not. Returns the function that gives it back. */
    acquire(name) {
      if (holder) throw new Error(BUSY[holder]);
      holder = name;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holder = null;
        waiting.forEach((resolve) => resolve());
        waiting = [];
      };
    },
    /** Resolves when nobody holds it */
    idle: () => (holder ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve()),
  };
}

module.exports = { createLibraryLock };
