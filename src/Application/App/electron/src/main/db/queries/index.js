'use strict';

/**
 * Query layer for the new UI: plain functions over the open DatabaseService,
 * returning plain objects (shapes: ./types.js). Exposed over IPC by main.js
 * from IPC_HANDLERS, and to the renderer as window.electronAPI.v2.
 */

const { searchUnified, findEntities } = require('./search');
const { scripturePassage, bookStats, chapterStats, verseStats, parseScripture } = require('./passage');
const { listSermons, getSermonDetail, listSeries, listLocations, overviewStats } = require('./library');
const { listTopics, browseTopics, listSuggestions, proposalPreview } = require('./topics');
const { listLocationVocabulary } = require('./locations');
const topicWrites = require('../topic-writes');
const locationWrites = require('../location-writes');
const { orderSeriesOf } = require('../series-order');
const { forgetVocabulary } = require('./suggest');
const layout = require('./layout');
const { sermonText, sermonTextLength, searchSnippets, sermonSummaries } = require('./text');

const options = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

/**
 * IPC channel → handler(svc, ...args), returning the data or a promise of
 * it. main.js wraps each in the {success, data|error} envelope; preload.js
 * exposes each as a v2 method.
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
  'locations:vocabulary': (svc) => listLocationVocabulary(svc),
  'stats:overview': (svc, opts) => overviewStats(svc, options(opts)),
  'topics:list': (svc, opts) => listTopics(svc, options(opts)),
  'topics:browse': (svc, params) => browseTopics(svc, options(params)),
  'topics:suggestions': (svc) => listSuggestions(svc),
  // The library layout. suggest and preview read a folder (no database needed); async
  'layout:get': (svc) => layout.layoutInfo(svc),
  'layout:suggest': (svc, folder) => layout.suggestLayout(folder),
  'layout:preview': (svc, folder, value, opts) => layout.previewLayout(folder, value, options(opts)),
  'layout:diff': (svc, value) => layout.layoutDiff(svc, value),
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

// After a saved date edit: the edit stands even if its series can't be put in
// order now (the next index run does it)
function reorderSeries(svc, id) {
  try {
    orderSeriesOf(svc, id);
  } catch (error) {
    console.error('Could not put the series in order:', error);
  }
}

/**
 * Write channels: main.js wraps each in the same envelope and refuses them
 * while the indexer runs. Each returns the sermon's fresh SermonDetail.
 * @type {Record<string, (svc: any, ...args: any[]) => any>}
 */
const WRITE_HANDLERS = {
  // changes: {title?, summary?, preachedDate?, preachedLocation?}
  'sermons:update': (svc, id, changes) => {
    const updates = toColumnUpdates(changes);
    svc.updateSermon(sermonId(id), updates);
    if ('preached_date' in updates) reorderSeries(svc, id);
    return freshDetail(svc, id);
  },
  // field: 'title' | 'summary' | 'preachedDate' | 'preachedLocation'
  'sermons:revert': (svc, id, field) => {
    const column = editableColumn(field);
    svc.revertSermonField(sermonId(id), column);
    if (column === 'preached_date') reorderSeries(svc, id);
    return freshDetail(svc, id);
  },
  // archived: boolean (set, not toggled, so Undo is exact)
  'sermons:setArchived': (svc, id, archived) => {
    if (typeof archived !== 'boolean') throw new Error('archived must be true or false');
    svc.updateSermon(sermonId(id), { archived });
    return freshDetail(svc, id);
  },
  // Removes the sermon from the library (not its document); returns null
  'sermons:delete': (svc, id) => {
    svc.deleteSermon(sermonId(id));
    forgetVocabulary(svc);
    return null;
  },
  // topicIds: number[] (at least one), in order: the user's choice of topics
  'sermons:setTopics': (svc, id, topicIds) => {
    topicWrites.setSermonTopics(svc, sermonId(id), topicIds);
    return freshDetail(svc, id);
  },
  'sermons:revertTopics': (svc, id) => {
    topicWrites.revertSermonTopics(svc, sermonId(id));
    return freshDetail(svc, id);
  },
  // Vocabulary and review queue: each returns null, or {id} for a create
  'topics:create': (svc, fields) => topicWrites.createTopic(svc, options(fields)),
  'topics:update': (svc, id, changes) => { topicWrites.updateTopic(svc, id, options(changes)); return null; },
  'topics:merge': (svc, sourceId, targetId) => { topicWrites.mergeTopics(svc, sourceId, targetId); return null; },
  'topics:delete': (svc, id) => { topicWrites.deleteTopic(svc, id); return null; },
  'topics:addAlias': (svc, id, alias) => { topicWrites.addAlias(svc, id, alias); return null; },
  'topics:removeAlias': (svc, id, alias) => { topicWrites.removeAlias(svc, id, alias); return null; },
  'groups:create': (svc, fields) => topicWrites.createGroup(svc, options(fields)),
  'groups:update': (svc, id, changes) => { topicWrites.updateGroup(svc, id, options(changes)); return null; },
  'groups:reorder': (svc, ids) => { topicWrites.reorderGroups(svc, ids); return null; },
  'groups:delete': (svc, id) => { topicWrites.deleteGroup(svc, id); return null; },
  'suggestions:approve': (svc, name, opts) => topicWrites.approveSuggestion(svc, name, options(opts)),
  'suggestions:map': (svc, name, topicId) => { topicWrites.mapSuggestion(svc, name, topicId); return null; },
  'suggestions:reject': (svc, name) => { topicWrites.rejectSuggestion(svc, name); return null; },
  'suggestions:unreject': (svc, name) => { topicWrites.unrejectSuggestion(svc, name); return null; },
  // Locations: merge (also rename: one name into a new one), separate an alias, dismiss a suggestion
  'locations:merge': (svc, names, into) => locationWrites.mergeLocations(svc, names, into),
  'locations:separate': (svc, alias) => locationWrites.separateLocationAlias(svc, alias),
  'locations:dismiss': (svc, names) => locationWrites.dismissLocationSuggestion(svc, names),
  // The library layout (refused for a library with sermons under another layout); returns it
  'layout:save': (svc, value) => layout.saveLibraryLayout(svc, value),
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
  listLocationVocabulary,
  overviewStats,
  listTopics,
  browseTopics,
  listSuggestions,
  proposalPreview,
  sermonText,
  searchSnippets,
  sermonSummaries,
  sermonTextLength,
};
