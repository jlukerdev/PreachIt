'use strict';

/**
 * Query layer for the new UI: plain functions over the open DatabaseService,
 * returning plain objects (shapes: ./types.js). Exposed over IPC by main.js
 * from IPC_HANDLERS, and to the renderer as window.electronAPI.v2.
 */

const { searchUnified, findEntities } = require('./search');
const { scripturePassage, bookStats, chapterStats, verseStats, parseScripture } = require('./passage');
const { listSermons, getSermonDetail, listSeries, listLocations, overviewStats } = require('./library');

const options = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

/**
 * IPC channel → handler(svc, ...args). main.js wraps each in the
 * {success, data|error} envelope; preload.js exposes each as a v2 method.
 * @type {Record<string, (svc: any, ...args: any[]) => any>}
 */
const IPC_HANDLERS = {
  'search:query': (svc, params) => searchUnified(svc, options(params)),
  'scripture:passage': (svc, params) => scripturePassage(svc, options(params)),
  'scripture:books': (svc, opts) => bookStats(svc, options(opts)),
  'scripture:chapters': (svc, bookId, opts) => chapterStats(svc, bookId, options(opts)),
  'scripture:verses': (svc, bookId, chapter, opts) => verseStats(svc, bookId, chapter, options(opts)),
  'scripture:parse': (svc, text, opts) => parseScripture(svc, text, options(opts)),
  'sermons:list': (svc, opts) => listSermons(svc, options(opts)),
  'sermons:detail': (svc, sermonId) => getSermonDetail(svc, sermonId),
  'series:list': (svc, opts) => listSeries(svc, options(opts)),
  'locations:list': (svc, opts) => listLocations(svc, options(opts)),
  'stats:overview': (svc, opts) => overviewStats(svc, options(opts)),
};

const EDITABLE = {
  title: 'title',
  summary: 'summary',
  preachedDate: 'preached_date',
  preachedLocation: 'preached_location',
};

/**
 * Sermon edits from the new UI, camelCase field names → DatabaseService's
 * column names. Values: string, '' / null to clear (see updateSermon).
 * @param {Record<string, unknown>} changes
 */
function editableColumn(field) {
  if (typeof field !== 'string' || !Object.hasOwn(EDITABLE, field)) {
    throw new Error(`Not an editable field: ${field}`);
  }
  return EDITABLE[field];
}

function toColumnUpdates(changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    throw new Error('Invalid changes');
  }
  const updates = {};
  for (const [key, value] of Object.entries(changes)) {
    if (value !== null && typeof value !== 'string') throw new Error(`Invalid value for ${key}`);
    updates[editableColumn(key)] = value;
  }
  if (!Object.keys(updates).length) throw new Error('No changes');
  return updates;
}

// The detail after a write; a missing sermon is an error, not a null result
function freshDetail(svc, id) {
  const detail = getSermonDetail(svc, id);
  if (!detail) throw new Error('Sermon not found');
  return detail;
}

function sermonId(value) {
  if (!Number.isInteger(value) || value <= 0) throw new Error('Invalid sermon id');
  return value;
}

/**
 * Write channels: main.js wraps each in the same envelope and refuses them
 * while the indexer runs. Each returns the sermon's fresh SermonDetail.
 * @type {Record<string, (svc: any, ...args: any[]) => any>}
 */
const WRITE_HANDLERS = {
  // changes: {title?, summary?, preachedDate?, preachedLocation?}
  'sermons:update': (svc, id, changes) => {
    svc.updateSermon(sermonId(id), toColumnUpdates(changes));
    return freshDetail(svc, id);
  },
  // field: 'title' | 'summary' | 'preachedDate' | 'preachedLocation'
  'sermons:revert': (svc, id, field) => {
    svc.revertSermonField(sermonId(id), editableColumn(field));
    return freshDetail(svc, id);
  },
  // archived: boolean (set, not toggled, so Undo is exact)
  'sermons:setArchived': (svc, id, archived) => {
    if (typeof archived !== 'boolean') throw new Error('archived must be true or false');
    svc.updateSermon(sermonId(id), { archived });
    return freshDetail(svc, id);
  },
};

module.exports = {
  IPC_HANDLERS,
  WRITE_HANDLERS,
  searchUnified,
  findEntities,
  scripturePassage,
  bookStats,
  chapterStats,
  verseStats,
  parseScripture,
  listSermons,
  getSermonDetail,
  listSeries,
  listLocations,
  overviewStats,
};
