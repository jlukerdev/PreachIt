// Shared by both renderers (src/renderer and src/renderer-legacy): the only
// surface either has to the main process. The new UI's typed view of it is
// src/renderer/lib/api.ts.
const { contextBridge, ipcRenderer } = require('electron');

// Subscribe to a main → renderer event; returns the unsubscribe function
const subscribe = (channel, callback) => {
  const listener = (event, data) => callback(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('electronAPI', {
  // Configuration management
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (config) => ipcRenderer.invoke('save-config', config),
  // Merge some settings into the saved config ({success, data: config})
  updateConfig: (changes) => ipcRenderer.invoke('update-config', changes),
  getAppInfo: () => ipcRenderer.invoke('get-app-info'),
  // 'legacy' | 'v2': saves the choice and reloads the window
  switchUi: (version) => ipcRenderer.invoke('switch-ui', version),
  selectFolder: (title) => ipcRenderer.invoke('select-folder', title),
  selectFile: (title, filters) => ipcRenderer.invoke('select-file', title, filters),
  
  // Claude model list (from the Anthropic Models API)
  listClaudeModels: (apiKey) => ipcRenderer.invoke('list-claude-models', apiKey),

  // Prompt template management
  getPromptTemplate: () => ipcRenderer.invoke('get-prompt-template'),
  getDefaultPromptTemplate: () => ipcRenderer.invoke('get-default-prompt-template'),
  savePromptTemplate: (promptText) => ipcRenderer.invoke('save-prompt-template', promptText),
  resetPromptTemplate: () => ipcRenderer.invoke('reset-prompt-template'),
  
  // The sermon folder and database files ({success, data|error})
  libraryChanges: () => ipcRenderer.invoke('library-changes'),
  inspectSermonFolder: (folder) => ipcRenderer.invoke('inspect-sermon-folder', folder),
  inspectDatabase: (file) => ipcRenderer.invoke('inspect-database', file),
  // Save dialog for a new database file: the chosen path, or null
  chooseNewDatabase: (defaultFolder) => ipcRenderer.invoke('choose-new-database', defaultFolder),

  // Folder management
  getSubfolders: (basePath) => ipcRenderer.invoke('get-subfolders', basePath),
  updateLibraryMarkers: (options) => ipcRenderer.invoke('update-library-markers', options),

  // Sermon documents (by sermon id)
  openDocument: (sermonId) => ipcRenderer.invoke('open-document', sermonId),
  revealDocument: (sermonId) => ipcRenderer.invoke('reveal-document', sermonId),

  // Indexer control
  startIndexer: (options) => ipcRenderer.invoke('start-indexer', options),
  stopIndexer: () => ipcRenderer.invoke('stop-indexer'),
  isIndexerRunning: () => ipcRenderer.invoke('is-indexer-running'),
  getIndexerStatus: () => ipcRenderer.invoke('get-indexer-status'),
  // Upgrade the open database's schema (runs the indexer with migrateOnly)
  upgradeDatabase: () => ipcRenderer.invoke('upgrade-database'),

  // Event listeners (each returns an unsubscribe function)
  onIndexerOutput: (callback) => subscribe('indexer-output', callback),
  onIndexerError: (callback) => subscribe('indexer-error', callback),
  onIndexerComplete: (callback) => subscribe('indexer-complete', callback),
  // The open database changed: {reason: 'config'|'indexed'|'upgrade', connected}
  onDatabaseChanged: (callback) => subscribe('db-changed', callback),
  // Mouse back/forward buttons and swipes: 'back' | 'forward'
  onNavigateHistory: (callback) => subscribe('navigate-history', callback),

  onNavigate: (callback) => subscribe('navigate', callback),

  // Storage (simple key-value)
  storage: {
    getItem: (key) => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value),
    removeItem: (key) => localStorage.removeItem(key),
    clear: () => localStorage.clear()
  },

  // Database operations (direct SQLite access)
  database: {
    open: (dbPath) => ipcRenderer.invoke('db-open', dbPath),
    close: () => ipcRenderer.invoke('db-close'),
    isConnected: () => ipcRenderer.invoke('db-is-connected'),
    health: () => ipcRenderer.invoke('db-health'),
    schemaStatus: () => ipcRenderer.invoke('db-schema-status'),
    statistics: () => ipcRenderer.invoke('db-statistics'),
    searchCategory: (category) => ipcRenderer.invoke('db-search-category', category),
    searchTheme: (theme) => ipcRenderer.invoke('db-search-theme', theme),
    searchScripture: (reference) => ipcRenderer.invoke('db-search-scripture', reference),
    searchBook: (book) => ipcRenderer.invoke('db-search-book', book),
    searchFulltext: (query) => ipcRenderer.invoke('db-search-fulltext', query),
    themes: () => ipcRenderer.invoke('db-themes'),
    categories: () => ipcRenderer.invoke('db-categories'),
    scriptures: () => ipcRenderer.invoke('db-scriptures'),
    series: () => ipcRenderer.invoke('db-series'),
    seriesSermons: (seriesId) => ipcRenderer.invoke('db-series-sermons', seriesId),
    sermonsPage: (limit, offset) => ipcRenderer.invoke('db-sermons-page', limit, offset),
    seriesMetadata: () => ipcRenderer.invoke('db-series-metadata'),
    sermonsBySeries: (seriesId) => ipcRenderer.invoke('db-sermons-by-series', seriesId),
    lastIndexed: () => ipcRenderer.invoke('db-last-indexed'),
    sermonDetails: (sermonId) => ipcRenderer.invoke('db-sermon-details', sermonId),
    updateSermon: (sermonId, updates) => ipcRenderer.invoke('db-update-sermon', sermonId, updates),
    revertSermonField: (sermonId, field) => ipcRenderer.invoke('db-revert-sermon-field', sermonId, field),
    toggleArchive: (sermonId) => ipcRenderer.invoke('db-toggle-archive', sermonId)
  },

  // Query layer for the new UI. Each returns {success, data|error}; argument
  // and data shapes: src/main/db/queries/types.js
  v2: {
    search: (params) => ipcRenderer.invoke('search:query', params),
    scripturePassage: (params) => ipcRenderer.invoke('scripture:passage', params),
    scriptureBooks: (options) => ipcRenderer.invoke('scripture:books', options),
    scriptureChapters: (bookId, options) => ipcRenderer.invoke('scripture:chapters', bookId, options),
    scriptureVerses: (bookId, chapter, options) => ipcRenderer.invoke('scripture:verses', bookId, chapter, options),
    scriptureParse: (text, options) => ipcRenderer.invoke('scripture:parse', text, options),
    listSermons: (options) => ipcRenderer.invoke('sermons:list', options),
    sermonDetail: (sermonId) => ipcRenderer.invoke('sermons:detail', sermonId),
    listSeries: (options) => ipcRenderer.invoke('series:list', options),
    listLocations: (options) => ipcRenderer.invoke('locations:list', options),
    locationVocabulary: () => ipcRenderer.invoke('locations:vocabulary'),
    overviewStats: (options) => ipcRenderer.invoke('stats:overview', options),
    // Writes (refused while the indexer runs); each returns the SermonDetail
    updateSermon: (sermonId, changes) => ipcRenderer.invoke('sermons:update', sermonId, changes),
    revertSermonField: (sermonId, field) => ipcRenderer.invoke('sermons:revert', sermonId, field),
    setArchived: (sermonId, archived) => ipcRenderer.invoke('sermons:setArchived', sermonId, archived),
    deleteSermon: (sermonId) => ipcRenderer.invoke('sermons:delete', sermonId),
    // Topics (reads, then writes refused while the indexer runs)
    listTopics: (options) => ipcRenderer.invoke('topics:list', options),
    browseTopics: (params) => ipcRenderer.invoke('topics:browse', params),
    topicSuggestions: () => ipcRenderer.invoke('topics:suggestions'),
    setSermonTopics: (sermonId, topicIds) => ipcRenderer.invoke('sermons:setTopics', sermonId, topicIds),
    revertSermonTopics: (sermonId) => ipcRenderer.invoke('sermons:revertTopics', sermonId),
    createTopic: (fields) => ipcRenderer.invoke('topics:create', fields),
    updateTopic: (id, changes) => ipcRenderer.invoke('topics:update', id, changes),
    mergeTopics: (sourceId, targetId) => ipcRenderer.invoke('topics:merge', sourceId, targetId),
    deleteTopic: (id) => ipcRenderer.invoke('topics:delete', id),
    addTopicAlias: (id, alias) => ipcRenderer.invoke('topics:addAlias', id, alias),
    removeTopicAlias: (id, alias) => ipcRenderer.invoke('topics:removeAlias', id, alias),
    createGroup: (fields) => ipcRenderer.invoke('groups:create', fields),
    updateGroup: (id, changes) => ipcRenderer.invoke('groups:update', id, changes),
    reorderGroups: (ids) => ipcRenderer.invoke('groups:reorder', ids),
    deleteGroup: (id) => ipcRenderer.invoke('groups:delete', id),
    approveSuggestion: (name, options) => ipcRenderer.invoke('suggestions:approve', name, options),
    mapSuggestion: (name, topicId) => ipcRenderer.invoke('suggestions:map', name, topicId),
    rejectSuggestion: (name) => ipcRenderer.invoke('suggestions:reject', name),
    unrejectSuggestion: (name) => ipcRenderer.invoke('suggestions:unreject', name),
    // Locations (writes refused while the indexer runs); each returns null
    mergeLocations: (names, into) => ipcRenderer.invoke('locations:merge', names, into),
    separateLocation: (alias) => ipcRenderer.invoke('locations:separate', alias),
    dismissLocationSuggestion: (names) => ipcRenderer.invoke('locations:dismiss', names)
  },

  // Topic consolidation proposal beside the open database ({success, data|error})
  topicsProposal: {
    get: () => ipcRenderer.invoke('topics-proposal-get'),
    reveal: () => ipcRenderer.invoke('topics-proposal-reveal'),
    discard: () => ipcRenderer.invoke('topics-proposal-discard')
  }
});
