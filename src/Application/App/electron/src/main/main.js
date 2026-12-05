const { app, BrowserWindow, Menu, ipcMain, dialog, shell, nativeTheme, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const configManager = require('../utils/config');
const DatabaseService = require('../utils/databaseService');
const { IPC_HANDLERS, WRITE_HANDLERS, proposalPreview } = require('./db/queries');
const { compareWithIndex, inspectSermonFolder } = require('./library-scan');
const isDev = process.argv.includes('--dev');

// ===== Renderer selection =====
// Two renderers ship for one more release: the Svelte app (src/renderer,
// built to renderer-dist/; the default from 2.0) and the original one
// (src/renderer-legacy). Config `uiVersion` picks one; --legacy-ui and
// --new-ui override it for a single launch.
const APP_ROOT = path.join(__dirname, '../..');
const LEGACY_INDEX = path.join(APP_ROOT, 'src/renderer-legacy/index.html');
const RENDERER_INDEX = path.join(APP_ROOT, 'renderer-dist/index.html');
// Only a development run may load the renderer from a dev server
const devServerUrl = !app.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined;

function uiVersionFor(config) {
  if (process.argv.includes('--legacy-ui')) return 'legacy';
  if (process.argv.includes('--new-ui')) return 'v2';
  return config.uiVersion === 'v2' ? 'v2' : 'legacy';
}
let uiVersion = uiVersionFor(configManager.load());

// ===== Theme =====
// The theme is applied in main before the first paint: nativeTheme decides
// what prefers-color-scheme reports to the renderer (which follows it), and
// the window background matches the theme so nothing flashes.
const THEMES = ['dark', 'light', 'system'];
const BACKGROUND = { dark: '#0F1115', light: '#F6F5F2', legacy: '#F8F6F2' };

// The legacy UI has a single light look and no prefers-color-scheme rules,
// so it keeps the system setting (as before the theme setting existed);
// only the new UI follows the saved theme
function applyTheme(theme = configManager.get('theme')) {
  if (uiVersion !== 'v2') {
    nativeTheme.themeSource = 'system';
    return;
  }
  nativeTheme.themeSource = THEMES.includes(theme) ? theme : 'dark';
}

function windowBackground() {
  if (uiVersion === 'legacy') return BACKGROUND.legacy;
  return nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light;
}

// Disable hardware acceleration to prevent GPU crashes
app.disableHardwareAcceleration();

let mainWindow;
let pythonProcesses = {
  indexer: null
};
let databaseService = new DatabaseService();

const isIndexerRunning = () => pythonProcesses.indexer !== null;
// Whether the current run is a database upgrade (migrateOnly), not indexing
let indexerRunIsUpgrade = false;
let indexerTopicStep = null; // 'propose' | 'apply' while a topic step runs
// Set when the config is saved mid-run; the database is then reloaded from
// the saved config, rather than the one indexed, once the indexer exits
let configSavedDuringIndexing = false;
const sendToWindow = (channel, data) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, data);
  }
};
const INDEXER_BUSY_ERROR = 'Editing is disabled while the indexer is running';

