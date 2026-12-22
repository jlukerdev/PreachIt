const { app, BrowserWindow, Menu, ipcMain, dialog, shell, nativeTheme, safeStorage, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');
const configManager = require('../utils/config');
const DatabaseService = require('../utils/databaseService');
const { IPC_HANDLERS, WRITE_HANDLERS, proposalPreview } = require('./db/queries');
const { refuseLeavingManaged } = require('./db/queries/layout');
const { localToday } = require('./db/queries/common');
const { compareWithIndex } = require('./library-scan');
const { getStoredLayout } = require('./db/layout-store');
const { validate: validateLayout } = require('./library-layout');
const { isOpenableDocument } = require('./sermon-files');
const { createChatStore } = require('./chat/store');
const { createChatService } = require('./chat/service');
const { createLibrary } = require('./library');
const { inspectLibraryFolder, createLibraryIn } = require('./library/folder');
const { createInbox } = require('./library/inbox');
const { createRefile } = require('./library/refile');
const { createLibraryLock } = require('./library/lock');
const { createMigration } = require('./migration');
const { runIndexer } = require('./migration/run-indexer');
const isDev = process.argv.includes('--dev');

// ===== Renderer =====
// The Svelte app (src/renderer), built by Vite to renderer-dist/; `npm run
// dev` serves it from the Vite dev server instead.
const APP_ROOT = path.join(__dirname, '../..');
const RENDERER_INDEX = path.join(APP_ROOT, 'renderer-dist/index.html');
// Only a development run may load the renderer from a dev server
const devServerUrl = !app.isPackaged ? process.env.VITE_DEV_SERVER_URL : undefined;

// ===== Theme =====
// The theme is applied in main before the first paint: nativeTheme decides
// what prefers-color-scheme reports to the renderer (which follows it), and
// the window background matches the theme so nothing flashes.
const THEMES = ['dark', 'light', 'system'];
const BACKGROUND = { dark: '#0F1115', light: '#F6F5F2' };

function applyTheme(theme = configManager.get('theme')) {
  nativeTheme.themeSource = THEMES.includes(theme) ? theme : 'dark';
}

function windowBackground() {
  return nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light;
}

// Disable hardware acceleration to prevent GPU crashes
app.disableHardwareAcceleration();

let mainWindow;
let pythonProcesses = {
  indexer: null
};
let databaseService = new DatabaseService();

// Held by an indexer run, a file operation, a restore or a new library: one at a time, and
// the app's own edits are refused meanwhile
const libraryLock = createLibraryLock();
const library = createLibrary({
  database: databaseService,
  lock: libraryLock,
  configDir: configManager.configDir,
  report: (problems) => showFileProblems(problems),
});
// From the moment a run is asked for (a backup may come first) until the
// database is open again after it
const isIndexerRunning = () => libraryLock.holder() === 'indexer';
// Stop was pressed (or the window closed) before the indexer had started
let stopBeforeStart = false;
// Whether the current run is a database upgrade (migrateOnly), not indexing
let indexerRunIsUpgrade = false;
let indexerTopicStep = null; // 'propose' | 'apply' while a topic step runs
let indexerRunKind = null; // 'reapply-layout' | null: what a reloaded renderer shows
const sendToWindow = (channel, data) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, data);
  }
};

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
    else if (isIndexerRunning()) stopBeforeStart = true;
  });
}

