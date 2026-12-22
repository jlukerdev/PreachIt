// The renderer's only surface to the main process. Its typed view is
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
  // Merge some settings into the saved config ({success, data: config})
  updateConfig: (changes) => ipcRenderer.invoke('update-config', changes),
  getAppInfo: () => ipcRenderer.invoke('get-app-info'),
  selectFolder: (title) => ipcRenderer.invoke('select-folder', title),
  
  // Claude model list (from the Anthropic Models API)
  listClaudeModels: (apiKey) => ipcRenderer.invoke('list-claude-models', apiKey),

  // Prompt template management
  getPromptTemplate: () => ipcRenderer.invoke('get-prompt-template'),
  getDefaultPromptTemplate: () => ipcRenderer.invoke('get-default-prompt-template'),
  savePromptTemplate: (promptText) => ipcRenderer.invoke('save-prompt-template', promptText),
  resetPromptTemplate: () => ipcRenderer.invoke('reset-prompt-template'),
  
  // The library folder ({success, data|error}). open and create resolve with
  // the settings as saved
  libraryChanges: () => ipcRenderer.invoke('library-changes'),
  libraryStatus: () => ipcRenderer.invoke('library-status'),
  inspectLibraryFolder: (folder) => ipcRenderer.invoke('inspect-library-folder', folder),
  openLibrary: (folder) => ipcRenderer.invoke('open-library', folder),
  createLibrary: (folder) => ipcRenderer.invoke('create-library', folder),
  // Back to the older library that was left for a managed one
  reopenOlderLibrary: () => ipcRenderer.invoke('reopen-older-library'),

  // Reorganizing an older library, or a folder of sermons, by copying it into
  // a new folder ({success, data|error}). prepare and copy resolve once
  // started; what they do comes as onMigrationChanged
  migration: {
    status: () => ipcRenderer.invoke('migration:status'),
    begin: (folder) => ipcRenderer.invoke('migration:begin', folder),
    setLayout: (layout) => ipcRenderer.invoke('migration:setLayout', layout),
    refresh: (keep) => ipcRenderer.invoke('migration:refresh', keep),
    prepare: (claude) => ipcRenderer.invoke('migration:prepare', claude),
    plan: () => ipcRenderer.invoke('migration:plan'),
    decide: (changes) => ipcRenderer.invoke('migration:decide', changes),
    setTarget: (folder) => ipcRenderer.invoke('migration:setTarget', folder),
    copy: (signature) => ipcRenderer.invoke('migration:copy', signature),
    stop: () => ipcRenderer.invoke('migration:stop'),
    back: () => ipcRenderer.invoke('migration:back'),
    discard: () => ipcRenderer.invoke('migration:discard'),
    show: (which) => ipcRenderer.invoke('migration:show', which)
  },
  onMigrationChanged: (callback) => subscribe('migration-changed', callback),

  // Database backups of a library whose files the app manages
  libraryBackups: () => ipcRenderer.invoke('library-backups'),
  restoreBackup: (id) => ipcRenderer.invoke('restore-backup', id),

  // Folder management
  getSubfolders: (basePath) => ipcRenderer.invoke('get-subfolders', basePath),
  updateLibraryMarkers: (options) => ipcRenderer.invoke('update-library-markers', options),

  // Sermon documents (by sermon id)
  openDocument: (sermonId) => ipcRenderer.invoke('open-document', sermonId),
  revealDocument: (sermonId) => ipcRenderer.invoke('reveal-document', sermonId),

  // Indexer control
  startIndexer: (options) => ipcRenderer.invoke('start-indexer', options),
  stopIndexer: () => ipcRenderer.invoke('stop-indexer'),
  getIndexerStatus: () => ipcRenderer.invoke('get-indexer-status'),
  // Upgrade the open database's schema (runs the indexer with migrateOnly)
  upgradeDatabase: () => ipcRenderer.invoke('upgrade-database'),

  // Event listeners (each returns an unsubscribe function)
  onIndexerOutput: (callback) => subscribe('indexer-output', callback),
  onIndexerError: (callback) => subscribe('indexer-error', callback),
  onIndexerComplete: (callback) => subscribe('indexer-complete', callback),
  // The open database changed: {reason: 'config'|'indexed'|'upgrade'|'replaced'|'restored', connected}
  onDatabaseChanged: (callback) => subscribe('db-changed', callback),
  // Mouse back/forward buttons and swipes: 'back' | 'forward'
  onNavigateHistory: (callback) => subscribe('navigate-history', callback),

  // The open database: connected, schema status ({success, data|error}),
  // last indexed ({success, data|error})
  database: {
    isConnected: () => ipcRenderer.invoke('db-is-connected'),
    schemaStatus: () => ipcRenderer.invoke('db-schema-status'),
    lastIndexed: () => ipcRenderer.invoke('db-last-indexed')
  },

  // The inbox of a managed library ({success, data|error}): what waits in it,
  // what to suggest for one, where it would go, filing it and taking that back
  inbox: {
    list: () => ipcRenderer.invoke('inbox:list'),
    suggest: (id, document) => ipcRenderer.invoke('inbox:suggest', id, document),
    destination: (request) => ipcRenderer.invoke('inbox:destination', request),
    file: (request) => ipcRenderer.invoke('inbox:file', request),
    undo: (undoId) => ipcRenderer.invoke('inbox:undo', undoId),
    show: () => ipcRenderer.invoke('inbox:show')
  },

  // Filed sermons of a managed library ({success, data|error}): the extra
  // files of a sermon or series (kind: 'sermon' | 'series'), moving a sermon,
  // renaming a series; the *Destination ones only say what would happen
  files: {
    ofSermon: (sermonId) => ipcRenderer.invoke('sermons:files', sermonId),
    ofSeries: (seriesId) => ipcRenderer.invoke('series:files', seriesId),
    open: (kind, id, name) => ipcRenderer.invoke('files:open', kind, id, name),
    reveal: (kind, id, name) => ipcRenderer.invoke('files:reveal', kind, id, name),
    addToSermon: (sermonId) => ipcRenderer.invoke('sermons:addFiles', sermonId),
    moveForm: (sermonId) => ipcRenderer.invoke('sermons:moveForm', sermonId),
    moveDestination: (request) => ipcRenderer.invoke('sermons:moveDestination', request),
    moveSermon: (request) => ipcRenderer.invoke('sermons:move', request),
    renameDestination: (seriesId, name) => ipcRenderer.invoke('series:renameDestination', seriesId, name),
    renameSeries: (seriesId, name) => ipcRenderer.invoke('series:rename', seriesId, name)
  },

  // Ask your library: the chat ({success, data|error}). send is refused
  // ({success: false, error, reason}) unless the chat is available
  chat: {
    send: (payload) => ipcRenderer.invoke('chat:send', payload),
    stop: (conversationId) => ipcRenderer.invoke('chat:stop', conversationId),
    list: () => ipcRenderer.invoke('chat:list'),
    count: () => ipcRenderer.invoke('chat:count'),
    get: (id) => ipcRenderer.invoke('chat:get', id),
    rename: (id, title) => ipcRenderer.invoke('chat:rename', id, title),
    delete: (id) => ipcRenderer.invoke('chat:delete', id),
    deleteAll: () => ipcRenderer.invoke('chat:deleteAll'),
    copyAnswer: (id, turnIndex) => ipcRenderer.invoke('chat:copyAnswer', id, turnIndex),
    export: (id) => ipcRenderer.invoke('chat:export', id),
    suggestQuestions: () => ipcRenderer.invoke('chat:suggestQuestions')
  },
  // A conversation's progress: {conversationId, type, …} (lib/api.ts ChatEvent)
  onChatEvent: (callback) => subscribe('chat-event', callback),

  // Query layer. Each returns {success, data|error}; argument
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
    dismissLocationSuggestion: (names) => ipcRenderer.invoke('locations:dismiss', names),
    // The library layout: the stored one, a suggestion and a preview for a
    // folder, what applying one would change (read-only); save (a write)
    getLayout: () => ipcRenderer.invoke('layout:get'),
    suggestLayout: (folder) => ipcRenderer.invoke('layout:suggest', folder),
    previewLayout: (folder, layout, options) => ipcRenderer.invoke('layout:preview', folder, layout, options),
    layoutDiff: (layout) => ipcRenderer.invoke('layout:diff', layout),
    saveLayout: (layout) => ipcRenderer.invoke('layout:save', layout)
  },

  // Topic consolidation proposal beside the open database ({success, data|error})
  topicsProposal: {
    get: () => ipcRenderer.invoke('topics-proposal-get'),
    reveal: () => ipcRenderer.invoke('topics-proposal-reveal'),
    discard: () => ipcRenderer.invoke('topics-proposal-discard')
  }
});