// Create main window
function createWindow() {
  // Load saved window bounds or use defaults
  const config = configManager.load();
  const windowBounds = config.windowBounds || {
    width: 1400,
    height: 900,
    x: undefined,
    y: undefined
  };

  mainWindow = new BrowserWindow({
    width: windowBounds.width,
    height: windowBounds.height,
    x: windowBounds.x,
    y: windowBounds.y,
    minWidth: 800,
    minHeight: 600,
    show: false, // Don't show until ready
    backgroundColor: windowBackground(), // Matches the theme: no flash
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    },
    icon: path.join(__dirname, '../../build/app-icon.png')
  });

  // Links never open new Electron windows or navigate the app away:
  // web links go to the default browser, anything else is ignored
  const openExternally = (url) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
  };
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternally(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow.webContents.getURL()) {
      event.preventDefault();
      openExternally(url);
    }
  });

  // Mouse back/forward buttons (Windows, Linux) and trackpad swipes (macOS)
  // drive the renderer's history; Chromium handles the buttons on macOS
  mainWindow.on('app-command', (event, command) => {
    if (command === 'browser-backward') sendToWindow('navigate-history', 'back');
    if (command === 'browser-forward') sendToWindow('navigate-history', 'forward');
  });
  mainWindow.on('swipe', (event, direction) => {
    if (direction === 'right') sendToWindow('navigate-history', 'back');
    if (direction === 'left') sendToWindow('navigate-history', 'forward');
  });

  loadRenderer();

  // Show window when ready to prevent flashing
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  if (isDev) {
    // mainWindow.webContents.openDevTools();
  }

  // Save window bounds when resized or moved (debounced)
  let saveBoundsTimeout;
  const saveWindowBounds = () => {
    clearTimeout(saveBoundsTimeout);
    saveBoundsTimeout = setTimeout(() => {
      const bounds = mainWindow.getBounds();
      const currentConfig = configManager.load();
      currentConfig.windowBounds = bounds;
      configManager.save(currentConfig);
    }, 500); // Save 500ms after last resize/move
  };

  mainWindow.on('resize', saveWindowBounds);
  mainWindow.on('move', saveWindowBounds);

  mainWindow.on('closed', () => {
    mainWindow = null;
    // Clean up processes
    if (pythonProcesses.indexer) pythonProcesses.indexer.kill();
  });
}

// Load the selected renderer into the window. Falls back to the legacy UI
// when the new one hasn't been built (a development checkout without
// `npm run build:renderer`), saying so in the console.
// Whether the new UI can be shown: the Vite server in development, else
// the built renderer-dist
const newUiAvailable = () => Boolean(devServerUrl) || fs.existsSync(RENDERER_INDEX);

// Loads the UI for `uiVersion` (falling back to legacy when the new one isn't
// built), with the theme and window background to match
function loadRenderer() {
  if (!mainWindow) return;
  if (uiVersion === 'v2' && !newUiAvailable()) {
    console.error(`New UI not built (${RENDERER_INDEX} missing): run npm run build:renderer. Showing the legacy UI.`);
    uiVersion = 'legacy';
  }
  applyTheme();
  mainWindow.setBackgroundColor(windowBackground());
  if (uiVersion === 'v2' && devServerUrl) {
    mainWindow.loadURL(devServerUrl);
  } else if (uiVersion === 'v2') {
    mainWindow.loadFile(RENDERER_INDEX);
  } else {
    mainWindow.loadFile(LEGACY_INDEX);
  }
}

// Tell the renderer the open database changed (another file, re-indexed,
// upgraded), so views re-query instead of showing stale data
function notifyDatabaseChanged(reason) {
  sendToWindow('db-changed', { reason, connected: databaseService.isConnected() });
}

// OneDrive can replace the database file with a new one (after syncing a
// change, or bringing one from another computer). The connection would then
// read the old file and every write would fail ("attempt to write a readonly
// database"): reconnect first. Not while the indexer runs (it reopens after).
function refreshDatabaseFile() {
  if (isIndexerRunning()) return false;
  try {
    return databaseService.refreshIfReplaced();
  } catch (error) {
    console.error('[db] Could not check the database file:', error.message);
    return false;
  }
}

// IPC calls that read or write the database start by checking the file
function handleDatabase(channel, handler) {
  ipcMain.handle(channel, (...args) => {
    refreshDatabaseFile();
    return handler(...args);
  });
}

// ...and a quiet check, so the views show a file swapped in meanwhile
const DATABASE_FILE_CHECK_MS = 15000;
setInterval(() => {
  if (refreshDatabaseFile()) notifyDatabaseChanged('replaced');
}, DATABASE_FILE_CHECK_MS).unref();