// Load the interface: the Vite server in development, else the built
// renderer-dist. A development checkout that was never built (no `npm run
// build:renderer`) has nothing to show: say so and quit.
function loadRenderer() {
  if (!mainWindow) return;
  if (devServerUrl) {
    mainWindow.loadURL(devServerUrl);
  } else if (fs.existsSync(RENDERER_INDEX)) {
    mainWindow.loadFile(RENDERER_INDEX);
  } else {
    dialog.showErrorBox('Preach It',
      `The interface isn’t built (${RENDERER_INDEX} is missing). Run npm run build:renderer, or start it with npm run dev.`);
    app.quit();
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
// (or synced in at last, or a library folder that went away or came back),
// and after midnight, when a planned sermon may have become a preached one
const DATABASE_FILE_CHECK_MS = 15000;
let shownDay = localToday();
setInterval(async () => {
  if (libraryLock.holder()) return;
  const before = shownProblem;
  let changed = refreshDatabaseFile();
  if (await openIfThere()) changed = true;
  if (await ensureInbox()) changed = true;
  if (libraryStatus().problem !== before) changed = true;
  const day = localToday();
  if (day !== shownDay) changed = true;
  shownDay = day;
  if (changed) notifyDatabaseChanged('replaced');
}, DATABASE_FILE_CHECK_MS).unref();

// Open a connection to the configured database. This (plus the reopen after
// indexing) is the only time a connection is opened; views query through it.
async function openConfiguredDatabase() {
  const config = configManager.load();
  const file = configManager.databasePath(config);
  // Stored document paths are relative to the library folder
  databaseService.setRootFolder(config.sermonFolder);
  if (!file || !fs.existsSync(file)) {
    // It may not have synced yet: openIfThere() opens it when it has
    databaseService.close();
    databaseService.dbPath = file;
    return false;
  }
  try {
    // open() keeps the current connection if the new file can't be opened
    await databaseService.open(file);
    return true;
  } catch (error) {
    console.error('Error opening database:', error);
    return false;
  }
}

// The library's database wasn't there (or couldn't be opened) and now it is
async function openIfThere() {
  if (libraryLock.holder() || databaseService.isConnected()) return false;
  const file = configManager.databasePath();
  if (!file || !fs.existsSync(file) || !(await openConfiguredDatabase())) return false;
  await settleLibrary();
  return true;
}

// Problem last told to the window, so a change in it is noticed
let shownProblem = null;
function libraryStatus() {
  const status = library.status({ ownDatabase: !!configManager.get('databaseLocation') });
  shownProblem = status.problem;
  return status;
}

// Set when the open library's Inbox was gone and has been made again, until the window has said so
let inboxRecreated = false;
async function ensureInbox() {
  try {
    if (!(await library.ensureInbox())) return false;
    inboxRecreated = true;
    return true;
  } catch (error) {
    showFileProblems([error.message]);
    return false;
  }
}

// Files an interrupted operation left where the user has to look, or that
// can't be put back yet. Each is shown once.
const shownProblems = new Set();
function showFileProblems(problems) {
  const news = problems.filter((p) => !shownProblems.has(p));
  if (!news.length) return;
  news.forEach((p) => shownProblems.add(p));
  dialog.showMessageBox({
    type: 'warning', message: 'Files in your library need attention', detail: news.join('\n\n'),
  }).catch((error) => console.error('[library]', news, error));
}

// Settle file changes the app was stopped in the middle of, see to the Inbox,
// then make today's backup. After every open; only for a managed library.
async function settleLibrary() {
  try {
    showFileProblems(await library.settle());
  } catch (error) {
    console.error('[library] Could not check for unfinished file changes:', error);
  }
  await ensureInbox();
  void backupIfDue();
}

async function backupIfDue() {
  try {
    await library.backupIfDue();
  } catch (error) {
    console.error('[library] Could not back up the database:', error);
  }
}

// ...and for an app left open for days
const BACKUP_CHECK_MS = 60 * 60 * 1000;
setInterval(backupIfDue, BACKUP_CHECK_MS).unref();

// App ready
app.on('ready', async () => {
  // The API key is kept encrypted with the OS keychain from here on; a key
  // still saved in plain text (before 2.2) is encrypted now
  await configManager.setSecretStore(safeStorage);
  await configManager.secureStoredKey();
  applyTheme();
  // With theme 'system' the OS can switch between light and dark later
  nativeTheme.on('updated', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(windowBackground());
  });
  await openConfiguredDatabase();
  await settleLibrary();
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

// Quitting while Claude answers: stop it and save what there is first. While
// files are being moved or a backup restored: let that finish (cut short, the
// next start settles it).
let readyToQuit = false;
app.on('before-quit', (event) => {
  const movingFiles = libraryLock.holder() !== null && !isIndexerRunning();
  if (readyToQuit || !(chatService.isRunning() || movingFiles)) return;
  event.preventDefault();
  readyToQuit = true;
  if (chatService.isRunning()) chatService.stop();
  // It goes on from there the next time
  if (migration.isRunning()) void migration.stop();
  const within = (ms, done) => Promise.race([done, new Promise((resolve) => setTimeout(resolve, ms))]);
  Promise.all([
    within(3000, chatService.idle()),
    movingFiles ? within(15000, libraryLock.idle()) : null,
  ]).finally(() => app.quit());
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
    properties: ['openDirectory', 'createDirectory']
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

// Get configuration. The renderer never receives the API key itself
// (publicConfig: whether one is saved, its last characters)
ipcMain.handle('get-config', async () => configManager.publicConfig());

// Change some settings. Main merges them into the saved config, so
// settings saved separately never overwrite each other. Returns
// {success, data: config} with the config as saved.
ipcMain.handle('update-config', async (event, changes) => {
  try {
    // Never another folder in the middle of a run
    if ('sermonFolder' in changes && libraryLock.busy()) throw new Error(libraryLock.busy());
    const before = configManager.load();
    const config = await configManager.update(changes);
    // Claude turned off or the key cleared: stop a chat that is answering
    chatService.configChanged(before, config);
    if ('theme' in changes) {
      applyTheme(config.theme);
      if (mainWindow) mainWindow.setBackgroundColor(windowBackground());
    }
    if ('sermonFolder' in changes) {
      await openConfiguredDatabase();
      await settleLibrary();
      notifyDatabaseChanged('config');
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
  homeDir: app.getPath('home'),
  schemaRequired: DatabaseService.REQUIRED_SCHEMA_VERSION
}));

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

// How to run the indexer: the bundled Python in a packaged app; in development
// the repo's .venv (which has the indexer's dependencies), else the system's.
// Its options go last, as JSON.
function indexerCommand() {
  const windows = process.platform === 'win32';
  // PYTHONDONTWRITEBYTECODE: no .pyc files in the (code-signed) app bundle
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  if (app.isPackaged) {
    const python = path.join(process.resourcesPath, 'python');
    return {
      command: windows ? path.join(python, 'python.exe') : path.join(python, 'bin', 'python3'),
      args: [path.join(python, 'scripts', 'sermon_indexer.py')],
      env,
    };
  }
  const venv = path.join(__dirname, '../../../../../..', '.venv', ...(windows ? ['Scripts', 'python.exe'] : ['bin', 'python3']));
  return {
    command: fs.existsSync(venv) ? venv : windows ? 'python' : 'python3',
    args: [path.join(__dirname, '../../../..', 'Indexer/sermon_indexer.py')],
    env,
  };
}

// What an indexing run needs besides its options: the saved prompt, the model,
// and the API key, which reaches the indexer in its environment rather than on
// its command line, where other processes could read it
function withClaudeSettings(options, env) {
  const config = configManager.load();
  const promptTemplate = configManager.getPromptTemplate();
  if (options.enableClaudeIntegration && config.apiKey) env.ANTHROPIC_API_KEY = config.apiKey;
  return { ...options, ...(promptTemplate ? { promptTemplate } : {}), claudeModel: config.claudeModel };
}

// The database of a new, empty managed library, made by the indexer (which
// has the schema)
function makeLibraryDatabase(file) {
  const { command, args, env } = indexerCommand();
  const options = { databaseLocation: file, migrateOnly: true, createDatabase: true, libraryLayout: validateLayout({ version: 1, mode: 'managed' }) };
  return new Promise((resolve, reject) => {
    execFile(command, [...args, JSON.stringify(options)], { env, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) return resolve();
      console.error('[library] Could not make a database:', error.message, stdout, stderr);
      reject(new Error('The library database couldn’t be made. Try again, or reinstall Preach It if it keeps happening'));
    });
  });
}

// Run the Python indexer. Indexing and "Upgrade database" (migrateOnly) share
// this path, so both block edits while running and reopen the database after.
async function launchIndexer(options) {
  if (isIndexerRunning()) {
    return { success: false, error: 'The indexer is already running' };
  }
  if (libraryLock.busy()) {
    return { success: false, error: libraryLock.busy() };
  }

  const release = libraryLock.acquire('indexer');
  stopBeforeStart = false;
  // Nothing was started
  const abandon = () => {
    pythonProcesses.indexer = null;
    release();
  };
  indexerRunIsUpgrade = !!options.migrateOnly;
  indexerTopicStep = options.proposeTopics ? 'propose' : options.applyTopics ? 'apply' : null;
  indexerRunKind = options.reapplyLayout ? 'reapply-layout' : null;

  try {
    await library.beforeIndexing(options);
    if (stopBeforeStart) {
      abandon();
      sendToWindow('indexer-complete', { code: null, signal: null, migrateOnly: !!options.migrateOnly });
      return { success: true };
    }

    // The API key comes from the saved settings: one sent by the renderer is dropped
    const { anthropicApiKey, ...indexerOptions } = options;
    const { command, args, env } = indexerCommand();
    options = indexerOptions.migrateOnly ? indexerOptions : withClaudeSettings(indexerOptions, env);

    pythonProcesses.indexer = spawn(command, [...args, JSON.stringify(options)], { env });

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
      // Reopen the database before views re-query. The indexer only counts as
      // stopped once this is done, so edits stay blocked until then.
      try {
        await openConfiguredDatabase();
      } finally {
        pythonProcesses.indexer = null;
        release();
      }
      await settleLibrary();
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
    abandon();
    return { success: false, error: error.message };
  }
}

// Always the library in the settings, whatever the options say. The indexer
// would make a database that isn't there: a second library, if the first has
// only not synced yet
ipcMain.handle('start-indexer', async (event, options) => {
  const config = configManager.load();
  const databaseLocation = configManager.databasePath(config);
  if (!databaseLocation) return { success: false, error: 'Choose your library folder first' };
  if (!fs.existsSync(databaseLocation)) {
    return { success: false, error: `The library database isn’t there: ${databaseLocation}. If it is in a synced folder, wait until it has synced` };
  }
  try {
    if (options.libraryLayout && databaseService.isConnected()) refuseLeavingManaged(databaseService, validateLayout(options.libraryLayout));
  } catch (error) {
    return { success: false, error: error.message };
  }
  return launchIndexer({ ...options, sermonFolder: config.sermonFolder, databaseLocation, migrateOnly: false });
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

// Lets a (re)loaded renderer pick up a run that is already in progress, and
// whether it is a database upgrade or a topic step, so the state is restored right
ipcMain.handle('get-indexer-status', async () => ({
  running: isIndexerRunning(),
  migrateOnly: isIndexerRunning() && indexerRunIsUpgrade,
  topicStep: isIndexerRunning() ? indexerTopicStep : null,
  kind: isIndexerRunning() ? indexerRunKind : null,
}));

// Stop indexer
ipcMain.handle('stop-indexer', async (event) => {
  if (pythonProcesses.indexer) {
    // The 'close' handler clears pythonProcesses.indexer once the database
    // has been reloaded; clearing it here would re-enable edits too early
    pythonProcesses.indexer.kill();
    return { success: true };
  }
  // Still backing up before it starts: it won't
  if (isIndexerRunning()) {
    stopBeforeStart = true;
    return { success: true };
  }
  return { success: false, error: 'No indexer running' };
});

// ===== Database status =====

handleDatabase('db-is-connected', async () => databaseService.isConnected());

// Schema version of the open database vs. the version this app requires
handleDatabase('db-schema-status', async () => {
  try {
    if (!databaseService.isConnected()) {
      return { success: true, data: null };
    }
    return { success: true, data: databaseService.getSchemaStatus() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

handleDatabase('db-last-indexed', async () => {
  try {
    return { success: true, data: databaseService.getLastIndexed() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// ===== Query layer (shapes in src/main/db/queries/types.js) =====
// search:query, scripture:*, sermons:*, series:list, locations:*,
// stats:overview, topics:*, layout:*: read-only, same {success, data|error} envelope as above
for (const [channel, handler] of Object.entries(IPC_HANDLERS)) {
  handleDatabase(channel, async (event, ...args) => {
    try {
      return { success: true, data: await handler(databaseService, ...args) };
    } catch (error) {
      return { success: false, error: error.message };
    }
  });
}

// Writes (sermons:*, topics:*, groups:*, suggestions:*, locations:merge|separate|dismiss, layout:save):
// blocked while the indexer runs, or files are being moved
for (const [channel, handler] of Object.entries(WRITE_HANDLERS)) {
  handleDatabase(channel, async (event, ...args) => {
    if (libraryLock.busy()) {
      return { success: false, error: libraryLock.busy() };
    }
    try {
      return { success: true, data: await handler(databaseService, ...args) };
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
  if (libraryLock.busy()) {
    return { success: false, error: libraryLock.busy() };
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
    const root = databaseService.rootFolder;
    if (!databaseService.isConnected() || !root || !fs.existsSync(root)) {
      return { success: true, data: null };
    }
    if (isIndexerRunning()) return { success: false, error: 'The indexer is running: check again when it finishes' };
    const sermons = databaseService.queryAll('SELECT filepath, file_hash, last_modified, archived, additional_metadata FROM sermons');
    // The documents the next run reads are the ones the library's layout places
    const { layout } = getStoredLayout(databaseService);
    const result = await compareWithIndex(root, sermons, (stored) => databaseService.resolveDocumentPath(stored), {
      claude: !!configManager.get('enableClaudeIntegration'),
      layout,
    });
    return { success: true, data: { ...result, checkedAt: new Date().toISOString() } };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// ===== The library folder (src/main/library/folder.js) =====

// The open library: {kind, folder, problem, inboxRecreated}. Opens it first
// if it has synced in since; inboxRecreated is said once.
ipcMain.handle('library-status', async () => {
  try {
    await openIfThere();
    const data = { ...libraryStatus(), inboxRecreated };
    inboxRecreated = false;
    return { success: true, data };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

const currentFolder = () => configManager.get('sermonFolder') || null;

function requireFullPath(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('Not a full path');
}

// What a folder is, before it is opened or a library is made in it. Changes nothing.
ipcMain.handle('inspect-library-folder', async (event, folder) => {
  try {
    requireFullPath(folder);
    return { success: true, data: await inspectLibraryFolder(folder, { current: currentFolder() }) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Change which library the settings name, and open it. If it can't be opened,
// the settings and the open library stay as they were.
async function switchLibrary(change) {
  const { sermonFolder, databaseLocation, olderLibrary } = configManager.load();
  change();
  if (await openConfiguredDatabase()) return;
  configManager.save({ ...configManager.load(), sermonFolder, databaseLocation, olderLibrary });
  await openConfiguredDatabase();
  throw new Error('The library database couldn’t be opened. If the folder is synced, it may still be syncing');
}

// These resolve with the settings as saved
ipcMain.handle('open-library', async (event, folder) => {
  try {
    requireFullPath(folder);
    const { kind } = await inspectLibraryFolder(folder, { current: currentFolder() });
    if (kind !== 'library') throw new Error('There is no library Preach It can open in this folder');
    if (libraryLock.busy()) throw new Error(libraryLock.busy());
    await switchLibrary(() => configManager.openLibrary(folder));
    await settleLibrary();
    notifyDatabaseChanged('config');
    return { success: true, data: configManager.publicConfig() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Back to the older library the user left for a managed one
ipcMain.handle('reopen-older-library', async () => {
  try {
    if (libraryLock.busy()) throw new Error(libraryLock.busy());
    await switchLibrary(() => configManager.reopenOlderLibrary());
    await settleLibrary();
    notifyDatabaseChanged('config');
    return { success: true, data: configManager.publicConfig() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('create-library', async (event, folder) => {
  try {
    requireFullPath(folder);
    const release = libraryLock.acquire('create');
    try {
      await createLibraryIn(folder, { makeDatabase: makeLibraryDatabase, current: currentFolder() });
      await switchLibrary(() => configManager.openLibrary(folder));
    } finally {
      release();
    }
    await settleLibrary();
    notifyDatabaseChanged('config');
    return { success: true, data: configManager.publicConfig() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// A handler as the renderer calls it: {success, data|error}
const enveloped = (handler) => async (event, ...args) => {
  try {
    return { success: true, data: await handler(...args) };
  } catch (error) {
    return { success: false, error: error.message };
  }
};

// ===== Bringing an old library into the managed structure (src/main/migration) =====
// By copying it into a new folder; the old one is never changed. Long steps
// are started here and tell of their progress as migration-changed.

const migration = createMigration({
  configDir: configManager.configDir,
  lock: libraryLock,
  current: () => {
    const config = configManager.load();
    const { kind } = libraryStatus();
    return { folder: config.sermonFolder || null, database: configManager.databasePath(config), old: kind === 'old' };
  },
  runIndexer: (options, { claude, ...hooks }) => {
    const { command, args, env } = indexerCommand();
    const all = options.migrateOnly || options.reapplyLayout ? options : withClaudeSettings({ ...options, enableClaudeIntegration: claude }, env);
    return runIndexer({ command, args, env }, all, hooks);
  },
  openLibrary: async (folder) => {
    await switchLibrary(() => configManager.openLibrary(folder));
    await configManager.update({ setupComplete: true });
  },
  emit: (status) => sendToWindow('migration-changed', status),
});

ipcMain.handle('migration:status', enveloped(() => migration.status()));
// folder: one the user chose; without it, the open older library
ipcMain.handle('migration:begin', enveloped((folder) => {
  if (folder) requireFullPath(folder);
  return migration.begin(folder || null);
}));
ipcMain.handle('migration:setLayout', enveloped((layout) => migration.setLayout(layout)));
ipcMain.handle('migration:refresh', enveloped((keep) => migration.refresh(keep === true)));
ipcMain.handle('migration:prepare', enveloped((claude) => {
  if (claude && !configManager.get('apiKey')) throw new Error('Save an API key first, or go on without Claude');
  return migration.prepare({ claude: claude === true });
}));
ipcMain.handle('migration:plan', enveloped(() => migration.plan()));
ipcMain.handle('migration:decide', enveloped((changes) => migration.decide(changes)));
ipcMain.handle('migration:setTarget', enveloped((folder) => migration.setTarget(folder)));
ipcMain.handle('migration:copy', enveloped(async (signature) => {
  const status = await migration.copy(signature);
  void migration.idle().then(async () => {
    if (migration.status()?.step !== 'done') return;
    await settleLibrary();
    notifyDatabaseChanged('config');
  });
  return status;
}));
ipcMain.handle('migration:stop', enveloped(() => migration.stop()));
ipcMain.handle('migration:back', enveloped(() => migration.back()));
ipcMain.handle('migration:discard', enveloped(() => migration.discard()));
// The old or the new folder, in Finder or Explorer
ipcMain.handle('migration:show', enveloped(async (which) => {
  const status = migration.status();
  const folder = which === 'new' ? status?.target : status?.folder;
  const problem = folder ? await shell.openPath(folder) : 'There is no folder to show';
  if (problem) throw new Error(problem);
  return null;
}));

// ===== Database backups (a managed library's: src/main/library) =====

handleDatabase('library-backups', async () => {
  try {
    return { success: true, data: await library.listBackups() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// id: one of library-backups'. data: {problems}, what couldn't be settled after it
handleDatabase('restore-backup', async (event, id) => {
  try {
    return { success: true, data: { problems: await library.restoreBackup(id) } };
  } catch (error) {
    return { success: false, error: error.message };
  } finally {
    // Also when it failed: the database was perhaps closed and opened again
    notifyDatabaseChanged('restored');
  }
});

// ===== The inbox of a managed library (src/main/library/inbox.js) =====

const inbox = createInbox({
  database: databaseService,
  library,
  // Whether 3/4/2025 is in March or April, as this computer writes dates
  dateOrder: () => {
    const parts = new Intl.DateTimeFormat(app.getSystemLocale() || undefined).formatToParts(new Date());
    return parts.find((p) => p.type === 'day' || p.type === 'month')?.type === 'day' ? 'DMY' : 'MDY';
  },
});

handleDatabase('inbox:list', enveloped(() => inbox.list()));
// What to fill the form in with, for an entry of inbox:list and one of its documents
handleDatabase('inbox:suggest', enveloped((id, document) => inbox.suggest(id, document)));
// Where a filled-in form would put the sermon; changes nothing
handleDatabase('inbox:destination', enveloped((request) => inbox.destination(request)));
// Refused while the indexer runs or files are being moved (library.runOperation)
handleDatabase('inbox:file', enveloped((request) => inbox.file(request)));
handleDatabase('inbox:undo', enveloped((undoId) => inbox.undo(undoId)));
handleDatabase('inbox:show', enveloped(async () => {
  const problem = await shell.openPath(await inbox.folder());
  if (problem) throw new Error(problem);
  return null;
}));

// ===== Filed sermons of a managed library (src/main/library/refile.js) =====
// The extra files kept with a sermon or a series; moving a sermon, renaming a
// series. A file is named by its sermon (or series) and its name in that
// folder, and looked up there; one to add is chosen in a dialog here. So the
// renderer never says which file on the computer is meant. Changes are refused
// while the indexer runs or files are being moved (library.runOperation).

const refile = createRefile({ database: databaseService, library });

handleDatabase('sermons:files', enveloped((id) => refile.files('sermon', id)));
handleDatabase('series:files', enveloped((id) => refile.files('series', id)));
// kind: 'sermon' | 'series'. False when the user decided against it
handleDatabase('files:open', enveloped(async (kind, id, name) => {
  const { file, mayRun } = await refile.fileOf(kind, id, name);
  if (mayRun) {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      message: `Open “${path.basename(file)}”?`,
      detail: 'It may be a program or a script, which can change things on this computer. Open it only if you know what it is.',
      buttons: ['Cancel', 'Open'],
      defaultId: 0,
      cancelId: 0,
    });
    if (response !== 1) return false;
  }
  const problem = await shell.openPath(file);
  if (problem) throw new Error(problem);
  return true;
}));
handleDatabase('files:reveal', enveloped(async (kind, id, name) => {
  shell.showItemInFolder((await refile.fileOf(kind, id, name)).file);
  return null;
}));
// {document, added}, or null when nothing was chosen
handleDatabase('sermons:addFiles', enveloped(async (id) => {
  if (libraryLock.busy()) throw new Error(libraryLock.busy());
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: 'Add files to this sermon', buttonLabel: 'Add', properties: ['openFile', 'multiSelections'],
  });
  return canceled || !filePaths.length ? null : refile.add(id, filePaths);
}));
handleDatabase('sermons:moveForm', enveloped((id) => refile.form(id)));
handleDatabase('sermons:moveDestination', enveloped((request) => refile.destination(request)));
handleDatabase('sermons:move', enveloped((request) => refile.move(request)));
handleDatabase('series:renameDestination', enveloped((id, name) => refile.renameDestination(id, name)));
handleDatabase('series:rename', enveloped((id, name) => refile.renameSeries(id, name)));

// ===== Sermon documents =====
// Keyed by sermon id: the path is resolved here from the database, so the
// renderer can only open documents that are in the library.
function resolveSermonDocument(sermonId) {
  const { filepath, absolutePath } = databaseService.documentPath(sermonId);
  if (!absolutePath || !fs.existsSync(absolutePath)) {
    throw new Error(`Document not found: ${absolutePath || filepath}`);
  }
  // Only ever hand Word documents to the OS, whatever the database says
  if (!isOpenableDocument(absolutePath)) {
    throw new Error('Not a Word document');
  }
  return absolutePath;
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

// ===== Ask your library (src/main/chat) =====
// Chats are stored under the config folder, never in the library database.
// chat:send is refused unless the chat is available (chatStatus); the API key
// goes from the saved config straight to the SDK client here, never over IPC.
// Progress streams to the window as chat-event ({conversationId, type, …}).
const chatService = createChatService({
  loadConfig: () => configManager.load(),
  store: createChatStore(path.join(configManager.configDir, 'chats')),
  emit: (event) => sendToWindow('chat-event', event),
  createClient: (apiKey) => {
    const Anthropic = require('@anthropic-ai/sdk').default;
    return new Anthropic({ apiKey });
  },
  // Every tool call checks the file first, as the database IPC calls do
  database: () => {
    refreshDatabaseFile();
    return databaseService;
  },
});

ipcMain.handle('chat:send', async (event, payload) => chatService.send(payload));
ipcMain.handle('chat:stop', async (event, conversationId) => chatService.stop(conversationId));
ipcMain.handle('chat:list', async () => chatService.list());
ipcMain.handle('chat:count', async () => chatService.count());
ipcMain.handle('chat:get', async (event, id) => chatService.get(id));
ipcMain.handle('chat:rename', async (event, id, title) => chatService.rename(id, title));
ipcMain.handle('chat:delete', async (event, id) => chatService.delete(id));
ipcMain.handle('chat:deleteAll', async () => chatService.deleteAll());
ipcMain.handle('chat:suggestQuestions', async () => chatService.suggestQuestions());
// Copy answer: the Markdown goes to the clipboard from here
ipcMain.handle('chat:copyAnswer', async (event, id, turnIndex) => {
  const result = chatService.answerMarkdown(id, turnIndex);
  if (!result.success) return result;
  clipboard.writeText(result.data);
  return { success: true, data: true };
});
// Export chat: a Markdown file where the user chooses ({success, data: path|null})
ipcMain.handle('chat:export', async (event, id) => {
  const result = chatService.chatMarkdown(id);
  if (!result.success) return result;
  try {
    const chosen = await dialog.showSaveDialog(mainWindow, {
      title: 'Export chat',
      defaultPath: path.join(app.getPath('documents'), result.data.fileName),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
      properties: ['createDirectory'],
    });
    if (chosen.canceled || !chosen.filePath) return { success: true, data: null };
    fs.writeFileSync(chosen.filePath, result.data.markdown, 'utf8');
    return { success: true, data: chosen.filePath };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Handle any uncaught exceptions
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
});
