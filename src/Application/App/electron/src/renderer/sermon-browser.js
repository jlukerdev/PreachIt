/**
 * Sermon Browser Module
 * Provides search and browsing functionality for sermon library
 * Uses integrated Node.js database access
 */

class SermonBrowser {
    constructor(containerId, config) {
        this.container = document.getElementById(containerId);
        this.config = config || {};
        this.currentView = 'overview';
        this.serverConnected = false;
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
                            <button class="sermon-browser-nav-item" data-view="sermons">
                                <span class="sermon-browser-nav-icon">📖</span>
                                Sermons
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
                            <h1 class="content-title">📊 Overview</h1>
                            <p class="content-subtitle">Statistics and insights from your sermon library</p>
                            <div id="overviewContent">
                                <div class="message message-info">
                                    <span class="message-icon">ℹ️</span>
                                    <span>Connecting to database...</span>
                                </div>
                            </div>
                        </div>

                        <!-- Search View -->
                        <div class="sermon-browser-view" id="search">
                            <h1 class="content-title">🔍 Search</h1>
                            <p class="content-subtitle">Find sermons by search terms</p>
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

                        <!-- Sermons View -->
                        <div class="sermon-browser-view" id="sermons">
                            <h1 class="content-title">📖 Sermons</h1>
                            <p class="content-subtitle">Browse all sermons</p>
                            <div id="sermonsContainer" style="max-height: calc(100vh - 200px); overflow-y: auto;"></div>
                        </div>

                        <!-- Themes View -->
                        <div class="sermon-browser-view" id="themes">
                            <h1 class="content-title">💡 Themes</h1>
                            <p class="content-subtitle">All themes in your sermon library</p>
                            <div class="sermon-browser-card">
                                <div id="themesList"></div>
                            </div>
                        </div>

                        <!-- Categories View -->
                        <div class="sermon-browser-view" id="categories">
                            <h1 class="content-title">📂 Categories</h1>
                            <p class="content-subtitle">All categories in your sermon library</p>
                            <div class="sermon-browser-card">
                                <div id="categoriesList"></div>
                            </div>
                        </div>

                        <!-- Scriptures View -->
                        <div class="sermon-browser-view" id="scriptures">
                            <h1 class="content-title">✝️ Scriptures</h1>
                            <p class="content-subtitle">All scripture references in your sermon library</p>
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

    switchView(viewName, options = {}) {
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
        } else if (viewName === 'sermons') {
            this.loadSermons(options.mode || 'all');
        } else if (viewName === 'search') {
            this.displayEmptySearchState();
        }
    }

    async checkConnection() {
        try {
            if (this.dbPath) {
                const result = await window.electronAPI.database.open(this.dbPath);
                if (result.success) {
                    const healthResult = await window.electronAPI.database.health();
                    if (healthResult.success && healthResult.data.status === 'ok') {
                        this.serverConnected = true;
                        return;
                    }
                }
            }
        } catch (error) {
            console.error('Database connection error:', error);
        }
    }

