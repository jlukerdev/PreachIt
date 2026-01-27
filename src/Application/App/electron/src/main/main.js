const { app, BrowserWindow, Menu, ipcMain, dialog } = require('electron');
const path = require('path');
const configManager = require('../utils/config');
const DatabaseService = require('../utils/databaseService');
const isDev = process.argv.includes('--dev');

let mainWindow;
let pythonProcesses = {
  indexer: null,
  server: null
};
let databaseService = new DatabaseService();

// Create main window
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    webPreferences: {
      preload: path.join(__dirname, '../renderer/preload.js'),
      nodeIntegration: false,
      contextIsolation: true
    },
    icon: path.join(__dirname, '../../build/icon.png')
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  if (isDev) {
    // mainWindow.webContents.openDevTools();
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
    // Clean up processes
    if (pythonProcesses.indexer) pythonProcesses.indexer.kill();
    if (pythonProcesses.server) pythonProcesses.server.kill();
  });
}

// App ready
app.on('ready', () => {
  createWindow();
  createMenu();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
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
  const fs = require('fs');
  const path = require('path');
  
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
            depth: relativePath.split(path.sep).length - 1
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
  const fs = require('fs');
  const path = require('path');
  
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
ipcMain.handle('get-config', async (event) => {
  return configManager.load();
});

// Save configuration
ipcMain.handle('save-config', async (event, config) => {
  return configManager.save(config);
});

// Start Python processes
ipcMain.handle('start-indexer', async (event, options) => {
  const { spawn } = require('child_process');
  
  try {
    const pythonScript = path.join(__dirname, '../../../..', 'Indexer/sermon_indexer.py');
    
    pythonProcesses.indexer = spawn('python', [pythonScript, JSON.stringify(options)]);

    pythonProcesses.indexer.stdout.on('data', (data) => {
      mainWindow.webContents.send('indexer-output', data.toString());
    });

    pythonProcesses.indexer.stderr.on('data', (data) => {
      mainWindow.webContents.send('indexer-error', data.toString());
    });

    pythonProcesses.indexer.on('close', (code) => {
      mainWindow.webContents.send('indexer-complete', { code });
      pythonProcesses.indexer = null;
    });

    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Stop indexer
ipcMain.handle('stop-indexer', async (event) => {
  if (pythonProcesses.indexer) {
    pythonProcesses.indexer.kill();
    pythonProcesses.indexer = null;
    return { success: true };
  }
  return { success: false, error: 'No indexer running' };
});

// Start API server
ipcMain.handle('start-server', async (event, options) => {
  const { spawn } = require('child_process');
  
  try {
    const pythonScript = path.join(__dirname, '../../../..', 'Web/sermon_api_server.py');
    
    pythonProcesses.server = spawn('python', [pythonScript, JSON.stringify(options)]);

    pythonProcesses.server.stdout.on('data', (data) => {
      mainWindow.webContents.send('server-output', data.toString());
    });

    pythonProcesses.server.stderr.on('data', (data) => {
      mainWindow.webContents.send('server-error', data.toString());
    });

    pythonProcesses.server.on('close', (code) => {
      mainWindow.webContents.send('server-stopped', { code });
      pythonProcesses.server = null;
    });

    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Stop server
ipcMain.handle('stop-server', async (event) => {
  if (pythonProcesses.server) {
    pythonProcesses.server.kill();
    pythonProcesses.server = null;
    return { success: true };
  }
  return { success: false, error: 'No server running' };
});

// Get server status
ipcMain.handle('get-server-status', async (event) => {
  return {
    indexer: pythonProcesses.indexer ? 'running' : 'stopped',
    server: pythonProcesses.server ? 'running' : 'stopped'
  };
});

// Test API connection
ipcMain.handle('test-api', async (event, url) => {
  try {
    const axios = require('axios');
    const response = await axios.get(`${url}/api/health`);
    return { success: true, status: response.data };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// ===== Database Service IPC Handlers =====

// Open database connection
ipcMain.handle('db-open', async (event, dbPath) => {
  try {
    await databaseService.open(dbPath);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Close database connection
ipcMain.handle('db-close', async (event) => {
  try {
    databaseService.close();
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Check database connection status
ipcMain.handle('db-is-connected', async (event) => {
  return databaseService.isConnected();
});

// Health check
ipcMain.handle('db-health', async (event) => {
  try {
    return { success: true, data: databaseService.healthCheck() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get statistics
ipcMain.handle('db-statistics', async (event) => {
  try {
    return { success: true, data: databaseService.getStatistics() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Search by theme
ipcMain.handle('db-search-theme', async (event, theme) => {
  try {
    return { success: true, data: databaseService.searchByTheme(theme) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Search by scripture
ipcMain.handle('db-search-scripture', async (event, reference) => {
  try {
    return { success: true, data: databaseService.searchByScripture(reference) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Search by book
ipcMain.handle('db-search-book', async (event, book) => {
  try {
    return { success: true, data: databaseService.searchByBook(book) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Full-text search
ipcMain.handle('db-search-fulltext', async (event, query) => {
  try {
    return { success: true, data: databaseService.fulltextSearch(query) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get all themes
ipcMain.handle('db-themes', async (event) => {
  try {
    return { success: true, data: databaseService.getAllThemes() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get all categories
ipcMain.handle('db-categories', async (event) => {
  try {
    return { success: true, data: databaseService.getAllCategories() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get category details
ipcMain.handle('db-category-details', async (event, category) => {
  try {
    return { success: true, data: databaseService.getCategoryDetails(category) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get all scriptures
ipcMain.handle('db-scriptures', async (event) => {
  try {
    return { success: true, data: databaseService.getAllScriptures() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get all series
ipcMain.handle('db-series', async (event) => {
  try {
    return { success: true, data: databaseService.getAllSeries() };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Get series sermons
ipcMain.handle('db-series-sermons', async (event, seriesId) => {
  try {
    return { success: true, data: databaseService.getSeriesSermons(seriesId) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

function showAboutDialog() {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'About Sermon Index System',
    message: 'Sermon Index System',
    detail: 'Version 1.0.0\n\nA professional desktop application for indexing and searching sermons.'
  });
}

// Handle any uncaught exceptions
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
});
