// Application state and logic
const app = {
    config: {
        apiKey: '',
        sermonFolder: '',
        databaseLocation: '',
        serverPort: 5000,
        debugLogging: false,
        autoStartServer: false
    },
    state: {
        currentScreen: 'home',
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
        this.loadStatistics();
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
    },

    // Setup IPC event listeners
    setupIPCListeners() {
        if (!window.electronAPI) return;

        // Indexer output
        window.electronAPI.onIndexerOutput((data) => {
            this.addConsoleLog(data, 'log');
            this.parseIndexerOutput(data);
        });

        window.electronAPI.onIndexerError((data) => {
            this.addConsoleLog(data, 'log-error');
        });

        window.electronAPI.onIndexerComplete((data) => {
            this.state.indexing = false;
            this.updateIndexStatus('complete');
            this.addConsoleLog(`Indexing complete (exit code: ${data.code})`, 'log-success');
        });

        // Server output
        window.electronAPI.onServerOutput((data) => {
            this.addServerLog(data);
        });

        window.electronAPI.onServerError((data) => {
            this.addServerLog(data, 'error');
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
    },

    async saveConfiguration() {
        this.config.apiKey = document.getElementById('api-key').value;
        this.config.sermonFolder = document.getElementById('sermon-folder').value;
        this.config.databaseLocation = document.getElementById('db-location').value;
        this.config.serverPort = parseInt(document.getElementById('server-port').value);
        this.config.autoStartServer = document.getElementById('auto-start-server').checked;
        this.config.debugLogging = document.getElementById('debug-logging').checked;

        try {
            if (window.electronAPI) {
                await window.electronAPI.saveConfig(this.config);
            }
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
                }
            }
        } catch (error) {
            console.error('Error selecting folder:', error);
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
                const extractMetadata = document.getElementById('extract-metadata').checked;

                await window.electronAPI.startIndexer({
                    sermonFolder: this.config.sermonFolder,
                    databaseLocation: this.config.databaseLocation,
                    apiKey: this.config.apiKey,
                    reindex: reindexMode,
                    extractMetadata: extractMetadata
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

    parseIndexerOutput(data) {
        // Parse progress percentage if available
        const percentMatch = data.match(/(\d+)%/);
        if (percentMatch) {
            this.state.indexProgress = parseInt(percentMatch[1]);
            document.getElementById('progress-fill').style.width = this.state.indexProgress + '%';
            document.getElementById('progress-text').textContent = this.state.indexProgress + '%';
        }

        // Parse file count
        const fileMatch = data.match(/\((\d+)\/(\d+)\)/);
        if (fileMatch) {
            const current = fileMatch[1];
            const total = fileMatch[2];
            document.getElementById('progress-text').textContent = `${this.state.indexProgress}% (${current}/${total})`;
        }

        // Parse current file
        const fileNameMatch = data.match(/"([^"]+)"/);
        if (fileNameMatch) {
            document.getElementById('current-file').textContent = fileNameMatch[1];
        }

        // Parse themes and scriptures
        const themesMatch = data.match(/(\d+) themes/);
        if (themesMatch) {
            document.getElementById('found-themes').textContent = themesMatch[1];
        }

        const scripturesMatch = data.match(/(\d+) scriptures/);
        if (scripturesMatch) {
            document.getElementById('found-scriptures').textContent = scripturesMatch[1];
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
            statusEl.textContent = '● Indexing in progress...';
            statusEl.prepend(statusDot);
        } else if (status === 'complete') {
            statusDot.className = 'status-dot';
            statusEl.textContent = '✓ Indexing complete';
            statusEl.prepend(statusDot);
            this.state.lastIndexTime = new Date();
        } else if (status === 'error') {
            statusDot.className = 'status-dot stopped';
            statusEl.textContent = '✗ Error during indexing';
            statusEl.prepend(statusDot);
        } else {
            statusDot.className = 'status-dot stopped';
            statusEl.textContent = '○ Ready to index';
            statusEl.prepend(statusDot);
        }
    },

    addConsoleLog(message, type = 'log') {
        const consoleEl = document.getElementById('console');
        const logEl = document.createElement('div');
        logEl.className = 'log ' + (type ? 'log-' + type : '');
        logEl.textContent = message;
        consoleEl.appendChild(logEl);
        consoleEl.scrollTop = consoleEl.scrollHeight;
    },

    // Server Management
    async startServer() {
        try {
            if (window.electronAPI) {
                await window.electronAPI.startServer(this.config.serverPort);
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
                    resultEl.textContent = '✓ Connection successful';
                } else {
                    resultEl.className = 'log-error';
                    resultEl.textContent = '✗ Connection failed: ' + result.error;
                }
            }
        } catch (error) {
            document.getElementById('connection-result').textContent = 'Error: ' + error.message;
        }
    },

    addServerLog(message, type = 'log') {
        const consoleEl = document.getElementById('server-console');
        const logEl = document.createElement('div');
        logEl.className = 'log ' + (type ? 'log-' + type : '');
        logEl.textContent = message;
        consoleEl.appendChild(logEl);
        consoleEl.scrollTop = consoleEl.scrollHeight;
    },

    // Statistics and Reports
    async loadStatistics() {
        // TODO: Load from API
        document.getElementById('stat-sermons').textContent = '0';
        document.getElementById('stat-themes').textContent = '0';
        document.getElementById('stat-series').textContent = '0';
    },

    exportReport() {
        alert('Export feature coming soon!');
    },

    // Utilities
    openBrowserExternal() {
        alert('Opening browser at http://localhost:' + this.config.serverPort);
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
