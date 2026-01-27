// Application state and logic
const app = {
    config: {
        apiKey: '',
        sermonFolder: '',
        databaseLocation: '',
        serverPort: 5000,
        debugLogging: false,
        autoStartServer: true,
        enableClaudeIntegration: false,
        libraryFolders: [],
        useIntegratedDatabase: true  // New: Use integrated Node.js database instead of Python API
    },
    state: {
        currentScreen: 'browse',
        indexing: false,
        serverRunning: false,
        indexProgress: 0,
        lastIndexTime: null
    },

    // Initialize the app
    async init() {
        this.setupEventListeners();
        await this.loadConfiguration();
        await this.updateServerStatus();
        this.setupIPCListeners();
        this.initSermonBrowser();
    },

    // Setup navigation and event listeners
    setupEventListeners() {
        // Navigation
        document.querySelectorAll('[data-screen]').forEach(link => {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                const screen = link.dataset.screen;
                this.navigate(screen);
            });
        });
    },

    // Navigate between screens
    navigate(screenName) {
        // Update active screen
        document.querySelectorAll('.content-area').forEach(area => area.classList.remove('active'));
        document.getElementById(screenName).classList.add('active');

        // Update navigation
        document.querySelectorAll('.nav-link').forEach(link => link.classList.remove('active'));
        document.querySelector(`[data-screen="${screenName}"]`).classList.add('active');

        this.state.currentScreen = screenName;

        // Initialize sermon browser when navigating to browse
        if (screenName === 'browse') {
            this.initSermonBrowser();
        }

        // Update Claude status if navigating to index screen
        if (screenName === 'index') {
            this.updateIndexStatusDisplay();
        }
    },

    updateIndexStatusDisplay() {
        const claudeCheckbox = document.getElementById('claude-status');
        const claudeText = document.getElementById('claude-status-text');
        
        // Update folder info in index screen
        document.getElementById('folder-info').textContent = this.config.sermonFolder || 'Not configured';

        if (this.config.enableClaudeIntegration && this.config.apiKey) {
            claudeCheckbox.checked = true;
            claudeText.textContent = 'Claude integration enabled';
            claudeText.style.color = 'var(--accent-green)';
        } else if (this.config.enableClaudeIntegration) {
            claudeCheckbox.checked = false;
            claudeText.textContent = 'Claude enabled but API key not configured';
            claudeText.style.color = '#f59e0b';
        } else {
            claudeCheckbox.checked = false;
            claudeText.textContent = 'Claude integration not enabled';
            claudeText.style.color = '#999';
        }
    },

    // Setup IPC event listeners
    setupIPCListeners() {
        if (!window.electronAPI) return;

        // Indexer output
        window.electronAPI.onIndexerOutput((data) => {
            this.logIndexServerOutput(data);
        });

        window.electronAPI.onIndexerError((data) => {
            this.logIndexServerOutput(data);
        });

        window.electronAPI.onIndexerComplete((data) => {
            this.state.indexing = false;
            this.updateIndexStatus('complete');
            this.logIndexServerOutput(`Indexing complete (exit code: ${data.code})`);
        });

        // Server output
        window.electronAPI.onServerOutput((data) => {
            this.logApiServerOutput(data);
        });

        window.electronAPI.onServerError((data) => {
            this.logApiServerOutput(data);
        });

        window.electronAPI.onServerStopped(() => {
            this.state.serverRunning = false;
            this.updateServerStatusUI();
        });
    },

    // Configuration Management
    async loadConfiguration() {
        try {
            if (window.electronAPI) {
                this.config = await window.electronAPI.getConfig();
            }
            this.populateConfigUI();
        } catch (error) {
            console.error('Error loading config:', error);
        }
    },

    populateConfigUI() {
        document.getElementById('api-key').value = this.config.apiKey;
        document.getElementById('sermon-folder').value = this.config.sermonFolder;
        document.getElementById('db-location').value = this.config.databaseLocation;
        document.getElementById('server-port').value = this.config.serverPort;
        document.getElementById('auto-start-server').checked = this.config.autoStartServer;
        document.getElementById('debug-logging').checked = this.config.debugLogging;
        document.getElementById('enable-claude').checked = this.config.enableClaudeIntegration;
        document.getElementById('use-integrated-db').checked = this.config.useIntegratedDatabase || false;
        
        // If sermon folder is configured, discover and restore library folders
        if (this.config.sermonFolder) {
            this.discoverLibraryFolders(this.config.sermonFolder);
        }
    },

    async saveConfiguration() {
        this.config.apiKey = document.getElementById('api-key').value;
        this.config.sermonFolder = document.getElementById('sermon-folder').value;
        this.config.databaseLocation = document.getElementById('db-location').value;
        this.config.serverPort = parseInt(document.getElementById('server-port').value);
        this.config.autoStartServer = document.getElementById('auto-start-server').checked;
        this.config.debugLogging = document.getElementById('debug-logging').checked;
        this.config.enableClaudeIntegration = document.getElementById('enable-claude').checked;
        this.config.useIntegratedDatabase = document.getElementById('use-integrated-db').checked;

        try {
            if (window.electronAPI) {
                await window.electronAPI.saveConfig(this.config);
            }

            // Reinitialize sermon browser with new settings
            this.initSermonBrowser();

            alert('Configuration saved successfully!');
        } catch (error) {
            alert('Error saving configuration: ' + error.message);
        }
    },

    // Folder selection
    async selectSermonFolder() {
        try {
            if (window.electronAPI) {
                const folder = await window.electronAPI.selectFolder('Select Sermon Folder');
                if (folder) {
                    this.config.sermonFolder = folder;
                    document.getElementById('sermon-folder').value = folder;
                    // Discover subfolders
                    await this.discoverLibraryFolders(folder);
                }
            }
        } catch (error) {
            console.error('Error selecting folder:', error);
        }
    },

    async discoverLibraryFolders(basePath) {
        try {
            if (window.electronAPI) {
                const folders = await window.electronAPI.getSubfolders(basePath);
                this.displayLibraryFolders(folders);
            }
        } catch (error) {
            console.error('Error discovering folders:', error);
        }
    },

    displayLibraryFolders(folders) {
        const folderList = document.getElementById('library-folder-list');
        const card = document.getElementById('library-folders-card');
        
        if (!folders || folders.length === 0) {
            folderList.innerHTML = '<p style="color: #999; font-size: 13px;">No subfolders found</p>';
            card.style.display = 'none';
            return;
        }
        
        card.style.display = 'block';
        folderList.innerHTML = '';
        
        folders.forEach((folder, index) => {
            const checked = this.config.libraryFolders.includes(folder.path);
            const label = document.createElement('label');
            label.style.display = 'flex';
            label.style.alignItems = 'flex-start';
            label.style.gap = '10px';
            label.style.marginBottom = '8px';
            label.style.paddingBottom = '8px';
            label.style.borderBottom = '1px solid #f0f0f0';
            label.style.marginLeft = (folder.depth * 24) + 'px';
            
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.value = folder.path;
            checkbox.checked = checked;
            checkbox.className = 'library-folder-checkbox';
            checkbox.dataset.depth = folder.depth;
            checkbox.dataset.index = index;
            checkbox.style.marginTop = '2px';
            checkbox.style.flexShrink = '0';
            
            // Add change handler for nested folder logic
            checkbox.addEventListener('change', () => {
                this.handleFolderCheckboxChange(folders, index, checkbox);
            });
            
            const labelContainer = document.createElement('div');
            labelContainer.style.display = 'flex';
            labelContainer.style.flexDirection = 'column';
            labelContainer.style.gap = '2px';
            
            const folderName = document.createElement('span');
            folderName.textContent = folder.name;
            folderName.style.fontSize = '13px';
            folderName.style.fontWeight = '500';
            folderName.style.color = '#2a2a2a';
            
            labelContainer.appendChild(folderName);
            
            label.appendChild(checkbox);
            label.appendChild(labelContainer);
            folderList.appendChild(label);
        });
    },

    handleFolderCheckboxChange(folders, currentIndex, checkbox) {
        const currentDepth = parseInt(checkbox.dataset.depth);
        const isChecked = checkbox.checked;
        const allCheckboxes = document.querySelectorAll('.library-folder-checkbox');
        const checkboxArray = Array.from(allCheckboxes);
        
        if (isChecked) {
            // When checking a folder, auto-check all child folders
            for (let i = currentIndex + 1; i < folders.length; i++) {
                if (folders[i].depth > currentDepth) {
                    const childCheckbox = checkboxArray[i];
                    if (!childCheckbox.checked) {
                        childCheckbox.checked = true;
                    }
                } else {
                    break; // Stop when we reach a folder at same or lower depth
                }
            }
        } else {
            // When unchecking a folder, auto-uncheck all child folders
            for (let i = currentIndex + 1; i < folders.length; i++) {
                if (folders[i].depth > currentDepth) {
                    const childCheckbox = checkboxArray[i];
                    if (childCheckbox.checked) {
                        childCheckbox.checked = false;
                    }
                } else {
                    break;
                }
            }
            
            // When unchecking, also uncheck all parent folders
            for (let i = currentIndex - 1; i >= 0; i--) {
                if (folders[i].depth < currentDepth) {
                    const parentCheckbox = checkboxArray[i];
                    if (parentCheckbox.checked) {
                        parentCheckbox.checked = false;
                    }
                }
            }
        }
    },

    async saveLibraryFolders() {
        try {
            const checkboxes = document.querySelectorAll('.library-folder-checkbox');
            const selectedFolders = [];
            
            checkboxes.forEach(checkbox => {
                if (checkbox.checked) {
                    selectedFolders.push(checkbox.value);
                }
            });
            
            // Get previously selected folders
            const previousFolders = this.config.libraryFolders;
            
            // Update config
            this.config.libraryFolders = selectedFolders;
            
            // Call IPC to create/delete .library files
            if (window.electronAPI) {
                await window.electronAPI.updateLibraryMarkers({
                    toAdd: selectedFolders.filter(f => !previousFolders.includes(f)),
                    toRemove: previousFolders.filter(f => !selectedFolders.includes(f))
                });
                
                // Save configuration to persist library folder selections
                await window.electronAPI.saveConfig(this.config);
            }
            
            alert('Library folders updated successfully!');
        } catch (error) {
            alert('Error updating library folders: ' + error.message);
        }
    },

    async selectDatabaseLocation() {
        try {
            if (window.electronAPI) {
                const folder = await window.electronAPI.selectFolder('Select Database Location');
                if (folder) {
                    this.config.databaseLocation = folder + '\\sermon_index.db';
                    document.getElementById('db-location').value = this.config.databaseLocation;
                }
            }
        } catch (error) {
            console.error('Error selecting folder:', error);
        }
    },

    // Indexing
    async startIndexing() {
        if (this.state.indexing) {
            alert('Indexing already in progress');
            return;
        }

        if (!this.config.sermonFolder) {
            alert('Please configure your sermon folder first');
            this.navigate('setup');
            return;
        }

        this.state.indexing = true;
        this.updateIndexStatus('running');
        this.showIndexProgress();

        try {
            if (window.electronAPI) {
                const reindexMode = document.querySelector('#forceReindex:checked')?.value || false;

                await window.electronAPI.startIndexer({
                    sermonFolder: this.config.sermonFolder,
                    databaseLocation: this.config.databaseLocation,
                    anthropicApiKey: this.config.apiKey,
                    enableClaudeIntegration: this.config.enableClaudeIntegration,
                    reindex: reindexMode
                });
            }
        } catch (error) {
            alert('Error starting indexer: ' + error.message);
            this.state.indexing = false;
            this.updateIndexStatus('error');
        }
    },

    async stopIndexing() {
        try {
            if (window.electronAPI) {
                await window.electronAPI.stopIndexer();
            }
        } catch (error) {
            alert('Error stopping indexer: ' + error.message);
        }
    },

    showIndexProgress() {
        document.getElementById('progress-card').style.display = 'block';
        document.getElementById('console-card').style.display = 'block';
        document.getElementById('console').innerHTML = '';
    },

    updateIndexStatus(status) {
        const statusEl = document.getElementById('index-status');
        const statusDot = statusEl.querySelector('.status-dot');

        if (status === 'running') {
            statusDot.className = 'status-dot running';
            statusEl.textContent = 'Indexing in progress...';
            statusEl.prepend(statusDot);
        } else if (status === 'complete') {
            statusDot.className = 'status-dot';
            statusEl.textContent = 'Indexing complete';
            statusEl.prepend(statusDot);
            this.state.lastIndexTime = new Date();
        } else if (status === 'error') {
            statusDot.className = 'status-dot stopped';
            statusEl.textContent = 'Error during indexing';
            statusEl.prepend(statusDot);
        } else {
            statusDot.className = 'status-dot stopped';
            statusEl.textContent = 'Ready to index';
            statusEl.prepend(statusDot);
        }
    },

    // Server Management
    async startServer() {
        document.getElementById('server-console').innerHTML = '';

        try {
            if (window.electronAPI) {
                await window.electronAPI.startServer({
                    databaseLocation: this.config.databaseLocation,
                    host: '127.0.0.1',
                    port: this.config.serverPort,
                    debug: this.config.debugLogging
                });

                this.state.serverRunning = true;
                this.updateServerStatusUI();
            }
        } catch (error) {
            alert('Error starting server: ' + error.message);
        }
    },

    async stopServer() {
        try {
            if (window.electronAPI) {
                await window.electronAPI.stopServer();
                this.state.serverRunning = false;
                this.updateServerStatusUI();
            }
        } catch (error) {
            alert('Error stopping server: ' + error.message);
        }
    },

    async restartServer() {
        await this.stopServer();
        setTimeout(() => this.startServer(), 1000);
    },

    async updateServerStatus() {
        try {
            if (window.electronAPI) {
                const status = await window.electronAPI.getServerStatus();
                this.state.serverRunning = status.server === 'running';
                this.updateServerStatusUI();
            }
        } catch (error) {
            console.error('Error getting server status:', error);
        }
    },

    updateServerStatusUI() {
        const statusEl = document.getElementById('server-status');
        const statusDot = statusEl.querySelector('.status-dot');

        if (this.state.serverRunning) {
            statusDot.className = 'status-dot running';
            statusEl.innerHTML = '<span class="status-dot running"></span><span>Running on ' + 
                'http://localhost:' + this.config.serverPort + '</span>';
        } else {
            statusDot.className = 'status-dot stopped';
            statusEl.innerHTML = '<span class="status-dot stopped"></span><span>Stopped</span>';
        }

        document.getElementById('server-url').textContent = 'http://localhost:' + this.config.serverPort;
    },

    async testConnection() {
        try {
            if (window.electronAPI) {
                const url = 'http://localhost:' + this.config.serverPort;
                const result = await window.electronAPI.testAPI(url);

                const resultEl = document.getElementById('connection-result');
                resultEl.style.display = 'block';

                if (result.success) {
                    resultEl.className = 'log-success';
                    resultEl.textContent = 'Connection successful';
                } else {
                    resultEl.className = 'log-error';
                    resultEl.textContent = 'Connection failed: ' + result.error;
                }
            }
        } catch (error) {
            document.getElementById('connection-result').textContent = 'Error: ' + error.message;
        }
    },

    logIndexServerOutput(data) {
        this.parseServiceOutput(data, 'console');
    },

    logApiServerOutput(data) {
        this.parseServiceOutput(data, 'server-console');
    },

    parseServiceOutput(data, consoleElementId) {
        // Check if data appears to be JSON (starts with {)
        if (!data.trim().startsWith('{')) {
            // Not JSON, treat as plain text
            if (data.trim()) {
                this.addConsoleLog(consoleElementId, data, 'log-info');
            }
            return;
        }

        // Extract individual JSON objects by tracking brace count
        const jsonObjects = [];
        let current = '';
        let braceCount = 0;

        for (const char of data) {
            current += char;
            if (char === '{') braceCount++;
            if (char === '}') braceCount--;
            
            // When brace count reaches 0, we have a complete JSON object
            if (braceCount === 0 && current.trim()) {
                jsonObjects.push(current.trim());
                current = '';
            }
        }

        // Parse each JSON object
        for (const jsonStr of jsonObjects) {
            try {
                const logEntry = JSON.parse(jsonStr);
                this.addConsoleLog(consoleElementId, logEntry.payload, `${logEntry.level || 'info'}`);
            } catch (error) {
                // If JSON parsing fails, treat as plain text
                if (jsonStr.trim()) {
                    this.addConsoleLog(consoleElementId, jsonStr, 'log-info');
                }
            }
        }
    },

    addConsoleLog(consoleElementId, message, type = 'log') {
        const consoleEl = document.getElementById(consoleElementId);
        const logEl = document.createElement('div');
        
        if (message) {
            logEl.className = 'log ' + (type ? 'log-' + type : '');
            logEl.innerHTML = message;
        } else {
            logEl.className = 'log log-empty';
            logEl.innerHTML = '&nbsp;';
        }
        
        consoleEl.appendChild(logEl);
        consoleEl.scrollTop = consoleEl.scrollHeight;
    },

    // Initialize the Sermon Browser module
    initSermonBrowser() {
        const container = document.getElementById('sermon-browser-container');
        
        // Only initialize once
        if (window.sermonBrowser && window.sermonBrowser.container === container) {
            // Update configuration in case settings changed
            if (this.config.useIntegratedDatabase) {
                window.sermonBrowser.updateConfig({
                    mode: 'integrated',
                    dbPath: this.config.databaseLocation
                });
            } else {
                window.sermonBrowser.updateConfig({
                    mode: 'api',
                    apiUrl: `http://localhost:${this.config.serverPort}`
                });
            }
            return;
        }

        // Initialize new browser instance based on configuration
        if (this.config.useIntegratedDatabase) {
            window.sermonBrowser = new SermonBrowser('sermon-browser-container', {
                mode: 'integrated',
                dbPath: this.config.databaseLocation
            });
        } else {
            window.sermonBrowser = new SermonBrowser('sermon-browser-container', {
                mode: 'api',
                apiUrl: `http://localhost:${this.config.serverPort}`
            });
        }
    }
};

// Toggle password visibility
function togglePasswordVisibility() {
    const input = document.getElementById('api-key');
    input.type = input.type === 'password' ? 'text' : 'password';
}

// Global functions for onclick handlers
function selectSermonFolder() { app.selectSermonFolder(); }
function selectDatabaseLocation() { app.selectDatabaseLocation(); }
function saveConfiguration() { app.saveConfiguration(); }
function startIndexing() { app.startIndexing(); }
function stopIndexing() { app.stopIndexing(); }
function startServer() { app.startServer(); }
function stopServer() { app.stopServer(); }
function restartServer() { app.restartServer(); }
function testConnection() { app.testConnection(); }
function exportReport() { app.exportReport(); }
function openBrowserExternal() { app.openBrowserExternal(); }

// Initialize on page load
window.addEventListener('DOMContentLoaded', () => app.init());
