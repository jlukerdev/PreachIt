/**
 * Sermon Browser Module
 * Provides search and browsing functionality for sermon library
 * Supports two modes: Python HTTP API or integrated Node.js database
 */

class SermonBrowser {
    constructor(containerId, config) {
        this.container = document.getElementById(containerId);
        this.config = config || {};
        this.apiUrl = config.apiUrl || 'http://localhost:5000';
        this.currentView = 'overview';
        this.serverConnected = false;
        
        // Mode: 'api' (Python HTTP API) or 'integrated' (Node.js database)
        this.mode = config.mode || 'integrated';
        this.dbPath = config.dbPath || null;
        
        this.init();
    }

    async init() {
        this.renderHTML();
        this.attachEventListeners();
        await this.checkConnection();  // Wait for connection before loading data
        this.loadOverview();
    }

    renderHTML() {
        this.container.innerHTML = `
            <div class="sermon-browser">
                <header class="sermon-browser-header">
                    <h2>Sermon Browser</h2>
                    <p>Search and browse your sermon library</p>
                    <div class="connection-status" id="connectionStatus">
                        <span id="statusText">⊗ Disconnected</span>
                    </div>
                </header>

                <div class="sermon-browser-content">
                    <aside class="sermon-browser-sidebar">
                        <nav class="sermon-browser-nav-menu">
                            <button class="sermon-browser-nav-item active" data-view="overview">
                                <span class="sermon-browser-nav-icon">📊</span>
                                Overview
                            </button>
                            <button class="sermon-browser-nav-item" data-view="search">
                                <span class="sermon-browser-nav-icon">🔍</span>
                                Search
                            </button>
                            <button class="sermon-browser-nav-item" data-view="categories">
                                <span class="sermon-browser-nav-icon">📂</span>
                                Categories
                            </button>
                            <button class="sermon-browser-nav-item" data-view="themes">
                                <span class="sermon-browser-nav-icon">💡</span>
                                Themes
                            </button>
                            <button class="sermon-browser-nav-item" data-view="scriptures">
                                <span class="sermon-browser-nav-icon">✝️</span>
                                Scriptures
                            </button>
                        </nav>
                    </aside>

                    <main class="sermon-browser-main">
                        <!-- Overview View -->
                        <div class="sermon-browser-view active" id="overview">
                            <div class="sermon-browser-view-header">
                                <h3 class="sermon-browser-view-title">Overview</h3>
                                <p class="sermon-browser-view-subtitle">Statistics and insights from your sermon library</p>
                            </div>
                            <div id="overviewContent">
                                <div class="message message-info">
                                    <span class="message-icon">ℹ️</span>
                                    <span>Connecting to the API server...</span>
                                </div>
                            </div>
                        </div>

                        <!-- Search View -->
                        <div class="sermon-browser-view" id="search">
                            <div class="sermon-browser-view-header">
                                <h3 class="sermon-browser-view-title">Search</h3>
                                <p class="sermon-browser-view-subtitle">Find sermons by theme, scripture, or content</p>
                            </div>
                            <div class="sermon-browser-search-container">
                                <select id="searchType" class="sermon-browser-search-input" style="flex: 0 0 150px;">
                                    <option value="theme">By Theme</option>
                                    <option value="category">By Category</option>
                                    <option value="scripture">By Scripture</option>
                                    <option value="book">By Book</option>
                                    <option value="fulltext">Full Text</option>
                                </select>
                                <input type="text" id="searchQuery" class="sermon-browser-search-input" placeholder="Enter search query...">
                                <button class="sermon-browser-button" onclick="window.sermonBrowser.performSearch()">Search</button>
                            </div>
                            <div id="searchResults"></div>
                        </div>

                        <!-- Themes View -->
                        <div class="sermon-browser-view" id="themes">
                            <div class="sermon-browser-view-header">
                                <h3 class="sermon-browser-view-title">Themes</h3>
                                <p class="sermon-browser-view-subtitle">All themes in your sermon library</p>
                            </div>
                            <div class="sermon-browser-card">
                                <div id="themesList"></div>
                            </div>
                        </div>

                        <!-- Categories View -->
                        <div class="sermon-browser-view" id="categories">
                            <div class="sermon-browser-view-header">
                                <h3 class="sermon-browser-view-title">Categories</h3>
                                <p class="sermon-browser-view-subtitle">All categories in your sermon library</p>
                            </div>
                            <div class="sermon-browser-card">
                                <div id="categoriesList"></div>
                            </div>
                        </div>

                        <!-- Scriptures View -->
                        <div class="sermon-browser-view" id="scriptures">
                            <div class="sermon-browser-view-header">
                                <h3 class="sermon-browser-view-title">Scriptures</h3>
                                <p class="sermon-browser-view-subtitle">All scripture references in your library</p>
                            </div>
                            <div class="sermon-browser-card">
                                <div id="scripturesList"></div>
                            </div>
                        </div>
                    </main>
                </div>
            </div>
        `;
    }

