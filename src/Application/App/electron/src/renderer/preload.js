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
  }
});