    async loadOverview() {
        try {
            const result = await window.electronAPI.database.statistics();
            if (!result.success) {
                throw new Error(result.error);
            }
            const stats = result.data;

            const overviewContent = this.container.querySelector('#overviewContent');
            overviewContent.innerHTML = `
                <div class="stats-grid">
                    <div class="stat-card" onclick="window.sermonBrowser.switchView('sermons', {mode: 'all'})" style="cursor: pointer;">
                        <div class="stat-number">${stats.total_documents || 0}</div>
                        <div class="stat-label">Total Sermons</div>
                    </div>
                    <div class="stat-card" onclick="window.sermonBrowser.switchView('sermons', {mode: 'series'})" style="cursor: pointer;">
                        <div class="stat-number">${stats.total_series || 0}</div>
                        <div class="stat-label">Series</div>
                    </div>
                    <div class="stat-card" onclick="window.sermonBrowser.switchView('categories')" style="cursor: pointer;">
                        <div class="stat-number">${stats.total_categories || 0}</div>
                        <div class="stat-label">Categories</div>
                    </div>
                    <div class="stat-card" onclick="window.sermonBrowser.switchView('themes')" style="cursor: pointer;">
                        <div class="stat-number">${stats.total_themes || 0}</div>
                        <div class="stat-label">Themes</div>
                    </div>
                    <div class="stat-card" onclick="window.sermonBrowser.switchView('scriptures')" style="cursor: pointer;">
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
            let result;
            switch (searchType) {
                case 'theme':
                    result = await window.electronAPI.database.searchTheme(searchQuery);
                    break;
                case 'category':
                    result = await window.electronAPI.database.searchCategory(searchQuery);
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

            let results;
            if (Array.isArray(result.data)) {
                results = result.data;
            } else {
                results = [];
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

        resultsContainer.innerHTML = this.renderSermonCards(results);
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

    /**
     * Renders a single sermon item with all metadata
     * @param {Object} sermon - Sermon object with metadata
     * @returns {string} HTML string for the sermon item
     */
    renderSermonCard(sermon) {
        const cardId = `sermon-${Math.random().toString(36).substr(2, 9)}`;
        return `
            <div class="result-item" onclick="window.sermonBrowser.toggleSermonCard('${cardId}')" style="cursor: pointer;">
                <div class="result-title">${sermon.filename}</div>
                <div class="result-meta">
                    ${sermon.series ? `<span class="meta-tag">📚 ${sermon.series} - Part ${sermon.series_order}</span>` : ''}
                    ${sermon.preached_date ? `<span class="meta-tag">📅 ${new Date(sermon.preached_date).toLocaleDateString()} @ ${sermon.preached_location}</span>` : ''}
                    ${sermon.categories && sermon.categories.length > 0 ? sermon.categories.map(c => `<span class="meta-tag">📂 ${c}</span>`).join('') : ''}
                </div>
                <div id="${cardId}-more" style="text-align: left; padding-top: 2px; color: #999; font-size: 11px; #f0f0f0; margin-top: 8px;">More</div>
                <div id="${cardId}-content" style="display: none;">
                    <div class="result-summary">${sermon.summary || ''}</div>
                    ${sermon.themes && sermon.themes.length > 0 ? `
                        <div class="result-themes">
                            <span class="tag-label">Themes:</span>
                            ${sermon.themes.map(t => `<span class="tag">${t}</span>`).join('')}
                        </div>
                    ` : ''}
                    ${sermon.scriptures && sermon.scriptures.length > 0 ? `
                        <div class="result-scriptures">
                            <span class="tag-label">Scriptures:</span>
                            ${sermon.scriptures.map(s => `<span class="tag">${s}</span>`).join('')}
                        </div>
                    ` : ''}
                </div>
            </div>
        `;
    }

    /**
     * Renders multiple sermon cards wrapped in the card container
     * @param {Array} sermons - Array of sermon objects
     * @returns {string} HTML string for the sermon cards with wrapper
     */
    renderSermonCards(sermons) {
        return `
            <div class="sermon-browser-card">
                ${sermons.map(sermon => this.renderSermonCard(sermon)).join('')}
            </div>
        `;
    }

    async loadThemes() {
        try {
            const result = await window.electronAPI.database.themes();
            if (!result.success) {
                throw new Error(result.error);
            }
            const themes = result.data;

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
            const result = await window.electronAPI.database.categories();
            if (!result.success) {
                throw new Error(result.error);
            }
            const categories = result.data;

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
            const result = await window.electronAPI.database.scriptures();
            if (!result.success) {
                throw new Error(result.error);
            }
            const scriptures = result.data;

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

    async loadSermons(mode = 'all') {
        const sermonsContainer = this.container.querySelector('#sermonsContainer');
        
        try {
            sermonsContainer.innerHTML = '<div class="message message-info"><span class="message-icon">⏳</span><span>Loading sermons...</span></div>';
            
            const result = await window.electronAPI.database.sermonsGrouped(mode);
            if (!result.success) {
                throw new Error(result.error);
            }
            
            const data = result.data;
            let html = '';

            if (mode === 'all') {
                // Show all sermons ungrouped (already in standalone array)
                if (data.standalone && data.standalone.length > 0) {
                    html = data.standalone.map(sermon => this.renderSermonCard(sermon)).join('');
                } else {
                    html = '<div class="empty-state"><div class="empty-state-icon">📭</div><div class="empty-state-text">No sermons found</div></div>';
                }
            } else {
                // Show only series groups (collapsible)
                if (data.series && data.series.length > 0) {
                    data.series.forEach(series => {
                        const seriesId = `series-${series.id}`;
                        html += `
                            <div class="sermon-browser-card" style="margin-bottom: 16px;">
                                <div class="sermon-browser-card-header" 
                                     onclick="window.sermonBrowser.toggleSeries('${seriesId}')" 
                                     style="cursor: pointer; display: flex; justify-content: space-between; align-items: center;">
                                    <div>
                                        <span id="${seriesId}-icon">▼</span> 
                                        <strong>${series.name}</strong>
                                        <span style="color: #999; margin-left: 10px;">${series.sermons.length} sermon${series.sermons.length !== 1 ? 's' : ''}</span>
                                    </div>
                                </div>
                                <div id="${seriesId}-content" class="series-content" style="display: none">
                                    ${series.sermons.map(sermon => this.renderSermonCard(sermon)).join('')}
                                </div>
                            </div>
                        `;
                    });
                } else {
                    html = '<div class="empty-state"><div class="empty-state-icon">📭</div><div class="empty-state-text">No sermon series found</div></div>';
                }
            }

            sermonsContainer.innerHTML = html;
        } catch (error) {
            sermonsContainer.innerHTML = `
                <div class="message message-error">
                    <span class="message-icon">⚠️</span>
                    <span>Error loading sermons: ${error.message}</span>
                </div>
            `;
        }
    }

    toggleSeries(seriesId) {
        const content = this.container.querySelector(`#${seriesId}-content`);
        const icon = this.container.querySelector(`#${seriesId}-icon`);
        
        if (content.style.display === 'none') {
            content.style.display = 'block';
            icon.textContent = '▼';
        } else {
            content.style.display = 'none';
            icon.textContent = '▶';
        }
    }

    toggleSermonCard(cardId) {
        const content = this.container.querySelector(`#${cardId}-content`);
        const more = this.container.querySelector(`#${cardId}-more`);
        
        if (content.style.display === 'none') {
            content.style.display = 'block';
            more.style.display = 'none';
        } else {
            content.style.display = 'none';
            more.style.display = 'block';
        }
    }

    updateConfig(newConfig) {
        this.config = { ...this.config, ...newConfig };
        if (newConfig.dbPath) {
            this.dbPath = newConfig.dbPath;
        }
        this.checkConnection();
    }
}

// Make available globally for onclick handlers
window.sermonBrowser = null;
