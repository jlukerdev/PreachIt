'use strict';

/**
 * Query layer for the new UI: plain functions over the open DatabaseService,
 * returning plain objects (shapes: ./types.js). Exposed over IPC by main.js
 * from IPC_HANDLERS, and to the renderer as window.electronAPI.v2.
 */

const { searchUnified, findEntities } = require('./search');
const { scripturePassage, bookStats, chapterStats, parseScripture } = require('./passage');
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
  'scripture:parse': (svc, text, opts) => parseScripture(svc, text, options(opts)),
  'sermons:list': (svc, opts) => listSermons(svc, options(opts)),
  'sermons:detail': (svc, sermonId) => getSermonDetail(svc, sermonId),
  'series:list': (svc, opts) => listSeries(svc, options(opts)),
  'locations:list': (svc, opts) => listLocations(svc, options(opts)),
  'stats:overview': (svc, opts) => overviewStats(svc, options(opts)),
};

module.exports = {
  IPC_HANDLERS,
  searchUnified,
  findEntities,
  scripturePassage,
  bookStats,
  chapterStats,
  parseScripture,
  listSermons,
  getSermonDetail,
  listSeries,
  listLocations,
  overviewStats,
};