// Open a connection to the configured database. This (plus the reopen after
// indexing) is the only time a connection is opened; views query through it.
async function openConfiguredDatabase() {
  const config = configManager.load();
  // Stored document paths are relative to the configured sermon folder
  databaseService.setRootFolder(config.sermonFolder);
  if (!config.databaseLocation || !fs.existsSync(config.databaseLocation)) {
    // Remember the path even though the file doesn't exist yet, so the
    // database the first index run creates is loaded when it finishes
    databaseService.close();
    databaseService.dbPath = config.databaseLocation || null;
    return false;
  }
  try {
    // open() keeps the current connection if the new file can't be opened
    await databaseService.open(config.databaseLocation);
    return true;
  } catch (error) {
    console.error('Error opening database:', error);
    return false;
  }
}

// App ready
app.on('ready', async () => {
  // The API key is kept encrypted with the OS keychain from here on; a key
  // still saved in plain text (before 2.2) is encrypted now
  configManager.setSecretStore(safeStorage);
  configManager.secureStoredKey();
  applyTheme();
  // With theme 'system' the OS can switch between light and dark later
  nativeTheme.on('updated', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(windowBackground());
  });
  await openConfiguredDatabase();
  createWindow();
  if (isDev) {
    createMenu();
    // Menu.setApplicationMenu(null);
  } else if (process.platform === 'darwin') {
    // macOS needs an app/edit menu for Cmd+Q and copy/paste shortcuts to work
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'editMenu' },
      { role: 'windowMenu' }
    ]));
  } else {
    // Remove menu in production
    Menu.setApplicationMenu(null);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// macOS: re-create the window when the dock icon is clicked and none are open
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// Create menu
function createMenu() {
  const template = [
    {
      label: 'Tools',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', role: 'reload' },
        { label: 'Toggle Dev Tools', accelerator: 'CmdOrCtrl+Shift+I', role: 'toggleDevTools' }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Dialog for selecting folders
ipcMain.handle('select-folder', async (event, title) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title,
    properties: ['openDirectory']
  });
  return result.filePaths[0] || null;
});

// Get subfolders in a directory (recursive)
ipcMain.handle('get-subfolders', async (event, basePath) => {
  
  function getNestedFolders(dir, baseDir) {
    try {
      const items = fs.readdirSync(dir, { withFileTypes: true });
      const folders = [];
      
      for (const item of items) {
        if (item.isDirectory() && !item.name.startsWith('.')) {
          const fullPath = path.join(dir, item.name);
          const relativePath = path.relative(baseDir, fullPath);
          
          folders.push({
            name: item.name,
            path: fullPath,
            relativePath: relativePath,
            depth: relativePath.split(path.sep).length - 1,
            // Marked as a series folder on disk
            isLibrary: fs.existsSync(path.join(fullPath, '.library'))
          });
          
          // Recursively get nested folders
          const nestedFolders = getNestedFolders(fullPath, baseDir);
          folders.push(...nestedFolders);
        }
      }
      
      return folders;
    } catch (error) {
      console.error('Error reading directory:', error);
      return [];
    }
  }
  
  try {
    const folders = getNestedFolders(basePath, basePath);
    return folders.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  } catch (error) {
    console.error('Error getting subfolders:', error);
    return [];
  }
});

// Update library markers (.library files)
ipcMain.handle('update-library-markers', async (event, options) => {
  
  try {
    // Add .library files
    for (const folderPath of options.toAdd) {
      const libraryFile = path.join(folderPath, '.library');
      fs.writeFileSync(libraryFile, '', 'utf8');
    }
    
    // Remove .library files
    for (const folderPath of options.toRemove) {
      const libraryFile = path.join(folderPath, '.library');
      if (fs.existsSync(libraryFile)) {
        fs.unlinkSync(libraryFile);
      }
    }
    
    return { success: true };
  } catch (error) {
    console.error('Error updating library markers:', error);
    throw error;
  }
});

// Dialog for selecting files
ipcMain.handle('select-file', async (event, title, filters) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title,
    properties: ['openFile'],
    filters: filters || [{ name: 'All Files', extensions: ['*'] }]
  });
  return result.filePaths[0] || null;
});

