'use strict';

/**
 * Location writes from Settings › Locations. A merge or rename never touches
 * sermons or their edits: it records which names stand for which location
 * (locations, location_aliases), and v_sermons shows every sermon under the
 * merged name. Each function runs in one write transaction. Locations are not
 * in the full-text index, so nothing there changes.
 */

const { DISMISSED_KEY, dismissedKeys, suggestionKey } = require('./queries/locations');
const { asciiLower } = require('./queries/common');

const MAX_LOCATION_LENGTH = 120;

/** A new location name, as it will be shown: trimmed, spaces collapsed. */
function cleanLocation(value, what = 'Location') {
  if (typeof value !== 'string') throw new Error(`${what} is required`);
  const name = value.replace(/\s+/g, ' ').trim();
  if (!name) throw new Error(`${what} is required`);
  if (name.length > MAX_LOCATION_LENGTH) throw new Error(`${what} is too long (at most ${MAX_LOCATION_LENGTH} characters)`);
  return name;
}

/**
 * A name as sermons write it: only outer spaces removed, as SQLite's trim()
 * does in v_sermons, so an alias stored from it matches those sermons
 * (collapsing inner spaces or other whitespace would make it match none).
 */
function writtenName(value, what = 'Location') {
  if (typeof value !== 'string') throw new Error(`${what} is required`);
  const name = value.replace(/^ +| +$/g, '');
  if (!name.trim()) throw new Error(`${what} is required`);
  return name;
}

const sameName = (a, b) => asciiLower(a) === asciiLower(b);

/**
 * Show every sermon at any of `names` (locations as listed, or ways one is
 * written) under `into`, an existing location or a new name. Renaming a
 * location is merging it into its new name. The names merged are kept as
 * aliases, so documents that write them that way stay merged after
 * re-indexing. A new name that is another location's alias merges into that
 * location (it already stands for it).
 * @param {*} svc DatabaseService
 * @param {string[]} names
 * @param {string} into
 * @returns {{into: string}} the location the names now show under
 */
function mergeLocations(svc, names, into) {
  if (!Array.isArray(names) || names.length === 0) throw new Error('Choose the locations to merge');
  let target = cleanLocation(into, 'The new name');
  const sources = [...new Set(names.map((n) => writtenName(n)))];
  svc.transaction(() => {
    const owner = svc.queryOne(
      'SELECT l.name FROM location_aliases a JOIN locations l ON l.id = a.location_id WHERE a.alias = ?', [target],
    );
    if (owner && !sources.some((source) => sameName(source, owner.name))) target = owner.name;
    // The target becomes a location of its own, if it was only an alias
    svc.run('DELETE FROM location_aliases WHERE alias = ?', [target]);
    let row = svc.queryOne('SELECT id, name FROM locations WHERE name = ?', [target]);
    if (row) {
      if (row.name !== target) svc.run('UPDATE locations SET name = ? WHERE id = ?', [target, row.id]);
    } else {
      const result = svc.run('INSERT INTO locations (name) VALUES (?)', [target]);
      row = { id: Number(result.lastInsertRowid), name: target };
    }
    for (const source of sources) {
      const location = svc.queryOne('SELECT id FROM locations WHERE name = ?', [source]);
      if (location && location.id !== row.id) {
        svc.run('UPDATE location_aliases SET location_id = ? WHERE location_id = ?', [row.id, location.id]);
        svc.run('DELETE FROM locations WHERE id = ?', [location.id]);
      }
      if (!sameName(source, target)) {
        svc.run(
          'INSERT INTO location_aliases (alias, location_id) VALUES (?, ?) '
          + 'ON CONFLICT(alias) DO UPDATE SET location_id = excluded.location_id',
          [source, row.id],
        );
      }
    }
  });
  return { into: target };
}

/**
 * Stop treating `alias` as its location: sermons that write it so show it
 * as written again. A location left with no aliases is dropped too, unless
 * sermons write its name in another case (it shows them under its own).
 */
function separateLocationAlias(svc, alias) {
  const name = writtenName(alias, 'Name');
  svc.transaction(() => {
    const row = svc.queryOne('SELECT location_id FROM location_aliases WHERE alias = ?', [name]);
    if (!row) throw new Error(`“${name}” isn’t merged into a location`);
    svc.run('DELETE FROM location_aliases WHERE alias = ?', [name]);
    svc.run(
      `DELETE FROM locations WHERE id = ?
         AND NOT EXISTS (SELECT 1 FROM location_aliases WHERE location_id = locations.id)
         AND NOT EXISTS (SELECT 1 FROM v_sermons v
                         WHERE trim(v.preached_location_written) = locations.name
                           AND trim(v.preached_location_written) <> locations.name COLLATE BINARY)`,
      [row.location_id],
    );
  });
  return null;
}

/** Don't suggest merging these names again (until another name joins them). */
function dismissLocationSuggestion(svc, names) {
  if (!Array.isArray(names) || names.length < 2 || !names.every((n) => typeof n === 'string')) {
    throw new Error('Invalid suggestion');
  }
  svc.transaction(() => {
    const keys = new Set(dismissedKeys(svc));
    keys.add(suggestionKey(names));
    svc.run(
      'INSERT INTO index_metadata (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [DISMISSED_KEY, JSON.stringify([...keys])],
    );
  });
  return null;
}

module.exports = {
  mergeLocations,
  separateLocationAlias,
  dismissLocationSuggestion,
  cleanLocation,
};
