// Application state and logic
const app = {
    config: {
        apiKey: '',
        sermonFolder: '',
        databaseLocation: '',
        enableClaudeIntegration: false,
        libraryFolders: []
    },
    state: {
        currentScreen: 'browse',
        indexing: false,
        indexProgress: 0,
        lastIndexTime: null,
        // From db-schema-status: {version, required, needsUpgrade, newerThanApp}
        schemaStatus: null,
        upgrading: false,
        upgradeError: null
    },

    // Initialize the app
    async init() {
        this.setupEventListeners();

        await this.loadConfiguration();

        this.setupIPCListeners();
        await this.syncIndexingState();
        this.initSermonBrowser();
        await this.checkSchemaStatus();

        await this.loadLastIndexedTime();
    },

    // Setup navigation and event listeners
    setupEventListeners() {
        // Navigation - handle both main nav and submenu items
        document.querySelectorAll('[data-screen]').forEach(link => {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                const screen = link.dataset.screen;
                const view = link.dataset.view;
                
                // Update active states
                document.querySelectorAll('.nav-link').forEach(l => l.classList.remove('active'));
                document.querySelectorAll('.submenu-link').forEach(l => l.classList.remove('active'));
                link.classList.add('active');
                
                this.navigate(screen, view);
            });
        });
    },

    // Navigate between screens
    navigate(screenName, view = null) {
        // Update active screen
        document.querySelectorAll('.content-area').forEach(area => area.classList.remove('active'));
        document.getElementById(screenName).classList.add('active');

        this.state.currentScreen = screenName;

        // Initialize sermon browser when navigating to browse
        if (screenName === 'browse') {
            this.initSermonBrowser(view);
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
        
        // Update last indexed timestamp
        this.updateLastIndexedDisplay();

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

        // Show the model the indexer will use (the saved setting)
        document.getElementById('claude-model-name').textContent = this.config.claudeModel || 'claude-haiku-4-5';
        document.getElementById('claude-model-info').style.display =
            this.config.enableClaudeIntegration ? 'block' : 'none';
    },

    async loadLastIndexedTime() {
        try {
            if (window.electronAPI && await window.electronAPI.database.isConnected()) {
                const result = await window.electronAPI.database.lastIndexed();
                if (result.success && result.data) {
                    this.state.lastIndexTime = result.data;
                    this.updateLastIndexedDisplay();
                }
            }
        } catch (error) {
            console.error('Error loading last indexed time:', error);
        }
    },

    updateLastIndexedDisplay() {
        const sidebarTimestamp = document.getElementById('sidebar-last-indexed');
        const indexTimestamp = document.getElementById('index-last-indexed');
        
        if (this.state.lastIndexTime) {
            const date = new Date(this.state.lastIndexTime);
            const formattedDate = date.toLocaleString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
                hour12: true
            });
            
            if (sidebarTimestamp) {
                sidebarTimestamp.textContent = formattedDate;
            }
            if (indexTimestamp) {
                indexTimestamp.textContent = `Last indexed: ${formattedDate}`;
            }
        } else {
            if (sidebarTimestamp) {
                sidebarTimestamp.textContent = 'Never';
            }
            if (indexTimestamp) {
                indexTimestamp.textContent = 'Last indexed: Never';
            }
        }
    },

    // Setup IPC event listeners
    setupIPCListeners() {
        if (!window.electronAPI) return;

        // Indexer output (stdout and stderr are line-buffered separately)
        window.electronAPI.onIndexerOutput((data) => {
            this.logIndexServerOutput(data, 'stdout');
        });

        window.electronAPI.onIndexerError((data) => {
            this.logIndexServerOutput(data, 'stderr');
        });

        window.electronAPI.onIndexerComplete((data) => {
            this.flushIndexServerOutput();
            this.state.indexing = false;
            // After an upgrade the banner keeps its "upgrading" state until
            // the fresh schema status arrives (handleUpgradeComplete)
            if (!data.migrateOnly) {
                this.state.upgrading = false;
            }
            this.setIndexingControls(false);
            window.sermonBrowser?.updateEditingAvailability();

            if (data.migrateOnly) {
                this.handleUpgradeComplete(data);
                return;
            }

            if (data.code === 0) {
                this.updateIndexStatus('complete');
                this.addConsoleLog('console', 'Indexing complete', 'info');
            } else if (this.state.stopRequested) {
                this.updateIndexStatus('stopped');
                this.addConsoleLog('console', 'Indexing stopped', 'warning');
            } else {
                this.updateIndexStatus('error');
                const reason = data.code !== null && data.code !== undefined
                    ? `exit code ${data.code}`
                    : (data.signal || 'process did not start');
                this.addConsoleLog('console', `Indexing failed (${reason})`, 'error');
            }
            this.state.stopRequested = false;
            
            // Reload sermon browser to reflect updated data
            this.reloadSermonBrowser();
            
            // Reload last indexed timestamp
            this.loadLastIndexedTime();
        });
    },

    // Configuration Management
    async loadConfiguration() {
        try {
            if (window.electronAPI) {
                this.config = await window.electronAPI.getConfig();
            }
            await this.populateConfigUI();
        } catch (error) {
            console.error('Error loading config:', error);
        }
    },

    async populateConfigUI() {
        document.getElementById('api-key').value = this.config.apiKey;
        document.getElementById('sermon-folder').value = this.config.sermonFolder;
        document.getElementById('db-location').value = this.config.databaseLocation;
        document.getElementById('enable-claude').checked = this.config.enableClaudeIntegration;
        
        // If sermon folder is configured, discover and restore library folders
        if (this.config.sermonFolder) {
            this.discoverLibraryFolders(this.config.sermonFolder);
        }

        // Load prompt template
        const promptTemplate = await window.electronAPI.getPromptTemplate();
        if (promptTemplate) {
            document.getElementById('prompt-template').value = promptTemplate;
        }

        await this.loadClaudeModels();
    },

    // Fill the model dropdown from the Anthropic Models API (newest first).
    // The saved model always stays selectable, even if the list can't be loaded.
    async loadClaudeModels() {
        const select = document.getElementById('claude-model');
        const status = document.getElementById('claude-model-status');
        const current = select.value || this.config.claudeModel;
        const apiKey = document.getElementById('api-key').value;

        status.textContent = 'Loading models…';
        const result = await window.electronAPI.listClaudeModels(apiKey);
        const models = result.success ? result.models : [];
        if (current && !models.some(m => m.id === current)) {
            models.push({ id: current, displayName: current });
        }

        select.innerHTML = '';
        for (const model of models) {
            const option = document.createElement('option');
            option.value = model.id;
            option.textContent = model.displayName && model.displayName !== model.id
                ? `${model.displayName} (${model.id})`
                : model.id;
            select.appendChild(option);
        }
        select.value = current;

        status.textContent = result.success
            ? 'Model used when analyzing sermons'
            : `Couldn't load models: ${result.error}`;
    },

    async saveConfiguration() {
        this.config.apiKey = document.getElementById('api-key').value;
        this.config.sermonFolder = document.getElementById('sermon-folder').value;
        this.config.databaseLocation = document.getElementById('db-location').value;
        this.config.enableClaudeIntegration = document.getElementById('enable-claude').checked;
        this.config.claudeModel = document.getElementById('claude-model').value || this.config.claudeModel;

        try {
            if (window.electronAPI) {
                await window.electronAPI.saveConfig(this.config);
                
                // Save prompt template
                const promptTemplate = document.getElementById('prompt-template').value;
                if (promptTemplate) {
                    await window.electronAPI.savePromptTemplate(promptTemplate);
                }
            }
           
            // Reload sermon browser to reflect new database
            this.reloadSermonBrowser();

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
                    const sep = folder.includes('\\') ? '\\' : '/';
                    this.config.databaseLocation = folder + sep + 'sermon_index.db';
                    document.getElementById('db-location').value = this.config.databaseLocation;
                }
            }
        } catch (error) {
            console.error('Error selecting folder:', error);
        }
    },

    async resetPromptTemplate() {
        try {
            if (window.electronAPI) {
                const confirmed = confirm('Reset prompt template to default? This will discard any custom changes.');
                if (confirmed) {
                    await window.electronAPI.resetPromptTemplate();
                    const defaultPrompt = await window.electronAPI.getDefaultPromptTemplate();
                    if (defaultPrompt) {
                        document.getElementById('prompt-template').value = defaultPrompt;
                        alert('Prompt template reset to default successfully!');
                    }
                }
            }
        } catch (error) {
            console.error('Error resetting prompt template:', error);
            alert('Error resetting prompt template: ' + error.message);
        }
    },

    isSchemaNewerThanApp() {
        return !!(this.state.schemaStatus && this.state.schemaStatus.newerThanApp);
    },

    // Indexing
    async startIndexing() {
        if (this.state.indexing) {
            alert('Indexing already in progress');
            return;
        }

        if (this.isSchemaNewerThanApp()) {
            alert('This library database was made by a newer version of Preach It. Update the app to index it.');
            return;
        }

        if (!this.config.sermonFolder) {
            alert('Please configure your sermon folder first');
            this.navigate('setup');
            return;
        }

        const mode = document.querySelector('input[name="index-mode"]:checked')?.value || 'normal';
        const modeOptions = {
            'normal': {},
            'rebuild-search': { rebuildSearch: true },
            'reparse-scripture': { reparseScripture: true },
            'reindex': { reindex: true },
            'reanalyze-roles': { reanalyze: true, reanalyzeOnly: 'scripture-roles' }
        }[mode] || {};
        const claudeOn = !!this.config.enableClaudeIntegration;
        if (mode === 'reanalyze-roles' && !claudeOn) {
            alert('Re-analyzing scripture roles calls Claude. Turn on Claude integration in Setup first.');
            return;
        }
        // Modes that call Claude for every sermon: say how many calls first
        if (mode === 'reanalyze-roles' || (mode === 'reindex' && claudeOn)) {
            const count = await this.countSermons();
            const what = mode === 'reindex'
                ? 'A full re-index clears the index and re-analyzes every document with Claude'
                : 'Re-analyzing scripture roles asks Claude about every sermon that isn\'t archived';
            const calls = count === null
                ? 'one API call per sermon'
                : mode === 'reindex'
                    // The library's sermons; documents not indexed yet add more
                    ? `at least ${count} API call(s), one per document`
                    : `${count} API call(s), one per sermon`;
            if (!confirm(`${what}: ${calls}. Continue?`)) {
                return;
            }
        }

        this.state.indexing = true;
        this.state.stopRequested = false;
        this.state.indexSummary = null;
        this.state.indexProgress = null;
        this.state.indexMode = mode;
        this.outputBuffers = {};
        this.setIndexingControls(true);
        this.updateIndexStatus('running');
        window.sermonBrowser?.updateEditingAvailability();
        document.getElementById('console-card').style.display = 'block';
        document.getElementById('console').innerHTML = '';

        try {
            if (window.electronAPI) {
                const result = await window.electronAPI.startIndexer({
                    sermonFolder: this.config.sermonFolder,
                    databaseLocation: this.config.databaseLocation,
                    anthropicApiKey: this.config.apiKey,
                    enableClaudeIntegration: this.config.enableClaudeIntegration,
                    reindex: false,
                    ...modeOptions
                });
                if (!result.success) {
                    throw new Error(result.error);
                }
            }
        } catch (error) {
            alert('Error starting indexer: ' + error.message);
            this.state.indexing = false;
            this.setIndexingControls(false);
            window.sermonBrowser?.updateEditingAvailability();
            this.updateIndexStatus('error');
        }
    },

    // Sermons that aren't archived (what a Claude pass would analyze), or null
    async countSermons() {
        try {
            const result = await window.electronAPI.database.statistics();
            return result.success ? result.data.total_documents : null;
        } catch (error) {
            return null;
        }
    },

    async stopIndexing() {
        if (!this.state.indexing) return;
        try {
            if (window.electronAPI) {
                this.state.stopRequested = true;
                document.getElementById('stop-indexing-btn').disabled = true;
                const result = await window.electronAPI.stopIndexer();
                if (!result.success) {
                    throw new Error(result.error);
                }
            }
        } catch (error) {
            this.state.stopRequested = false;
            document.getElementById('stop-indexing-btn').disabled = !this.state.indexing;
            alert('Error stopping indexer: ' + error.message);
        }
    },

    // ===== Database schema upgrade =====
    // The app never changes the schema itself: "Upgrade database" runs the
    // indexer with migrateOnly through the same path (and state) as indexing.

    async checkSchemaStatus() {
        let status = null;
        try {
            if (window.electronAPI) {
                const result = await window.electronAPI.database.schemaStatus();
                status = result.success ? result.data : null;
            }
        } catch (error) {
            console.error('Error checking database schema:', error);
        }
        this.state.schemaStatus = status;
        if (status && !status.needsUpgrade) {
            this.state.upgradeError = null;
        }
        // Also updates Start Indexing, which is unavailable for a newer schema
        this.setIndexingControls(this.state.indexing);
    },

    renderSchemaBanner() {
        const banner = document.getElementById('schema-banner');
        const text = document.getElementById('schema-banner-text');
        const button = document.getElementById('schema-upgrade-btn');
        if (!banner) return;

        const status = this.state.schemaStatus;
        let message = null;
        let kind = '';
        let showButton = false;

        if (this.state.upgrading) {
            message = 'Upgrading the library database… Progress is shown on the Index screen.';
        } else if (status && status.newerThanApp) {
            message = `This library database (v${status.version}) was made by a newer version of Preach It `
                + `than this one (v${status.required}). Indexing is unavailable until the app is updated, `
                + 'and some features may not work.';
            kind = 'warning';
        } else if (status && status.needsUpgrade) {
            if (this.state.upgradeError) {
                message = `The database upgrade failed (${this.state.upgradeError}); the failed step was rolled back. `
                    + 'See the Index screen for details.';
                kind = 'error';
            } else {
                message = `Your library database needs an upgrade (v${status.version} → v${status.required}). `
                    + 'A backup is made first.';
            }
            showButton = true;
        }

        banner.hidden = message === null;
        banner.className = 'schema-banner' + (kind ? ' ' + kind : '');
        // Plain text only
        text.textContent = message || '';
        button.hidden = !showButton;
        button.disabled = this.state.indexing;
        button.title = this.state.indexing ? 'Unavailable while the indexer is running' : '';
    },

    async upgradeDatabase() {
        if (this.state.indexing) {
            return;
        }

        this.state.indexing = true;
        this.state.upgrading = true;
        this.state.upgradeError = null;
        this.state.stopRequested = false;
        this.outputBuffers = {};
        this.setIndexingControls(true);
        this.updateIndexStatus('upgrading');
        window.sermonBrowser?.updateEditingAvailability();
        document.getElementById('console-card').style.display = 'block';
        document.getElementById('console').innerHTML = '';

        try {
            const result = await window.electronAPI.upgradeDatabase();
            if (!result.success) {
                throw new Error(result.error);
            }
        } catch (error) {
            this.state.indexing = false;
            this.state.upgrading = false;
            this.state.upgradeError = error.message;
            this.setIndexingControls(false);
            window.sermonBrowser?.updateEditingAvailability();
            this.updateIndexStatus('upgrade-failed');
            this.addConsoleLog('console', `Could not start the database upgrade: ${error.message}`, 'error');
        }
    },

    async handleUpgradeComplete(data) {
        if (data.code === 0) {
            this.state.upgradeError = null;
            this.updateIndexStatus('upgraded');
            this.addConsoleLog('console', 'Database upgrade complete', 'info');
        } else {
            const reason = this.state.stopRequested
                ? 'stopped'
                : (data.code !== null && data.code !== undefined
                    ? `exit code ${data.code}`
                    : (data.signal || 'process did not start'));
            this.state.upgradeError = reason;
            this.updateIndexStatus('upgrade-failed');
            this.addConsoleLog('console', `Database upgrade failed (${reason})`, 'error');
        }
        this.state.stopRequested = false;

        // Re-query the reopened database, and only redraw the banner from
        // the schema status read after the upgrade
        await this.reloadSermonBrowser();
        this.state.upgrading = false;
        this.renderSchemaBanner();
    },

    // After a renderer reload the main process may still be running the indexer
    async syncIndexingState() {
        if (!window.electronAPI) return;
        const status = await window.electronAPI.getIndexerStatus();
        this.state.indexing = status.running;
        this.state.upgrading = status.running && status.migrateOnly;
        this.setIndexingControls(this.state.indexing);
        if (this.state.indexing) {
            this.updateIndexStatus(this.state.upgrading ? 'upgrading' : 'running');
        }
    },

    // Start is available only when idle, Stop only while a run is active
    setIndexingControls(running) {
        // The indexer refuses a database newer than it supports
        const newer = this.isSchemaNewerThanApp();
        const startButton = document.getElementById('start-indexing-btn');
        startButton.disabled = running || newer;
        startButton.title = newer ? 'Update the app to index this database' : '';
        document.getElementById('stop-indexing-btn').disabled = !running;
        this.renderSchemaBanner();
    },

    updateIndexStatus(status) {
        const statusEl = document.getElementById('index-status');
        const statusDot = statusEl.querySelector('.status-dot');

        if (status === 'running') {
            statusDot.className = 'status-dot running';
            const progress = this.state.indexProgress;
            statusEl.textContent = progress && progress.total
                ? `Indexing in progress... ${progress.done} / ${progress.total}`
                : 'Indexing in progress...';
            statusEl.prepend(statusDot);
        } else if (status === 'complete') {
            statusDot.className = 'status-dot complete';
            statusEl.textContent = this.state.indexSummary
                ? `Indexing complete: ${this.describeSummary(this.state.indexSummary)}`
                : 'Indexing complete';
            statusEl.prepend(statusDot);
            this.state.lastIndexTime = new Date();
        } else if (status === 'error') {
            statusDot.className = 'status-dot failed';
            statusEl.textContent = 'Indexing failed';
            statusEl.prepend(statusDot);
        } else if (status === 'upgrading') {
            statusDot.className = 'status-dot running';
            statusEl.textContent = 'Upgrading database...';
            statusEl.prepend(statusDot);
        } else if (status === 'upgraded') {
            statusDot.className = 'status-dot complete';
            statusEl.textContent = 'Database upgraded';
            statusEl.prepend(statusDot);
        } else if (status === 'upgrade-failed') {
            statusDot.className = 'status-dot failed';
            statusEl.textContent = 'Database upgrade failed';
            statusEl.prepend(statusDot);
        } else if (status === 'stopped') {
            statusDot.className = 'status-dot stopped';
            statusEl.textContent = 'Indexing stopped';
            statusEl.prepend(statusDot);
        } else {
            statusDot.className = 'status-dot stopped';
            statusEl.textContent = 'Ready to index';
            statusEl.prepend(statusDot);
        }
    },

    // End-of-run counts from the indexer's summary event, as text
    describeSummary(data) {
        const parts = [];
        if (data.new) parts.push(`${data.new} new`);
        parts.push(`${data.updated || 0} updated`);
        parts.push(`${data.skipped || 0} skipped`);
        parts.push(`${data.errors || 0} error${data.errors === 1 ? '' : 's'}`);
        if (data.empty) parts.push(`${data.empty} without text`);
        if (data.calls !== undefined) parts.push(`${data.calls} Claude call${data.calls === 1 ? '' : 's'}`);
        return parts.join(', ');
    },

    // Output arrives in arbitrary chunks; buffer per stream and handle
    // complete lines only, so a JSON message split across chunks still parses
    logIndexServerOutput(data, stream = 'stdout') {
        this.outputBuffers = this.outputBuffers || {};
        const lines = ((this.outputBuffers[stream] || '') + data).split(/\r?\n/);
        this.outputBuffers[stream] = lines.pop();
        lines.forEach(line => this.parseServiceLine(line, 'console'));
    },

    flushIndexServerOutput() {
        Object.values(this.outputBuffers || {}).forEach(rest => this.parseServiceLine(rest, 'console'));
        this.outputBuffers = {};
    },

    // The indexer writes one JSON message per line ({type, level, payload});
    // anything else (e.g. a Python traceback) is shown as plain text
    parseServiceLine(line, consoleElementId) {
        if (!line.trim()) return;
        if (line.trim().startsWith('{')) {
            try {
                const logEntry = JSON.parse(line);
                // Progress events update the status line, not the log
                if (logEntry.type === 'progress') {
                    this.state.indexProgress = { done: logEntry.done, total: logEntry.total };
                    if (this.state.indexing && !this.state.upgrading) {
                        this.updateIndexStatus('running');
                    }
                    return;
                }
                if (logEntry.type === 'summary' && logEntry.data) {
                    this.state.indexSummary = logEntry.data;
                }
                this.addConsoleLog(consoleElementId, logEntry.payload, `${logEntry.level || 'info'}`);
                return;
            } catch (error) {
                // fall through to plain text
            }
        }
        this.addConsoleLog(consoleElementId, line, 'info');
    },

    addConsoleLog(consoleElementId, message, type = 'log') {
        const consoleEl = document.getElementById(consoleElementId);
        const logEl = document.createElement('div');
        
        if (message) {
            logEl.className = 'log ' + (type ? 'log-' + type : '');
            // Plain text: output can contain file names and tracebacks
            logEl.textContent = message;
        } else {
            logEl.className = 'log log-empty';
            logEl.innerHTML = '&nbsp;';
        }
        
        consoleEl.appendChild(logEl);
        consoleEl.scrollTop = consoleEl.scrollHeight;
    },

    // Initialize the Sermon Browser module
    initSermonBrowser(view = 'overview') {
        const container = document.getElementById('sermon-browser-container');
        
        // Only initialize once
        if (window.sermonBrowser && window.sermonBrowser.container === container) {
            // Update database path in case settings changed
            window.sermonBrowser.updateConfig({
                dbPath: this.config.databaseLocation
            });
            // Switch to requested view
            window.sermonBrowser.switchView(view);
            return;
        }

        // Initialize new browser instance
        window.sermonBrowser = new SermonBrowser('sermon-browser-container', {
            dbPath: this.config.databaseLocation,
            initialView: view
        });
    },

    // Reload sermon browser data
    reloadSermonBrowser() {
        // Clean up existing instance to prevent memory leaks
        if (window.sermonBrowser && typeof window.sermonBrowser.destroy === 'function') {
            window.sermonBrowser.destroy();
        }

        window.sermonBrowser = null;
        
        // Clear existing HTML
        const container = document.getElementById('sermon-browser-container');
        if (container) {
            container.innerHTML = '';
        }
        
        // Reinitialize with fresh UI and data
        this.initSermonBrowser();

        // The database may have changed (new location, indexed, upgraded)
        return this.checkSchemaStatus();
    },

    // Handle sermon browser view changes to update menu state
    handleSermonBrowserViewChange(viewName) {
        // Update active states for menu items
        document.querySelectorAll('.nav-link').forEach(l => l.classList.remove('active'));
        document.querySelectorAll('.submenu-link').forEach(l => l.classList.remove('active'));
        
        // Find and activate the matching submenu link
        const matchingLink = document.querySelector(`[data-screen="browse"][data-view="${viewName}"]`);
        if (matchingLink) {
            matchingLink.classList.add('active');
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
function upgradeDatabase() { app.upgradeDatabase(); }
// Saves the choice and reloads the window with the new (Svelte) renderer
async function switchToNewUi() {
    const result = await window.electronAPI.switchUi('v2');
    if (!result.success) {
        alert('Could not switch: ' + result.error);
    }
}
function exportReport() { app.exportReport(); }
function openBrowserExternal() { app.openBrowserExternal(); }

// Make app available globally for sermon-browser callbacks
window.app = app;

// Initialize on page load
window.addEventListener('DOMContentLoaded', () => app.init());