    attachEventListeners() {
        // Nav items
        this.container.querySelectorAll('.sermon-browser-nav-item').forEach(item => {
            item.addEventListener('click', (e) => {
                const view = e.currentTarget.dataset.view;
                this.switchView(view);
            });
        });

        // Search input enter key
        const searchQuery = this.container.querySelector('#searchQuery');
        if (searchQuery) {
            searchQuery.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') {
                    this.performSearch();
                }
            });
        }
    }

    switchView(viewName) {
        // Update active nav item
        this.container.querySelectorAll('.sermon-browser-nav-item').forEach(item => {
            item.classList.remove('active');
        });
        this.container.querySelector(`[data-view="${viewName}"]`).classList.add('active');

        // Update active view
        this.container.querySelectorAll('.sermon-browser-view').forEach(view => {
            view.classList.remove('active');
        });
        this.container.querySelector(`#${viewName}`).classList.add('active');

        this.currentView = viewName;

        // Load view-specific data
        if (viewName === 'themes') {
            this.loadThemes();
        } else if (viewName === 'categories') {
            this.loadCategories();
        } else if (viewName === 'scriptures') {
            this.loadScriptures();
        } else if (viewName === 'search') {
            this.displayEmptySearchState();
        }
    }

    async checkConnection() {
        if (this.mode === 'integrated') {
            // Check integrated database connection
            try {
                if (this.dbPath) {
                    const result = await window.electronAPI.database.open(this.dbPath);
                    if (result.success) {
                        const healthResult = await window.electronAPI.database.health();
                        if (healthResult.success && healthResult.data.status === 'ok') {
                            this.serverConnected = true;
                            this.updateConnectionStatus(true, 'Database');
                            return;
                        }
                    }
                }
                this.updateConnectionStatus(false, 'Database');
            } catch (error) {
                console.error('Database connection error:', error);
                this.updateConnectionStatus(false, 'Database');
            }
        } else {
            // Check HTTP API connection
            try {
                const response = await fetch(`${this.apiUrl}/api/health`);
                if (response.ok) {
                    this.serverConnected = true;
                    this.updateConnectionStatus(true, 'API');
                }
            } catch (error) {
                this.updateConnectionStatus(false, 'API');
            }
        }
    }

    updateConnectionStatus(connected, label = 'Server') {
        const statusEl = this.container.querySelector('#connectionStatus');
        const statusText = this.container.querySelector('#statusText');
        
        if (connected) {
            statusEl.className = 'connection-status status-connected';
            statusText.textContent = `⊙ ${label} Connected`;
        } else {
            statusEl.className = 'connection-status status-disconnected';
            statusText.textContent = `⊗ ${label} Disconnected`;
        }
    }

    async loadOverview() {
        try {
            let stats;
            
            if (this.mode === 'integrated') {
                const result = await window.electronAPI.database.statistics();
                if (!result.success) {
                    throw new Error(result.error);
                }
                stats = result.data;
            } else {
                const response = await fetch(`${this.apiUrl}/api/statistics`);
                stats = await response.json();
            }

            const overviewContent = this.container.querySelector('#overviewContent');
            overviewContent.innerHTML = `
                <div class="stats-grid">
                    <div class="stat-card">
                        <div class="stat-number">${stats.total_documents || 0}</div>
                        <div class="stat-label">Total Sermons</div>
                    </div>
                    <div class="stat-card">
                        <div class="stat-number">${stats.total_series || 0}</div>
                        <div class="stat-label">Series</div>
                    </div>
                    <div class="stat-card">
                        <div class="stat-number">${stats.total_categories || 0}</div>
                        <div class="stat-label">Categories</div>
                    </div>
                    <div class="stat-card">
                        <div class="stat-number">${stats.total_themes || 0}</div>
                        <div class="stat-label">Themes</div>
                    </div>
                    <div class="stat-card">
                        <div class="stat-number">${stats.total_scriptures || 0}</div>
                        <div class="stat-label">Scriptures</div>
                    </div>
                </div>

                ${stats.top_categories && stats.top_categories.length > 0 ? `
                    <div class="sermon-browser-card">
                        <div class="sermon-browser-card-header">Top Categories</div>
                        ${stats.top_categories.map(c => `
                            <div class="theme-item">
                                <span class="item-name">${c.category}</span>
                                <span class="item-count">${c.count}</span>
                            </div>
                        `).join('')}
                    </div>
                ` : ''}

                ${stats.top_themes && stats.top_themes.length > 0 ? `
                    <div class="sermon-browser-card">
                        <div class="sermon-browser-card-header">Top Themes</div>
                        ${stats.top_themes.map(t => `
                            <div class="theme-item">
                                <span class="item-name">${t.theme}</span>
                                <span class="item-count">${t.count}</span>
                            </div>
                        `).join('')}
                    </div>
                ` : ''}

                ${stats.most_cited_scriptures && stats.most_cited_scriptures.length > 0 ? `
                    <div class="sermon-browser-card">
                        <div class="sermon-browser-card-header">Most Cited Scriptures</div>
                        ${stats.most_cited_scriptures.map(s => `
                            <div class="scripture-item">
                                <span class="item-name">${s.scripture}</span>
                                <span class="item-count">${s.count}</span>
                            </div>
                        `).join('')}
                    </div>
                ` : ''}
            `;
        } catch (error) {
            const overviewContent = this.container.querySelector('#overviewContent');
            overviewContent.innerHTML = `
                <div class="message message-error">
                    <span class="message-icon">⚠️</span>
                    <span>Unable to load statistics: ${error.message}</span>
                </div>
            `;
        }
    }

    async performSearch() {
        const searchType = this.container.querySelector('#searchType').value;
        const searchQuery = this.container.querySelector('#searchQuery').value;

        if (!searchQuery.trim()) {
            this.displayEmptySearchState();
            return;
        }

        try {
            let results;

            if (this.mode === 'integrated') {
                // Use integrated database
                let result;
                switch (searchType) {
                    case 'theme':
                        result = await window.electronAPI.database.searchTheme(searchQuery);
                        break;
                    case 'category':
                        result = await window.electronAPI.database.categoryDetails(searchQuery);
                        break;
                    case 'scripture':
                        result = await window.electronAPI.database.searchScripture(searchQuery);
                        break;
                    case 'book':
                        result = await window.electronAPI.database.searchBook(searchQuery);
                        break;
                    case 'fulltext':
                        result = await window.electronAPI.database.searchFulltext(searchQuery);
                        break;
                }

                if (!result.success) {
                    throw new Error(result.error);
                }

                // Handle category response format (which returns an object, not an array)
                if (searchType === 'category' && result.data.sermons) {
                    results = result.data.sermons;
                } else if (Array.isArray(result.data)) {
                    results = result.data;
                } else {
                    results = [];
                }
            } else {
                // Use HTTP API
                let url;
                switch (searchType) {
                    case 'theme':
                        url = `${this.apiUrl}/api/search/theme/${encodeURIComponent(searchQuery)}`;
                        break;
                    case 'category':
                        url = `${this.apiUrl}/api/categories/${encodeURIComponent(searchQuery)}`;
                        break;
                    case 'scripture':
                        url = `${this.apiUrl}/api/search/scripture/${encodeURIComponent(searchQuery)}`;
                        break;
                    case 'book':
                        url = `${this.apiUrl}/api/search/book/${encodeURIComponent(searchQuery)}`;
                        break;
                    case 'fulltext':
                        url = `${this.apiUrl}/api/search/fulltext/${encodeURIComponent(searchQuery)}`;
                        break;
                }

                const response = await fetch(url);
                const data = await response.json();

                // Handle category response format (which returns an object, not an array)
                if (searchType === 'category' && data.sermons) {
                    results = data.sermons;
                } else if (Array.isArray(data)) {
                    results = data;
                } else {
                    results = [];
                }
            }

            this.displaySearchResults(results);
        } catch (error) {
            const resultsContainer = this.container.querySelector('#searchResults');
            resultsContainer.innerHTML = `
                <div class="message message-error">
                    <span class="message-icon">⚠️</span>
                    <span>Search failed: ${error.message}</span>
                </div>
            `;
        }
    }

    displaySearchResults(results) {
        const resultsContainer = this.container.querySelector('#searchResults');

        if (results.length === 0) {
            resultsContainer.innerHTML = `
                <div class="empty-state">
                    <div class="empty-state-icon">🔍</div>
                    <div class="empty-state-text">No sermons found matching your search</div>
                </div>
            `;
            return;
        }

        resultsContainer.innerHTML = `
            <div class="sermon-browser-card">
                ${results.map(result => `
                    <div class="result-item">
                        <div class="result-title">${result.filename}</div>
                        <div class="result-meta">
                            ${result.series ? `<span class="meta-tag">📚 ${result.series}</span>` : ''}
                            ${result.series_order ? `<span class="meta-tag">Part ${result.series_order}</span>` : ''}
                            ${result.preached_date ? `<span class="meta-tag">📅 ${new Date(result.preached_date).toLocaleDateString()}</span>` : ''}
                            ${result.preached_location ? `<span class="meta-tag">📍 ${result.preached_location}</span>` : ''}
                        </div>
                        <div class="result-summary">${result.summary || ''}</div>
                        ${result.all_themes && result.all_themes.length > 0 ? `
                            <div class="result-themes">
                                <span class="tag-label">Themes:</span>
                                ${result.all_themes.map(t => `<span class="tag">${t}</span>`).join('')}
                            </div>
                        ` : ''}
                        ${result.scriptures && result.scriptures.length > 0 ? `
                            <div class="result-scriptures">
                                <span class="tag-label">Scriptures:</span>
                                ${result.scriptures.map(s => `<span class="tag">${s}</span>`).join('')}
                            </div>
                        ` : ''}
                    </div>
                `).join('')}
            </div>
        `;
    }

    displayEmptySearchState() {
        const resultsContainer = this.container.querySelector('#searchResults');
        resultsContainer.innerHTML = `
            <div class="empty-state">
                <div class="empty-state-icon">🔍</div>
                <div class="empty-state-text">Enter a search query to find sermons</div>
            </div>
        `;
    }

    async loadThemes() {
        try {
            let themes;

            if (this.mode === 'integrated') {
                const result = await window.electronAPI.database.themes();
                if (!result.success) {
                    throw new Error(result.error);
                }
                themes = result.data;
            } else {
                const response = await fetch(`${this.apiUrl}/api/themes`);
                themes = await response.json();
            }

            const themesList = this.container.querySelector('#themesList');
            if (themes.length === 0) {
                themesList.innerHTML = '<p style="color: #999;">No themes available</p>';
                return;
            }

            themesList.innerHTML = themes.map(t => `
                <div class="theme-item">
                    <span class="item-name" onclick="window.sermonBrowser.container.querySelector('#searchType').value='theme'; window.sermonBrowser.container.querySelector('#searchQuery').value='${t.theme}'; window.sermonBrowser.performSearch(); window.sermonBrowser.switchView('search');" style="cursor: pointer; color: #d4a574;">
                        ${t.theme}
                    </span>
                    <span class="item-count">${t.count}</span>
                </div>
            `).join('');
        } catch (error) {
            const themesList = this.container.querySelector('#themesList');
            themesList.innerHTML = `<p style="color: #c85a3f;">Error loading themes: ${error.message}</p>`;
        }
    }

    async loadCategories() {
        try {
            let categories;

            if (this.mode === 'integrated') {
                const result = await window.electronAPI.database.categories();
                if (!result.success) {
                    throw new Error(result.error);
                }
                categories = result.data;
            } else {
                const response = await fetch(`${this.apiUrl}/api/categories`);
                categories = await response.json();
            }

            const categoriesList = this.container.querySelector('#categoriesList');
            if (categories.length === 0) {
                categoriesList.innerHTML = '<p style="color: #999;">No categories available</p>';
                return;
            }

            categoriesList.innerHTML = categories.map(c => `
                <div class="theme-item">
                    <span class="item-name" onclick="window.sermonBrowser.container.querySelector('#searchType').value='category'; window.sermonBrowser.container.querySelector('#searchQuery').value='${c.category}'; window.sermonBrowser.performSearch(); window.sermonBrowser.switchView('search');" style="cursor: pointer; color: #d4a574;">
                        ${c.category}
                    </span>
                    <span class="item-count">${c.count}</span>
                </div>
            `).join('');
        } catch (error) {
            const categoriesList = this.container.querySelector('#categoriesList');
            categoriesList.innerHTML = `<p style="color: #c85a3f;">Error loading categories: ${error.message}</p>`;
        }
    }

    async loadScriptures() {
        try {
            let scriptures;

            if (this.mode === 'integrated') {
                const result = await window.electronAPI.database.scriptures();
                if (!result.success) {
                    throw new Error(result.error);
                }
                scriptures = result.data;
            } else {
                const response = await fetch(`${this.apiUrl}/api/scriptures`);
                scriptures = await response.json();
            }

            const scripturesList = this.container.querySelector('#scripturesList');
            if (Object.keys(scriptures).length === 0) {
                scripturesList.innerHTML = '<p style="color: #999;">No scriptures available</p>';
                return;
            }

            let html = '';
            for (const [testament, books] of Object.entries(scriptures)) {
                html += `<div class="sermon-browser-card" style="margin-bottom: 20px;">
                    <div class="sermon-browser-card-header">${testament}</div>`;
                
                for (const [book, refs] of Object.entries(books)) {
                    html += `<div style="padding: 12px; border-bottom: 1px solid #f0f0f0;">
                        <div style="font-weight: 600; color: #2a2a2a; margin-bottom: 8px;">${book}</div>`;
                    
                    refs.forEach(ref => {
                        html += `
                            <div class="scripture-item" style="padding: 6px 0;">
                                <span class="item-name" onclick="window.sermonBrowser.container.querySelector('#searchType').value='scripture'; window.sermonBrowser.container.querySelector('#searchQuery').value='${ref.reference}'; window.sermonBrowser.performSearch(); window.sermonBrowser.switchView('search');" style="cursor: pointer; color: #d4a574;">
                                    ${ref.reference}
                                </span>
                                <span class="item-count">${ref.count}</span>
                            </div>
                        `;
                    });
                    
                    html += '</div>';
                }
                
                html += '</div>';
            }

            scripturesList.innerHTML = html;
        } catch (error) {
            const scripturesList = this.container.querySelector('#scripturesList');
            scripturesList.innerHTML = `<p style="color: #c85a3f;">Error loading scriptures: ${error.message}</p>`;
        }
    }

    updateConfig(newConfig) {
        this.config = { ...this.config, ...newConfig };
        if (newConfig.apiUrl) {
            this.apiUrl = newConfig.apiUrl;
        }
        if (newConfig.mode) {
            this.mode = newConfig.mode;
        }
        if (newConfig.dbPath) {
            this.dbPath = newConfig.dbPath;
        }
        this.checkConnection();
    }

    /**
     * Set the mode (api or integrated) and optionally the database path
     */
    setMode(mode, dbPath = null) {
        this.mode = mode;
        if (dbPath) {
            this.dbPath = dbPath;
        }
        this.checkConnection();
        this.loadOverview();
    }
}

// Make available globally for onclick handlers
window.sermonBrowser = null;
