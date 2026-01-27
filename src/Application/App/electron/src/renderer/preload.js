const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // Configuration management
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (config) => ipcRenderer.invoke('save-config', config),
  selectFolder: (title) => ipcRenderer.invoke('select-folder', title),
  selectFile: (title) => ipcRenderer.invoke('select-file', title),
  
  // Folder management
  getSubfolders: (basePath) => ipcRenderer.invoke('get-subfolders', basePath),
  updateLibraryMarkers: (options) => ipcRenderer.invoke('update-library-markers', options),

  // Indexer control
  startIndexer: (options) => ipcRenderer.invoke('start-indexer', options),
  stopIndexer: () => ipcRenderer.invoke('stop-indexer'),

  // Server control
  startServer: (port) => ipcRenderer.invoke('start-server', port),
  stopServer: () => ipcRenderer.invoke('stop-server'),
  getServerStatus: () => ipcRenderer.invoke('get-server-status'),
  testAPI: (url) => ipcRenderer.invoke('test-api', url),

  // Event listeners
  onIndexerOutput: (callback) => ipcRenderer.on('indexer-output', (event, data) => callback(data)),
  onIndexerError: (callback) => ipcRenderer.on('indexer-error', (event, data) => callback(data)),
  onIndexerComplete: (callback) => ipcRenderer.on('indexer-complete', (event, data) => callback(data)),

  onServerOutput: (callback) => ipcRenderer.on('server-output', (event, data) => callback(data)),
  onServerError: (callback) => ipcRenderer.on('server-error', (event, data) => callback(data)),
  onServerStopped: (callback) => ipcRenderer.on('server-stopped', (event, data) => callback(data)),

  onNavigate: (callback) => ipcRenderer.on('navigate', (event, screen) => callback(screen)),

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
    statistics: () => ipcRenderer.invoke('db-statistics'),
    searchTheme: (theme) => ipcRenderer.invoke('db-search-theme', theme),
    searchScripture: (reference) => ipcRenderer.invoke('db-search-scripture', reference),
    searchBook: (book) => ipcRenderer.invoke('db-search-book', book),
    searchFulltext: (query) => ipcRenderer.invoke('db-search-fulltext', query),
    themes: () => ipcRenderer.invoke('db-themes'),
    categories: () => ipcRenderer.invoke('db-categories'),
    categoryDetails: (category) => ipcRenderer.invoke('db-category-details', category),
    scriptures: () => ipcRenderer.invoke('db-scriptures'),
    series: () => ipcRenderer.invoke('db-series'),
    seriesSermons: (seriesId) => ipcRenderer.invoke('db-series-sermons', seriesId)
  }
});