// Get configuration
// The new UI never receives the API key itself (publicConfig: whether one is
// saved, its last characters); the legacy UI still edits it in a text field
ipcMain.handle('get-config', async (event) => {
  if (uiVersion === 'legacy') {
    const { apiKeyEncrypted, ...config } = configManager.load();
    return config;
  }
  return configManager.publicConfig();
});

// Pick up a changed database location or sermon folder after a settings
// save. Not while the indexer runs: the close handler reloads the database
// when it exits.
async function reloadDatabaseForConfig(config) {
  if (isIndexerRunning()) {
    configSavedDuringIndexing = true;
  } else if (config.databaseLocation !== databaseService.dbPath
      || config.sermonFolder !== databaseService.rootFolder
      || !databaseService.isConnected()) {
    await openConfiguredDatabase();
    notifyDatabaseChanged('config');
  }
}

// Save configuration (legacy UI: the whole config object)
ipcMain.handle('save-config', async (event, config) => {
  // The key as typed in the legacy form (encrypted on save); an empty field
  // removes it, so a stored encrypted key isn't carried over, except one that
  // couldn't be read here (the form showed it empty, it wasn't cleared)
  const { apiKeyEncrypted, hasApiKey, apiKeyHint, apiKeyStorage, apiKeyUnreadable, ...fields } = config || {};
  if (!fields.apiKey) {
    const current = configManager.load();
    if (current.apiKeyEncrypted && !current.apiKey) fields.apiKeyEncrypted = current.apiKeyEncrypted;
  }
  const saved = configManager.save(fields);
  await reloadDatabaseForConfig(config);
  return saved;
});

