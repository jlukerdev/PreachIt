'use strict';

/**
 * The library's layout as stored in the database (index_metadata
 * 'library_layout', JSON), the same value the indexer reads and writes
 * (library_layout.py get_layout / set_layout).
 */

const { validate, DEFAULT_LAYOUT, LayoutError } = require('../library-layout');

const METADATA_KEY = 'library_layout';

/**
 * The stored layout, validated, or the default (markers mode, today's
 * behaviour) when none is saved. Throws LayoutError when the stored value
 * can't be used, as the indexer refuses it too.
 * @returns {{layout: object, saved: boolean}}
 */
function getStoredLayout(svc) {
  const row = svc.queryOne('SELECT value FROM index_metadata WHERE key = ?', [METADATA_KEY]);
  if (!row || !row.value) return { layout: validate(DEFAULT_LAYOUT), saved: false };
  let parsed;
  try {
    parsed = JSON.parse(row.value);
  } catch (error) {
    throw new LayoutError(`The stored library layout is not valid JSON: ${error.message}`);
  }
  return { layout: validate(parsed), saved: true };
}

/** Validate and store the layout. Returns it with the defaults filled in. */
function saveLayout(svc, layout) {
  const valid = validate(layout);
  svc.run(
    'INSERT INTO index_metadata (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [METADATA_KEY, JSON.stringify(valid)],
  );
  return valid;
}

module.exports = { METADATA_KEY, getStoredLayout, saveLayout };