// Change some settings (new UI). Main merges them into the saved config, so
// settings saved separately never overwrite each other. Returns
// {success, data: config} with the config as saved.
ipcMain.handle('update-config', async (event, changes) => {
  try {
    const config = configManager.update(changes);
    if ('theme' in changes) {
      applyTheme(config.theme);
      if (mainWindow) mainWindow.setBackgroundColor(windowBackground());
    }
    if ('databaseLocation' in changes || 'sermonFolder' in changes) {
      await reloadDatabaseForConfig(config);
    }
    return { success: true, data: configManager.publicConfig(config) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// What the renderer needs to know about the app itself
ipcMain.handle('get-app-info', async () => ({
  version: app.getVersion(),
  platform: process.platform,
  isPackaged: app.isPackaged,
  isDev,
  uiVersion,
  homeDir: app.getPath('home'),
  schemaRequired: DatabaseService.REQUIRED_SCHEMA_VERSION
}));

// Switch between the new and the legacy UI: saved, then the window reloads
ipcMain.handle('switch-ui', async (event, version) => {
  if (!['legacy', 'v2'].includes(version)) {
    return { success: false, error: 'Unknown UI version' };
  }
  if (version === 'v2' && !newUiAvailable()) {
    return { success: false, error: 'The new interface is not built in this copy of the app (run npm run build:renderer).' };
  }
  try {
    const config = configManager.load();
    if (!configManager.save({ ...config, uiVersion: version, uiVersionChosen: true })) {
      return { success: false, error: 'Could not save settings' };
    }
    uiVersion = version;
    loadRenderer();
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Prompt template operations
ipcMain.handle('get-prompt-template', async (event) => {
  return configManager.getPromptTemplate();
});

ipcMain.handle('get-default-prompt-template', async (event) => {
  return configManager.getDefaultPromptTemplate();
});

ipcMain.handle('save-prompt-template', async (event, promptText) => {
  return configManager.savePromptTemplate(promptText);
});

ipcMain.handle('reset-prompt-template', async (event) => {
  return configManager.resetPromptTemplate();
});

// List the Claude models available to an API key, newest first.
// apiKey is the value currently in the settings form (may be unsaved);
// falls back to the saved key.
ipcMain.handle('list-claude-models', async (event, apiKey) => {
  const key = apiKey || configManager.get('apiKey');
  if (!key) {
    return { success: false, error: 'Enter an API key to load models.' };
  }
  try {
    const Anthropic = require('@anthropic-ai/sdk').default;
    const client = new Anthropic({ apiKey: key });
    const models = [];
    for await (const model of client.models.list()) {
      models.push({ id: model.id, displayName: model.display_name, createdAt: model.created_at });
    }
    models.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return { success: true, models };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Run the Python indexer. Indexing and "Upgrade database" (migrateOnly) share
// this path, so both block edits while running and reopen the database after.
function launchIndexer(options) {
  const { spawn } = require('child_process');

  if (isIndexerRunning()) {
    return { success: false, error: 'The indexer is already running' };
  }

  try {
    // The API key comes from the saved settings, never from the renderer,
    // and reaches the indexer in its environment rather than on its command
    // line (where other processes could read it)
    const { anthropicApiKey: legacyKey, ...indexerOptions } = options;
    options = indexerOptions;
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
    const config = configManager.load();
    if (!options.migrateOnly) {
      // Get the prompt template and add it to options
      const promptTemplate = configManager.getPromptTemplate();
      if (promptTemplate) {
        options.promptTemplate = promptTemplate;
      }
      options.claudeModel = config.claudeModel;
      const apiKey = config.apiKey || legacyKey || '';
      if (options.enableClaudeIntegration && apiKey) {
        env.ANTHROPIC_API_KEY = apiKey;
      }
    }
    
    // Get the correct paths for Python and script based on whether app is packaged
    let pythonExe, pythonScript;
    
    if (app.isPackaged) {
      // In packaged app, use bundled Python
      pythonExe = process.platform === 'win32'
        ? path.join(process.resourcesPath, 'python', 'python.exe')
        : path.join(process.resourcesPath, 'python', 'bin', 'python3');
      pythonScript = path.join(process.resourcesPath, 'python', 'scripts', 'sermon_indexer.py');
    } else {
      // In development, prefer the repo's .venv (which has the indexer's
      // dependencies installed), falling back to system Python
      const venvPython = process.platform === 'win32'
        ? path.join(__dirname, '../../../../../..', '.venv', 'Scripts', 'python.exe')
        : path.join(__dirname, '../../../../../..', '.venv', 'bin', 'python3');
      pythonExe = fs.existsSync(venvPython)
        ? venvPython
        : (process.platform === 'win32' ? 'python' : 'python3');
      pythonScript = path.join(__dirname, '../../../..', 'Indexer/sermon_indexer.py');
    }
    
    // PYTHONDONTWRITEBYTECODE: no .pyc files in the (code-signed) app bundle
    pythonProcesses.indexer = spawn(pythonExe, [pythonScript, JSON.stringify(options)], { env });

    configSavedDuringIndexing = false;
    indexerRunIsUpgrade = !!options.migrateOnly;
    indexerTopicStep = options.proposeTopics ? 'propose' : options.applyTopics ? 'apply' : null;

    // Decode as UTF-8 streams so a character split across chunks survives
    pythonProcesses.indexer.stdout.setEncoding('utf8');
    pythonProcesses.indexer.stderr.setEncoding('utf8');

    pythonProcesses.indexer.stdout.on('data', (data) => {
      sendToWindow('indexer-output', data.toString());
    });

    pythonProcesses.indexer.stderr.on('data', (data) => {
      sendToWindow('indexer-error', data.toString());
    });

    const indexer = pythonProcesses.indexer;
    let finished = false;
    const finish = async (code, signal) => {
      if (finished) return;
      finished = true;
      // Reopen the database that was indexed (it may have been created by this
      // run) before views re-query. The indexer only counts as stopped once
      // this is done, so edits stay blocked until then.
      try {
        if (!configSavedDuringIndexing && options.databaseLocation
            && fs.existsSync(options.databaseLocation)) {
          // Show what was just indexed (the renderer may hold unsaved paths).
          // The root only changes once the open has succeeded.
          await databaseService.open(options.databaseLocation);
          // An upgrade doesn't index any folder: keep the current root
          if (!options.migrateOnly) {
            databaseService.setRootFolder(options.sermonFolder);
          }
        }
        // A save during the run (or during the reopen above) wins
        if (configSavedDuringIndexing) {
          configSavedDuringIndexing = false;
          await openConfiguredDatabase();
        }
      } catch (error) {
        console.error('Error reloading database after indexing:', error);
      } finally {
        pythonProcesses.indexer = null;
      }
      notifyDatabaseChanged(options.migrateOnly ? 'upgrade' : 'indexed');
      sendToWindow('indexer-complete', { code, signal, migrateOnly: !!options.migrateOnly });
    };

    indexer.on('close', (code, signal) => finish(code, signal));
    // e.g. the Python executable couldn't be started; 'close' may not follow
    indexer.on('error', (error) => {
      sendToWindow('indexer-error', `Indexer process error: ${error.message}\n`);
      if (indexer.pid === undefined) {
        finish(null, null);
      }
    });

    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

ipcMain.handle('start-indexer', async (event, options) => {
  return launchIndexer({ ...options, migrateOnly: false });
});

// Upgrade the open database's schema (the indexer with migrateOnly). Always
// targets the database the app has open, whose schema status was reported;
// no sermon folder is needed.
ipcMain.handle('upgrade-database', async () => {
  if (!databaseService.isConnected()) {
    return { success: false, error: 'No database is open' };
  }
  return launchIndexer({ databaseLocation: databaseService.dbPath, migrateOnly: true });
});

// Lets a (re)loaded renderer pick up a run that is already in progress
ipcMain.handle('is-indexer-running', async () => isIndexerRunning());
// Same, plus whether the run is a database upgrade, so the state is restored right
ipcMain.handle('get-indexer-status', async () => ({
  running: isIndexerRunning(),
  migrateOnly: isIndexerRunning() && indexerRunIsUpgrade,
  topicStep: isIndexerRunning() ? indexerTopicStep : null,
}));

// Stop indexer
ipcMain.handle('stop-indexer', async (event) => {
  if (pythonProcesses.indexer) {
    // The 'close' handler clears pythonProcesses.indexer once the database
    // has been reloaded; clearing it here would re-enable edits too early
    pythonProcesses.indexer.kill();
    return { success: true };
  }
  return { success: false, error: 'No indexer running' };
});

// ===== Database Service IPC Handlers =====

// Open database connection
handleDatabase('db-open', async (event, dbPath) => {
  try {
    // Stored document paths are relative to the configured sermon folder
    databaseService.setRootFolder(configManager.get('sermonFolder'));
    await databaseService.open(dbPath);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Close database connection
handleDatabase('db-close', async (event) => {
  try {
    databaseService.close();
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Check database connection status
handleDatabase('db-is-connected', async (event) => {
  return databaseService.isConnected();
});

// Health check
handleDatabase('db-health', async (event) => {
  try {
    return { success: true, data: databaseService.healthCheck() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Schema version of the open database vs. the version this app requires
handleDatabase('db-schema-status', async (event) => {
  try {
    if (!databaseService.isConnected()) {
      return { success: true, data: null };
    }
    return { success: true, data: databaseService.getSchemaStatus() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get statistics
handleDatabase('db-statistics', async (event) => {
  try {
    return { success: true, data: databaseService.getStatistics() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Search by category
handleDatabase('db-search-category', async (event, category) => {
  try {
    return { success: true, data: databaseService.searchByCategory(category) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Search by theme
handleDatabase('db-search-theme', async (event, theme) => {
  try {
    return { success: true, data: databaseService.searchByTheme(theme) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Search by scripture
handleDatabase('db-search-scripture', async (event, reference) => {
  try {
    return { success: true, data: databaseService.searchByScripture(reference) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Search by book
handleDatabase('db-search-book', async (event, book) => {
  try {
    return { success: true, data: databaseService.searchByBook(book) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Full-text search
handleDatabase('db-search-fulltext', async (event, query) => {
  try {
    return { success: true, data: databaseService.fulltextSearch(query) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get all themes
handleDatabase('db-themes', async (event) => {
  try {
    return { success: true, data: databaseService.getAllThemes() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get all categories
handleDatabase('db-categories', async (event) => {
  try {
    return { success: true, data: databaseService.getAllCategories() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get all scriptures
handleDatabase('db-scriptures', async (event) => {
  try {
    return { success: true, data: databaseService.getAllScriptures() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get all series
handleDatabase('db-series', async (event) => {
  try {
    return { success: true, data: databaseService.getAllSeries() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get series sermons
handleDatabase('db-series-sermons', async (event, seriesId) => {
  try {
    return { success: true, data: databaseService.getSeriesSermons(seriesId) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});


// Paginated sermons for infinite scroll
handleDatabase('db-sermons-page', async (event, limit, offset) => {
  try {
    return { success: true, data: databaseService.getSermonsPage(limit, offset) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Series metadata (without sermons)
handleDatabase('db-series-metadata', async (event) => {
  try {
    return { success: true, data: databaseService.getSeriesMetadata() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get sermons by series ID
handleDatabase('db-sermons-by-series', async (event, seriesId) => {
  try {
    return { success: true, data: databaseService.getSermonsBySeries(seriesId) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

handleDatabase('db-last-indexed', async (event) => {
  try {
    return { success: true, data: databaseService.getLastIndexed() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

handleDatabase('db-sermon-details', async (event, sermonId) => {
  try {
    return { success: true, data: databaseService.getSermonDetails(sermonId) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

handleDatabase('db-update-sermon', async (event, sermonId, updates) => {
  // Edits go to sermon_overrides, which the indexer never writes, but stay
  // blocked while it runs: a --reindex run deletes sermons (and so their
  // overrides), and the connection is reopened when the run ends
  if (isIndexerRunning()) {
    return { success: false, error: INDEXER_BUSY_ERROR };
  }
  try {
    databaseService.updateSermon(sermonId, updates);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Drop a user's edit of one field (back to the indexed value)
handleDatabase('db-revert-sermon-field', async (event, sermonId, field) => {
  if (isIndexerRunning()) {
    return { success: false, error: INDEXER_BUSY_ERROR };
  }
  try {
    return { success: true, data: databaseService.revertSermonField(sermonId, field) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

handleDatabase('db-toggle-archive', async (event, sermonId) => {
  if (isIndexerRunning()) {
    return { success: false, error: INDEXER_BUSY_ERROR };
  }
  try {
    const newStatus = databaseService.toggleArchive(sermonId);
    return { success: true, data: newStatus };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// ===== Query layer (new UI; shapes in src/main/db/queries/types.js) =====
// search:query, scripture:*, sermons:*, series:list, locations:list,
// stats:overview: read-only, same {success, data|error} envelope as above
for (const [channel, handler] of Object.entries(IPC_HANDLERS)) {
  handleDatabase(channel, async (event, ...args) => {
    try {
      return { success: true, data: handler(databaseService, ...args) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });
}

// Writes for the new UI (sermons:update, sermons:revert, sermons:setArchived):
// blocked while the indexer runs, like the legacy edit channels
for (const [channel, handler] of Object.entries(WRITE_HANDLERS)) {
  handleDatabase(channel, async (event, ...args) => {
    if (isIndexerRunning()) {
      return { success: false, error: INDEXER_BUSY_ERROR };
    }
    try {
      return { success: true, data: handler(databaseService, ...args) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });
}

// ===== Topic consolidation proposal =====
// The indexer writes it beside the open database (proposeTopics) and applies
// it from there (applyTopics); the renderer only previews, reveals or
// discards it, and never names the path.
function proposalFile() {
  if (!databaseService.isConnected() || !databaseService.dbPath) {
    throw new Error('No database is open');
  }
  const parsed = path.parse(databaseService.dbPath);
  return path.join(parsed.dir, `${parsed.name}.topic_proposal.json`);
}

ipcMain.handle('topics-proposal-get', async () => {
  try {
    const file = proposalFile();
    if (!fs.existsSync(file)) {
      return { success: true, data: { exists: false, path: file } };
    }
    const modifiedAt = fs.statSync(file).mtime.toISOString();
    let proposal;
    try {
      proposal = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      return { success: true, data: { exists: true, path: file, modifiedAt, preview: null, error: `Not valid JSON: ${error.message}` } };
    }
    try {
      return { success: true, data: { exists: true, path: file, modifiedAt, preview: proposalPreview(databaseService, proposal), error: null } };
    } catch (error) {
      return { success: true, data: { exists: true, path: file, modifiedAt, preview: null, error: error.message } };
    }
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('topics-proposal-reveal', async () => {
  try {
    const file = proposalFile();
    if (!fs.existsSync(file)) throw new Error('There is no proposal file');
    shell.showItemInFolder(file);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('topics-proposal-discard', async () => {
  if (isIndexerRunning()) {
    return { success: false, error: INDEXER_BUSY_ERROR };
  }
  try {
    const file = proposalFile();
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// ===== The sermon folder and database files =====

// New, changed and missing documents since the last index run (Overview).
// null when there is no library to compare with.
handleDatabase('library-changes', async () => {
  try {
    // The folder the open database resolves its paths against (the config's
    // can be newer while an indexing run holds the old one)
    const root = databaseService.rootFolder || configManager.get('sermonFolder');
    if (!databaseService.isConnected() || !root || !fs.existsSync(root)) {
      return { success: true, data: null };
    }
    if (isIndexerRunning()) return { success: false, error: 'The indexer is running: check again when it finishes' };
    const sermons = databaseService.queryAll('SELECT filepath, file_hash, last_modified, archived FROM sermons');
    const result = await compareWithIndex(root, sermons, (stored) => databaseService.resolveDocumentPath(stored), {
      claude: !!configManager.get('enableClaudeIntegration'),
    });
    return { success: true, data: { ...result, checkedAt: new Date().toISOString() } };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// A folder about to be chosen as the sermon folder (first-run setup)
ipcMain.handle('inspect-sermon-folder', async (event, folder) => {
  try {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('Not a full path');
    return { success: true, data: await inspectSermonFolder(folder) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Is this file a Preach It library database? Opened read-only, never changed.
ipcMain.handle('inspect-database', async (event, file) => {
  try {
    if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Not a full path');
    if (!fs.existsSync(file)) return { success: true, data: { exists: false, valid: false } };
    return { success: true, data: { exists: true, ...DatabaseService.inspect(file) } };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Save dialog for a new library database (first-run setup, Settings)
ipcMain.handle('choose-new-database', async (event, defaultFolder) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Create a library database',
    defaultPath: path.join(typeof defaultFolder === 'string' && defaultFolder ? defaultFolder : app.getPath('documents'), 'sermon_index.db'),
    filters: [{ name: 'Library database', extensions: ['db'] }],
    properties: ['createDirectory'],
  });
  return result.canceled ? null : result.filePath || null;
});

// ===== Sermon documents =====
// Keyed by sermon id: the path is resolved here from the database, so the
// renderer can only open documents that are in the library.
function resolveSermonDocument(sermonId) {
  const sermon = databaseService.getSermonDetails(sermonId);
  if (!sermon) {
    throw new Error('Sermon not found');
  }
  if (!sermon.absolute_path || !fs.existsSync(sermon.absolute_path)) {
    throw new Error(`Document not found: ${sermon.absolute_path || sermon.filepath}`);
  }
  // Only ever hand Word documents to the OS, whatever the database says
  if (!/\.(docx?|docm)$/i.test(sermon.absolute_path)) {
    throw new Error('Not a Word document');
  }
  return sermon.absolute_path;
}

ipcMain.handle('open-document', async (event, sermonId) => {
  try {
    const error = await shell.openPath(resolveSermonDocument(sermonId));
    return error ? { success: false, error } : { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('reveal-document', async (event, sermonId) => {
  try {
    shell.showItemInFolder(resolveSermonDocument(sermonId));
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Handle any uncaught exceptions
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
});
