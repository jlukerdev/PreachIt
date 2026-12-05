/**
 * Sermon Browser Module
 * Provides search and browsing functionality for sermon library
 * Uses integrated Node.js database access
 */

class SermonBrowser {
    constructor(containerId, config) {
        this.container = document.getElementById(containerId);
        this.config = config || {};
        this.currentView = config.initialView || 'overview';
        this.serverConnected = false;
        this.dbPath = config.dbPath || null;
        
        // Constant for general/uncategorized series group name
        this.GENERAL_GROUP_NAME = 'General';
        
        // Pagination state for 'all' sermons mode
        this.sermonsLoading = false;
        this.sermonsHasMore = true;
        this.sermonsOffset = 0;
        this.sermonsLimit = 10;
        
        // Lazy loading state for series
        this.loadedSeries = new Set(); // Track which series have loaded their sermons
        
        // Current sermons view mode
        this.currentSermonsMode = 'all'; // 'all' or 'series'
        
        this.init();
    }

    async init() {
        this.renderHTML();
        this.attachEventListeners();
        await this.checkConnection();  // Wait for connection before loading data
        
        // Load the initial view
        this.switchView(this.currentView);
    }

    renderHTML() {
        this.container.innerHTML = `
            <div class="sermon-browser">
                <div class="sermon-browser-content" style="width: 100%;">
                    <main class="sermon-browser-main" style="width: 100%;">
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
                            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 16px;">
                                <div>
                                    <h1 class="content-title" id="sermonsTitle">📖 Sermons</h1>
                                    <p class="content-subtitle" id="sermonsSubtitle">Browse all sermons</p>
                                </div>
                                <button id="toggleSermonsMode" class="sermon-browser-button" style="margin-top: 8px;">View Series</button>
                            </div>
                            <div id="sermonsContainer" style="max-height: calc(100vh - 250px); overflow-y: auto;"></div>
                        </div>

                        <!-- Themes View -->
                        <div class="sermon-browser-view" id="themes">
                            <h1 class="content-title">💡 Themes</h1>
                            <p class="content-subtitle">All themes in your sermon library</p>
                            <div id="themesList"></div>
                        </div>

                        <!-- Categories View -->
                        <div class="sermon-browser-view" id="categories">
                            <h1 class="content-title">📂 Categories</h1>
                            <p class="content-subtitle">All categories in your sermon library</p>
                            <div id="categoriesList"></div>
                        </div>

                        <!-- Scriptures View -->
                        <div class="sermon-browser-view" id="scriptures">
                            <h1 class="content-title">✝️ Scriptures</h1>
                            <p class="content-subtitle">All scripture references in your sermon library</p>
                            <div id="scripturesList"></div>
                        </div>
                    </main>
                </div>
            </div>
        `;
    }

    attachEventListeners() {
        // Theme, category and scripture links carry their search in data-
        // attributes (escaped as attribute text), never inside inline JS:
        // stored text such as an unparsed reference can contain anything
        this.handleSearchLinkClick = (event) => {
            const link = event.target.closest('[data-search-type]');
            if (link && this.container && this.container.contains(link)) {
                this.searchAndNavigate(link.dataset.searchType, link.dataset.searchQuery);
            }
        };
        this.container.addEventListener('click', this.handleSearchLinkClick);
        // Search input enter key
        const searchQuery = this.container.querySelector('#searchQuery');
        if (searchQuery) {
            searchQuery.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') {
                    this.performSearch();
                }
            });
        }
        
        // Toggle sermons mode button
        const toggleButton = this.container.querySelector('#toggleSermonsMode');
        if (toggleButton) {
            toggleButton.addEventListener('click', () => {
                this.toggleSermonsMode();
            });
        }
    }

    switchView(viewName, options = {}) {
        // Update active view
        this.container.querySelectorAll('.sermon-browser-view').forEach(view => {
            view.classList.remove('active');
        });
        const targetView = this.container.querySelector(`#${viewName}`);
        if (targetView) {
            targetView.classList.add('active');
        }

        this.currentView = viewName;

        // Notify app to update menu state
        if (window.app && typeof window.app.handleSermonBrowserViewChange === 'function') {
            window.app.handleSermonBrowserViewChange(viewName);
        }

        // Load view-specific data
        if (viewName === 'overview') {
            this.loadOverview();
        } else if (viewName === 'themes') {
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
            // The main process loads the database at startup, on config
            // save and after indexing; here we only check it is available
            const healthResult = await window.electronAPI.database.health();
            if (healthResult.success && healthResult.data.status === 'ok') {
                this.serverConnected = true;
                return;
            }
            this.serverConnected = false;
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
            if (!overviewContent) return;
            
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
                                <span class="item-name">${this.escapeText(c.category)}</span>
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
                                <span class="item-name">${this.escapeText(t.theme)}</span>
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
                                <span class="item-name">${this.escapeText(s.scripture)}</span>
                                <span class="item-count">${s.count}</span>
                            </div>
                        `).join('')}
                    </div>
                ` : ''}
            `;
        } catch (error) {
            const overviewContent = this.container?.querySelector('#overviewContent');
            if (overviewContent) {
                overviewContent.innerHTML = `
                    <div class="message message-error">
                        <span class="message-icon">⚠️</span>
                        <span>Unable to load statistics: ${this.escapeText(error.message)}</span>
                    </div>
                `;
            }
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
                    <span>Search failed: ${this.escapeText(error.message)}</span>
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
     * Escape text for HTML content or a double-quoted attribute value
     * @param {*} value - Text to escape (null/undefined become '')
     * @returns {string} Escaped text
     */
    escapeText(value) {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Meta tag for when and where a sermon was preached ('' if neither is known)
     * @param {Object} sermon - Has preached_date and preached_location
     * @returns {string} HTML
     */
    dateLocationTag(sermon) {
        const location = sermon.preached_location ? this.escapeText(sermon.preached_location) : '';
        if (sermon.preached_date) {
            return `<span class="meta-tag">📅 ${this.escapeText(this.formatDate(sermon.preached_date))}${location ? ' @ ' + location : ''}</span>`;
        }
        return location ? `<span class="meta-tag">📍 ${location}</span>` : '';
    }

    /**
     * Format date from yyyy-mm-dd to m/d/yyyy
     * @param {string} dateStr - Date string in yyyy-mm-dd format
     * @returns {string} Formatted date as m/d/yyyy
     */
    formatDate(dateStr) {
        if (!dateStr) return '';
        const [year, month, day] = dateStr.split('-');
        return `${parseInt(month)}/${parseInt(day)}/${year}`;
    }

    /**
     * Navigate to search view with pre-filled query
     * @param {string} searchType - Type of search (theme, category, scripture, etc.)
     * @param {string} query - Search query value
     */
    searchAndNavigate(searchType, query) {
        this.container.querySelector('#searchType').value = searchType;
        this.container.querySelector('#searchQuery').value = query;
        this.performSearch();
        this.switchView('search');
    }

    /**
     * Renders a single sermon item with all metadata
     * @param {Object} sermon - Sermon object with metadata
     * @returns {string} HTML string for the sermon item
     */
    renderSermonCard(sermon) {
        const cardId = `sermon-${Math.random().toString(36).substr(2, 9)}`;
        
        // Separate primary and supporting scriptures
        const primaryScriptures = [];
        const supportingScriptures = [];
        
        if (sermon.scriptures && sermon.scriptures.length > 0) {
            sermon.scriptures.forEach(scripture => {
                // Handle both object format {reference, primary_scripture} and string format
                if (typeof scripture === 'object') {
                    if (scripture.primary_scripture) {
                        primaryScriptures.push(scripture.reference);
                    } else {
                        supportingScriptures.push(scripture.reference);
                    }
                } else {
                    // Fallback for string format (old data)
                    supportingScriptures.push(scripture);
                }
            });
        }
        
        return `
            <div class="result-item" data-sermon-id="${sermon.id}">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 8px;">
                    <div onclick="window.sermonBrowser.toggleSermonCard('${cardId}')" style="cursor: pointer; flex: 1;">
                        <div class="result-title">
                            ${this.escapeText(sermon.title || sermon.filename)}
                            ${primaryScriptures.length > 0 ? `<span class="meta-tag">${primaryScriptures.map(r => this.escapeText(r)).join(', ')}</span>` : ''}
                            ${sermon.series ? `<span class="meta-tag">📚 ${this.escapeText(sermon.series)}${sermon.series_order ? ` - Part ${this.escapeText(sermon.series_order)}` : ''}</span>` : ''}
                        </div>
                        <div class="result-summary">${this.escapeText(sermon.summary)}</div>
                        ${this.renderSnippet(sermon)}
                    </div>
                    <button class="sermon-browser-button" style="padding: 4px 12px; font-size: 12px; background-color: #f5f5f5; color: #666; border: 1px solid #e0e0e0; flex-shrink: 0;" onclick="event.stopPropagation(); window.sermonBrowser.openSermonDetails(${sermon.id})">
                        📖 Open
                    </button>
                </div>
                <div style="padding-top: 8px; border-top: 1px solid #f0f0f0;">
                    <div id="${cardId}-more" style="color: #999; font-size: 10px;">More Info</div>
                </div>
                <div id="${cardId}-content" style="display: none;">
                    <div class="result-meta">
                        ${this.dateLocationTag(sermon)}
                    </div>
                    ${sermon.categories && sermon.categories.length > 0 ? `
                        <div class="result-themes">
                            <span class="tag-label">Categories:</span>
                            ${sermon.categories.map(c => `<span class="tag">${this.escapeText(c)}</span>`).join('')}
                        </div>
                    ` : ''}
                    ${sermon.themes && sermon.themes.length > 0 ? `
                        <div class="result-themes">
                            <span class="tag-label">Themes:</span>
                            ${sermon.themes.map(t => `<span class="tag">${this.escapeText(t)}</span>`).join('')}
                        </div>
                    ` : ''}
                    ${supportingScriptures.length > 0 ? `
                        <div class="result-scriptures">
                            <span class="tag-label">Supporting Verses:</span>
                            ${supportingScriptures.map(s => `<span class="tag">${this.escapeText(s)}</span>`).join('')}
                        </div>
                    ` : ''}
                </div>
            </div>
        `;
    }

    /**
     * Full-text match context for a search hit ('' for other results).
     * sermon.snippet is HTML built in the main process (fts.markedToHtml):
     * its text is already escaped and <mark> is its only tag, so it is
     * inserted as-is. Everything else here is escaped.
     * @param {Object} sermon - Search hit with snippet and matched_in
     * @returns {string} HTML
     */
    renderSnippet(sermon) {
        if (!sermon.snippet && !(sermon.matched_in && sermon.matched_in.length)) return '';
        const labels = {
            title: 'title', summary: 'summary', topics: 'topics', scriptures: 'scriptures',
            application_points: 'application points', series: 'series', body: 'sermon text'
        };
        const matched = (sermon.matched_in || []).map(c => this.escapeText(labels[c] || c)).join(', ');
        return `
            ${sermon.snippet ? `<div class="result-snippet">${sermon.snippet}</div>` : ''}
            ${matched ? `<div class="result-matched-in">Matched in: ${matched}</div>` : ''}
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
        const container = this.container.querySelector('#themes .item-results-container');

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

            themesList.innerHTML = `
                <div class="sermon-browser-card" style="display: flex; flex-wrap: wrap; gap: 12px; padding: 20px;">
                    ${themes.map(t => `
                        <div data-search-type="theme" data-search-query="${this.escapeText(t.theme)}" 
                             style="cursor: pointer; background: #f8f8f8; border: 1px solid #e0e0e0; border-radius: 6px; padding: 8px 14px; display: flex; align-items: center; gap: 8px; transition: all 0.2s; flex-shrink: 0;"
                             onmouseover="this.style.backgroundColor='#d4a574'; this.style.borderColor='#d4a574'; this.style.color='white';"
                             onmouseout="this.style.backgroundColor='#f8f8f8'; this.style.borderColor='#e0e0e0'; this.style.color='inherit';">
                            <span style="font-size: 14px; color: inherit;">${this.escapeText(t.theme)}</span>
                            <span style="background: #d4a574; color: white; border-radius: 10px; padding: 2px 8px; font-size: 11px; font-weight: 600; min-width: 24px; text-align: center;">${t.count}</span>
                        </div>
                    `).join('')}
                </div>
            `;
        } catch (error) {
            const themesList = this.container.querySelector('#themesList');
            if (themesList) {
                themesList.innerHTML = `
                    <div class="message message-error">
                        <span class="message-icon">⚠️</span>
                        <span>Unable to load themes: ${this.escapeText(error.message)}</span>
                    </div>
                `;
            }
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

            categoriesList.innerHTML = `
                <div class="sermon-browser-card" style="display: flex; flex-wrap: wrap; gap: 12px; padding: 20px;">
                    ${categories.map(c => `
                        <div data-search-type="category" data-search-query="${this.escapeText(c.category)}" 
                             style="cursor: pointer; background: #f8f8f8; border: 1px solid #e0e0e0; border-radius: 6px; padding: 8px 14px; display: flex; align-items: center; gap: 8px; transition: all 0.2s; flex-shrink: 0;"
                             onmouseover="this.style.backgroundColor='#d4a574'; this.style.borderColor='#d4a574'; this.style.color='white';"
                             onmouseout="this.style.backgroundColor='#f8f8f8'; this.style.borderColor='#e0e0e0'; this.style.color='inherit';">
                            <span style="font-size: 14px; color: inherit;">${this.escapeText(c.category)}</span>
                            <span style="background: #d4a574; color: white; border-radius: 10px; padding: 2px 8px; font-size: 11px; font-weight: 600; min-width: 24px; text-align: center;">${c.count}</span>
                        </div>
                    `).join('')}
                </div>
            `;
        } catch (error) {
            const categoriesList = this.container.querySelector('#categoriesList');
            if (categoriesList) {
                categoriesList.innerHTML = `
                    <div class="message message-error">
                        <span class="message-icon">⚠️</span>
                        <span>Unable to load categories: ${this.escapeText(error.message)}</span>
                    </div>
                `;
            }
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
                    <div class="sermon-browser-card-header">${this.escapeText(testament)}</div>`;
                
                for (const [book, refs] of Object.entries(books)) {
                    html += `<div style="padding: 12px; border-bottom: 1px solid #f0f0f0;">
                        <div style="font-weight: 600; color: #2a2a2a; margin-bottom: 8px;">${this.escapeText(book)}</div>`;
                    
                    refs.forEach(ref => {
                        html += `
                            <div class="scripture-item" style="padding: 6px 0;">
                                <span class="item-name" data-search-type="scripture" data-search-query="${this.escapeText(ref.reference)}" style="cursor: pointer; color: #d4a574;">
                                    ${this.escapeText(ref.reference)}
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
            if (scripturesList) {
                scripturesList.innerHTML = `
                    <div class="message message-error">
                        <span class="message-icon">⚠️</span>
                        <span>Unable to load scriptures: ${this.escapeText(error.message)}</span>
                    </div>
                `;
            }
        }
    }

    async loadSermons(mode = 'all') {
        this.currentSermonsMode = mode;
        const sermonsContainer = this.container.querySelector('#sermonsContainer');
        
        // Update header and button
        const title = this.container.querySelector('#sermonsTitle');
        const subtitle = this.container.querySelector('#sermonsSubtitle');
        const toggleButton = this.container.querySelector('#toggleSermonsMode');
        
        if (mode === 'all') {
            if (title) title.textContent = '📖 Sermons';
            if (subtitle) subtitle.textContent = 'Browse all sermons';
            if (toggleButton) toggleButton.textContent = 'View Series';
        } else {
            if (title) title.textContent = '📚 Sermon Series';
            if (subtitle) subtitle.textContent = 'Browse sermons by series';
            if (toggleButton) toggleButton.textContent = 'View All Sermons';
        }
        
        // Reset pagination state
        this.sermonsLoading = false;
        this.sermonsHasMore = false;
        this.sermonsOffset = 0;

        try {
            if (mode === 'all') {
                sermonsContainer.innerHTML = '<div class="message message-info"><span class="message-icon">⏳</span><span>Loading sermons...</span></div>';
                
                // Load first page
                const result = await window.electronAPI.database.sermonsPage(this.sermonsLimit, this.sermonsOffset);
                if (!result.success) {
                    throw new Error(result.error);
                }
                
                let sermons = result.data;
                this.sermonsOffset += sermons.length;
                this.sermonsHasMore = sermons.length === this.sermonsLimit;
                
                if (sermons.length === 0) {
                    sermonsContainer.innerHTML = '<p style="color: #999;">No sermons available</p>';
                    return;
                } else {
                    sermonsContainer.innerHTML = sermons.map(sermon => this.renderSermonCard(sermon)).join('');
                    
                    // Attach scroll listener for infinite scroll
                    sermonsContainer.removeEventListener('scroll', this.handleSermonsScroll);
                    this.handleSermonsScroll = this.handleSermonsScroll.bind(this);
                    sermonsContainer.addEventListener('scroll', this.handleSermonsScroll);
                }
            } else {
                // Load series metadata only (without sermons)
                this.loadedSeries.clear();
                sermonsContainer.innerHTML = '<div class="message message-info"><span class="message-icon">⏳</span><span>Loading series...</span></div>';
                
                const result = await window.electronAPI.database.seriesMetadata();
                if (!result.success) {
                    throw new Error(result.error);
                }
                
                const seriesList = result.data;
                
                if (seriesList.length === 0) {
                    sermonsContainer.innerHTML = '<p style="color: #999;">No sermon series available</p>';
                } else {
                    // Group series by top-level name (text before colon)
                    const seriesGroups = new Map();
                    
                    seriesList.forEach(series => {
                        if (series.name.includes(':')) {
                            const [topLevel, ...rest] = series.name.split(':');
                            const topLevelTrimmed = topLevel.trim();
                            const subName = rest.join(':').trim();
                            
                            if (!seriesGroups.has(topLevelTrimmed)) {
                                seriesGroups.set(topLevelTrimmed, []);
                            }
                            seriesGroups.get(topLevelTrimmed).push({ ...series, subName });
                        } else {
                            // Add standalone series to "General" group
                            if (!seriesGroups.has(this.GENERAL_GROUP_NAME)) {
                                seriesGroups.set(this.GENERAL_GROUP_NAME, []);
                            }
                            seriesGroups.get(this.GENERAL_GROUP_NAME).push({ ...series, subName: series.name });
                        }
                    });
                    
                    let html = '';
                    
                    // Render grouped series (General first, then alphabetically)
                    const sortedGroups = Array.from(seriesGroups.entries()).sort((a, b) => {
                        const [nameA] = a;
                        const [nameB] = b;
                        if (nameA === this.GENERAL_GROUP_NAME) return -1;
                        if (nameB === this.GENERAL_GROUP_NAME) return 1;
                        return nameA.localeCompare(nameB);
                    });
                    
                    sortedGroups.forEach(([groupName, groupSeries]) => {
                        const groupId = `group-${groupName.replace(/[^a-zA-Z0-9]/g, '-')}`;
                        const totalSermons = groupSeries.reduce((sum, s) => sum + s.sermon_count, 0);
                        
                        html += `
                            <div style="margin-bottom: 24px;">
                                <div onclick="window.sermonBrowser.toggleGroup('${groupId}')" 
                                     style="cursor: pointer; padding: 12px 0; border-bottom: 2px solid #e0e0e0;">
                                    <div style="display: flex; justify-content: space-between; align-items: center;">
                                        <div>
                                            <span id="${groupId}-icon" style="display: inline-block; transition: transform 0.3s ease; margin-right: 8px; font-size: 12px;">▶</span>
                                            <strong style="font-size: 18px; color: #2a2a2a;">${this.escapeText(groupName)}</strong>
                                        </div>
                                        <span style="color: #999; font-size: 13px;">Click to view ${groupSeries.length} series</span>
                                    </div>
                                </div>
                                <div id="${groupId}-content" style="display: none; overflow: hidden;">
                                    <div style="padding: 16px 0;">
                        `;
                        
                        groupSeries.forEach(series => {
                            const seriesId = `series-${series.id}`;
                            html += `
                                <div class="sermon-browser-card" style="margin-bottom: 12px;">
                                    <div class="sermon-browser-card-header" 
                                         onclick="window.sermonBrowser.toggleSeries('${seriesId}', ${series.id})" 
                                         style="cursor: pointer; display: flex; justify-content: space-between; align-items: center;">
                                        <div>
                                            <span id="${seriesId}-icon">▶</span> 
                                            <strong>${this.escapeText(series.subName)}</strong>
                                            <span style="color: #999; margin-left: 10px;">${series.sermon_count} sermon${series.sermon_count !== 1 ? 's' : ''}</span>
                                        </div>
                                    </div>
                                    <div id="${seriesId}-content" class="series-content" style="display: none">
                                        <div class="message message-info" style="margin: 12px;"><span class="message-icon">⏳</span><span>Loading sermons...</span></div>
                                    </div>
                                </div>
                            `;
                        });
                        
                        html += `
                                    </div>
                                </div>
                            </div>
                        `;
                    });
                    
                    sermonsContainer.innerHTML = html;
                }
            }
        } catch (error) {
            sermonsContainer.innerHTML = `
                <div class="message message-error">
                    <span class="message-icon">⚠️</span>
                    <span>Error loading sermons: ${this.escapeText(error.message)}</span>
                </div>
            `;
        }
    }

    async handleSermonsScroll() {
        if (this.sermonsLoading || !this.sermonsHasMore) {
            return;
        }
        
        const sermonsContainer = this.container.querySelector('#sermonsContainer');
        const scrollThreshold = 200; // Load more when within 200px of bottom
        
        const scrollPosition = sermonsContainer.scrollTop + sermonsContainer.clientHeight;
        const scrollHeight = sermonsContainer.scrollHeight;
        
        if (scrollHeight - scrollPosition < scrollThreshold) {
            await this.loadMoreSermons();
        }
    }

    async loadMoreSermons() {
        if (this.sermonsLoading || !this.sermonsHasMore) {
            return;
        }
        
        this.sermonsLoading = true;
        const sermonsContainer = this.container.querySelector('#sermonsContainer');
        
        try {
            // Add loading indicator
            const loadingDiv = document.createElement('div');
            loadingDiv.className = 'message message-info';
            loadingDiv.style.margin = '16px';
            loadingDiv.innerHTML = '<span class="message-icon">⏳</span><span>Loading more sermons...</span>';
            loadingDiv.id = 'loading-more';
            sermonsContainer.appendChild(loadingDiv);
            
            const result = await window.electronAPI.database.sermonsPage(this.sermonsLimit, this.sermonsOffset);
            if (!result.success) {
                throw new Error(result.error);
            }
            
            let sermons = result.data;
            this.sermonsOffset += sermons.length;
            this.sermonsHasMore = sermons.length === this.sermonsLimit;
            
            // Remove loading indicator
            const loadingIndicator = document.getElementById('loading-more');
            if (loadingIndicator) {
                loadingIndicator.remove();
            }
            
            // Append new sermons
            if (sermons.length > 0) {
                const fragment = document.createElement('div');
                fragment.innerHTML = sermons.map(sermon => this.renderSermonCard(sermon)).join('');
                while (fragment.firstChild) {
                    sermonsContainer.appendChild(fragment.firstChild);
                }
            }
            
            if (!this.sermonsHasMore) {
                const endDiv = document.createElement('div');
                endDiv.style.textAlign = 'center';
                endDiv.style.padding = '16px';
                endDiv.style.color = '#999';
                endDiv.style.fontSize = '14px';
                endDiv.textContent = '— End of sermons —';
                sermonsContainer.appendChild(endDiv);
            }
        } catch (error) {
            const loadingIndicator = document.getElementById('loading-more');
            if (loadingIndicator) {
                loadingIndicator.innerHTML = `
                    <span class="message-icon">⚠️</span>
                    <span>Error loading more sermons: ${this.escapeText(error.message)}</span>
                `;
            }
        } finally {
            this.sermonsLoading = false;
        }
    }

    toggleSermonsMode() {
        const newMode = this.currentSermonsMode === 'all' ? 'series' : 'all';
        this.loadSermons(newMode);
    }

    toggleGroup(groupId) {
        const content = this.container.querySelector(`#${groupId}-content`);
        const icon = this.container.querySelector(`#${groupId}-icon`);
        
        if (content.style.display === 'none') {
            content.style.display = 'block';
            icon.style.transform = 'rotate(90deg)';
        } else {
            icon.style.transform = 'rotate(0deg)';
            content.style.display = 'none';
        }
    }

    toggleSeries(seriesId, seriesDbId = null) {
        const content = this.container.querySelector(`#${seriesId}-content`);
        const icon = this.container.querySelector(`#${seriesId}-icon`);
        
        if (content.style.display === 'none') {
            content.style.display = 'block';
            icon.textContent = '▼';
            
            // Lazy load sermons if not already loaded
            if (seriesDbId && !this.loadedSeries.has(seriesDbId)) {
                this.loadSeriesSermons(seriesDbId, seriesId);
            }
        } else {
            content.style.display = 'none';
            icon.textContent = '▶';
        }
    }

    async loadSeriesSermons(seriesDbId, seriesId) {
        this.loadedSeries.add(seriesDbId);
        const content = this.container.querySelector(`#${seriesId}-content`);
        
        try {
            const result = await window.electronAPI.database.sermonsBySeries(seriesDbId);
            if (!result.success) {
                throw new Error(result.error);
            }
            
            let sermons = result.data;
            
            // Sort sermons by series_order (or date if no order)
            sermons.sort((a, b) => {
                if (a.series_order && b.series_order) {
                    return a.series_order - b.series_order;
                }
                const dateA = a.preached_date ? new Date(a.preached_date) : new Date(0);
                const dateB = b.preached_date ? new Date(b.preached_date) : new Date(0);
                return dateA - dateB; // Ascending for series
            });
            
            if (sermons.length === 0) {
                content.innerHTML = '<div style="padding: 12px; color: #999;">No sermons in this series</div>';
            } else {
                content.innerHTML = sermons.map(sermon => this.renderSermonCard(sermon)).join('');
            }
        } catch (error) {
            content.innerHTML = `
                <div class="message message-error" style="margin: 12px;">
                    <span class="message-icon">⚠️</span>
                    <span>Error loading sermons: ${this.escapeText(error.message)}</span>
                </div>
            `;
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

    /**
     * Open sermon details in overlay
     * @param {number} sermonId - The sermon ID to display
     */
    async openSermonDetails(sermonId) {
        try {
            // Get comprehensive sermon details via electronAPI
            const result = await window.electronAPI.database.sermonDetails(sermonId);
            if (!result.success) {
                throw new Error(result.error);
            }
            const sermon = result.data;

            this.renderSermonDetails(sermon);

            // Show overlay
            const overlay = document.getElementById('sermon-detail-overlay');
            overlay.style.display = 'flex';
            
            // Prevent body scroll
            document.body.style.overflow = 'hidden';
        } catch (error) {
            console.error('Error loading sermon details:', error);
            alert('Failed to load sermon details: ' + error.message);
        }
    }

    /**
     * Render the detail overlay's header tags (archived, series, date,
     * location, and "Edited" when the user has overridden any field)
     * @param {Object} sermon - The sermon data object
     */
    renderSermonMeta(sermon) {
        let metaHTML = '';
        if (sermon.archived) {
            metaHTML += `<span class="meta-tag" style="background-color: #ff9800; color: white;">📦 Archived</span>`;
        }
        if (sermon.series) {
            metaHTML += `<span class="meta-tag">📚 ${this.escapeText(sermon.series)}${sermon.series_order ? ` - Part ${this.escapeText(sermon.series_order)}` : ''}</span>`;
        }
        metaHTML += this.dateLocationTag(sermon);
        if (sermon.edited_fields && sermon.edited_fields.length > 0) {
            const edited = sermon.edited_fields.map(f => SermonBrowser.FIELD_LABELS[f] || f).join(', ');
            metaHTML += `<span class="meta-tag edited-tag" title="Edited in Preach It: ${this.escapeText(edited)}">✏️ Edited</span>`;
        }
        document.getElementById('sermon-detail-meta').innerHTML = metaHTML;
    }

    /**
     * Render sermon details into the overlay
     * @param {Object} sermon - The sermon data object
     */
    renderSermonDetails(sermon) {
        // Populate the overlay
        const overlay = document.getElementById('sermon-detail-overlay');
        const title = document.getElementById('sermon-detail-title');
        const body = document.getElementById('sermon-detail-body');
        const actions = document.getElementById('sermon-detail-actions');

            title.textContent = sermon.title || sermon.filename;

            this.renderSermonMeta(sermon);

            // Build body content
            let bodyHTML = '';

            // Summary section (plain text, no title or card)
            if (sermon.summary) {
                bodyHTML += `
                    <div class="sermon-detail-section">
                        <div class="sermon-detail-section-content">
                            <div class="sermon-summary-plain" id="summary-view">${this.escapeText(sermon.summary)}</div>
                        </div>
                    </div>
                `;
            }

            // Parse additional_metadata if available
            let additionalMetadata = null;
            if (sermon.additional_metadata) {
                try {
                    additionalMetadata = JSON.parse(sermon.additional_metadata);
                } catch (e) {
                    console.error('Error parsing additional_metadata:', e);
                }
            }

            // Categories section
            if (sermon.categories && sermon.categories.length > 0) {
                bodyHTML += `
                    <div class="sermon-detail-section">
                        <div style="display: flex; align-items: center; gap: 12px;">
                            <div class="sermon-detail-section-title" style="font-size: 12px; color: #888; margin: 0;">📂 Categories</div>
                            <div style="display: flex; flex-wrap: wrap; gap: 6px; flex: 1;">
                                ${sermon.categories.map(cat => `<span class="detail-tag category">${this.escapeText(cat)}</span>`).join('')}
                            </div>
                        </div>
                    </div>
                `;
            }

            // Themes section
            if (sermon.themes && sermon.themes.length > 0) {
                bodyHTML += `
                    <div class="sermon-detail-section">
                        <div style="display: flex; align-items: center; gap: 12px;">
                            <div class="sermon-detail-section-title" style="font-size: 12px; color: #888; margin: 0;">💡 Themes</div>
                            <div style="display: flex; flex-wrap: wrap; gap: 6px; flex: 1;">
                                ${sermon.themes.map(theme => `<span class="detail-tag theme">${this.escapeText(theme)}</span>`).join('')}
                            </div>
                        </div>
                    </div>
                `;
            }

            // Tone section
            if (additionalMetadata && additionalMetadata.tone && additionalMetadata.tone.length > 0) {
                bodyHTML += `
                    <div class="sermon-detail-section">
                        <div style="display: flex; align-items: center; gap: 12px;">
                            <div class="sermon-detail-section-title" style="font-size: 12px; color: #888; margin: 0;">🎵 Tones</div>
                            <div style="display: flex; flex-wrap: wrap; gap: 6px; flex: 1;">
                                ${additionalMetadata.tone.map(t => `<span class="detail-tag">${this.escapeText(t)}</span>`).join('')}
                            </div>
                        </div>
                    </div>
                `;
            }

            // Application Points / Sermon Points section (above Scriptures)
            if (additionalMetadata && additionalMetadata.application_points && additionalMetadata.application_points.length > 0) {
                const pointsHTML = `
                    <table class="scripture-table" style="width: 100%;">
                        <tbody>
                            ${additionalMetadata.application_points.map(point => `
                                <tr class="scripture-row">
                                    <td style="padding: 12px 8px; border-bottom: 1px solid #f0f0f0; vertical-align: top;">
                                        <div style="font-weight: 600; color: #2a2a2a; margin-bottom: 4px;">${this.escapeText(point.point)}</div>
                                        <div style="color: #666; font-size: 13px; line-height: 1.5;">${this.escapeText(point.description)}</div>
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                `;

                bodyHTML += `
                    <div class="sermon-detail-section">
                        <div class="sermon-detail-section-title collapsible collapsed" onclick="window.sermonBrowser.toggleSection(this)" style="display: flex; align-items: center; gap: 8px;">
                            <span class="collapse-arrow" style="font-size: 10px;">▶</span>
                            <span>📝 Sermon Points (${additionalMetadata.application_points.length})</span>
                        </div>
                        <div class="sermon-detail-section-content collapsed" style="max-height: 400px; overflow-y: auto;">
                            ${pointsHTML}
                        </div>
                    </div>
                `;
            }

            // Scriptures section (collapsible)
            if (sermon.scriptures && sermon.scriptures.length > 0) {
                const scripturesHTML = `
                    <table class="scripture-table">
                        <tbody>
                            ${sermon.scriptures.map(scripture => `
                                <tr class="scripture-row">
                                    <td class="scripture-reference-col">
                                        ${this.escapeText(scripture.reference)}
                                        ${scripture.primary_scripture ? ' <span class="primary-icon">⭐</span>' : ''}
                                    </td>
                                    <td class="scripture-context-col">
                                        ${scripture.context ? this.escapeText(scripture.context) : '<span style="color: #999; font-style: italic;">No context</span>'}
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                `;

                bodyHTML += `
                    <div class="sermon-detail-section">
                        <div class="sermon-detail-section-title collapsible collapsed" onclick="window.sermonBrowser.toggleSection(this)" style="display: flex; align-items: center; gap: 8px;">
                            <span class="collapse-arrow" style="font-size: 10px;">▶</span>
                            <span>✝️ Scripture References (${sermon.scriptures.length})</span>
                        </div>
                        <div class="sermon-detail-section-content collapsed" style="max-height: 300px; overflow-y: auto;">
                            ${scripturesHTML}
                        </div>
                    </div>
                `;
            }

            // Series sermons section (collapsible)
            if (sermon.series_sermons && sermon.series_sermons.length > 0) {
                const seriesHTML = `
                    <table class="scripture-table" style="width: 100%;">
                        <thead>
                            <tr>
                                <th style="text-align: left; padding: 8px; border-bottom: 1px solid #e0e0e0; font-weight: 600; color: #666; font-size: 11px; text-transform: uppercase;">Sermon</th>
                                <th style="text-align: center; padding: 8px; border-bottom: 1px solid #e0e0e0; font-weight: 600; color: #666; font-size: 11px; text-transform: uppercase; width: 80px;">Part #</th>
                                <th style="text-align: center; padding: 8px; border-bottom: 1px solid #e0e0e0; font-weight: 600; color: #666; font-size: 11px; text-transform: uppercase; width: 120px;">Date</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${sermon.series_sermons.map(s => `
                                <tr class="scripture-row" onclick="window.sermonBrowser.openSermonDetails(${s.id})" style="cursor: pointer;">
                                    <td style="padding: 10px 8px; border-bottom: 1px solid #f0f0f0;">
                                        ${this.escapeText(s.title || s.filename)}
                                    </td>
                                    <td style="padding: 10px 8px; border-bottom: 1px solid #f0f0f0; text-align: center; color: #666;">
                                        ${s.series_order ? this.escapeText(s.series_order) : '—'}
                                    </td>
                                    <td style="padding: 10px 8px; border-bottom: 1px solid #f0f0f0; text-align: center; color: #666; font-size: 13px;">
                                        ${s.preached_date ? this.escapeText(this.formatDate(s.preached_date)) : '—'}
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                `;

                bodyHTML += `
                    <div class="sermon-detail-section">
                        <div class="sermon-detail-section-title collapsible collapsed" onclick="window.sermonBrowser.toggleSection(this)" style="display: flex; align-items: center; gap: 8px;">
                            <span class="collapse-arrow" style="font-size: 10px;">▶</span>
                            <span>📚 Other Sermons in Series (${sermon.series_sermons.length})</span>
                        </div>
                        <div class="sermon-detail-section-content collapsed" style="max-height: 300px; overflow-y: auto;">
                            ${seriesHTML}
                        </div>
                    </div>
                `;
            }

            // Timestamp
            if (sermon.indexed_at) {
                const indexedDate = new Date(sermon.indexed_at);
                bodyHTML += `
                    <div class="sermon-timestamp">
                        Added to index: ${indexedDate.toLocaleString()}
                    </div>
                `;
            }

            body.innerHTML = bodyHTML;
            
            // Store sermon data for edit mode
            overlay.dataset.sermonId = sermon.id;
            overlay.dataset.filename = sermon.filename;
            overlay.dataset.archived = sermon.archived || 0;
            overlay.dataset.sermonData = JSON.stringify(sermon);

            // Update action buttons
            const archiveLabel = sermon.archived ? 'Unarchive' : 'Archive';
            const revealLabel = navigator.platform.startsWith('Mac') ? 'Reveal in Finder' : 'Show in Explorer';
            actions.innerHTML = `
                <button class="sermon-detail-button archive-button" onclick="window.sermonBrowser.toggleArchiveSermon()" title="${archiveLabel} this sermon">
                    ${sermon.archived ? '📤' : '📦'} ${archiveLabel}
                </button>
                <button class="sermon-detail-button secondary edit-button" onclick="window.sermonBrowser.toggleEditMode()">
                    ✏️ Edit
                </button>
                <button class="sermon-detail-button secondary" onclick="window.sermonBrowser.revealSermonDocument()" title="Show the document in its folder">
                    📁 ${revealLabel}
                </button>
                <button class="sermon-detail-button primary" onclick="window.sermonBrowser.openSermonDocument()" title="Open the Word document">
                    📄 Open document
                </button>
            `;
            this.updateEditingAvailability();
    }

    /**
     * Disable editing, reverting and archiving while the indexer is running:
     * a --reindex run deletes and re-creates the sermon rows (and restores
     * edits saved before it started), and the app reopens the database
     * connection when the run ends.
     */
    updateEditingAvailability() {
        const indexing = !!(window.app && window.app.state && window.app.state.indexing);
        const overlay = document.getElementById('sermon-detail-overlay');
        if (!overlay) return;
        overlay.querySelectorAll('.edit-button, .archive-button, .save-button, .revert-field-button').forEach(button => {
            if (button.dataset.title === undefined) {
                button.dataset.title = button.title || '';
            }
            button.disabled = indexing;
            button.title = indexing ? 'Unavailable while indexing is running' : button.dataset.title;
        });
    }

    /**
     * Close sermon details overlay
     */
    closeSermonDetails() {
        const overlay = document.getElementById('sermon-detail-overlay');
        overlay.style.display = 'none';
        document.body.style.overflow = '';
        
        // Reset edit mode
        this.exitEditMode();
    }

    /**
     * Toggle collapsible section in detail view
     * @param {HTMLElement} titleElement - The section title element
     */
    toggleSection(titleElement) {
        const content = titleElement.nextElementSibling;
        const arrow = titleElement.querySelector('.collapse-arrow');
        
        titleElement.classList.toggle('collapsed');
        content.classList.toggle('collapsed');
        
        // Rotate arrow indicator
        if (arrow) {
            arrow.textContent = titleElement.classList.contains('collapsed') ? '▶' : '▼';
        }
    }

    /**
     * Toggle edit mode for sermon details
     */
    async toggleEditMode() {
        const overlay = document.getElementById('sermon-detail-overlay');
        const isEditMode = overlay.classList.contains('edit-mode');

        if (isEditMode) {
            this.exitEditMode();
        } else {
            this.enterEditMode();
        }
    }

    /**
     * Enter edit mode
     */
    enterEditMode() {
        const overlay = document.getElementById('sermon-detail-overlay');
        const body = document.getElementById('sermon-detail-body');
        const actions = document.getElementById('sermon-detail-actions');

        overlay.classList.add('edit-mode');

        // Current (possibly edited) values come from the stored sermon data
        const sermon = JSON.parse(overlay.dataset.sermonData);
        // Form field names -> stored field names
        const stored = { summary: 'summary', date: 'preached_date', location: 'preached_location' };
        const editedFields = new Set(sermon.edited_fields || []);
        const edited = { has: (field) => editedFields.has(stored[field] || field) };
        const esc = (value) => this.escapeText(value);

        // Label plus, for an edited field, a button to go back to the indexed value
        const label = (field, text) => `
            <label class="edit-label" for="edit-${field}">${text}${edited.has(field) ? `
                <button type="button" class="revert-field-button" data-field="${stored[field] || field}" onclick="window.sermonBrowser.revertSermonField('${field}')"
                        title="Discard your edit and use the value found in the document">↺ Revert to indexed</button>` : ''}
            </label>`;

        const summaryField = `
            <div class="edit-field" style="margin-top: 0;">
                ${label('summary', 'Summary')}
                <textarea class="edit-textarea" id="edit-summary">${esc(sermon.summary)}</textarea>
            </div>
        `;

        // Replace the summary in place, or add the field if there is no summary
        const summaryDiv = body.querySelector('#summary-view');
        if (summaryDiv) {
            summaryDiv.innerHTML = summaryField;
        }

        // Date and location (and the summary, if it had no place) at the top
        const editFields = document.createElement('div');
        editFields.className = 'sermon-detail-section';
        editFields.id = 'edit-fields-section';
        editFields.innerHTML = `
            <div class="sermon-detail-section-title">📅 Sermon Details</div>
            <div class="sermon-detail-section-content" style="max-height: none;">
                ${summaryDiv ? '' : summaryField}
                <div class="edit-field">
                    ${label('date', 'Preached Date')}
                    <input type="date" class="edit-input" id="edit-date" value="${esc(sermon.preached_date)}">
                    <div class="edit-hint">Clear the date to remove it</div>
                </div>
                <div class="edit-field">
                    ${label('location', 'Preached Location')}
                    <input type="text" class="edit-input" id="edit-location" value="${esc(sermon.preached_location)}" placeholder="Church or venue name">
                </div>
            </div>
        `;
        body.insertBefore(editFields, body.firstChild);

        // What the controls report for the stored values (a textarea
        // normalises line endings, a date input shows '' for a date it can't
        // parse): saving compares against these, so untouched fields are
        // never sent
        this.editBaseline = this.readEditControls();

        // Update action buttons
        actions.innerHTML = `
            <button class="sermon-detail-button secondary" onclick="window.sermonBrowser.exitEditMode()">
                ✕ Cancel
            </button>
            <button class="sermon-detail-button primary save-button" onclick="window.sermonBrowser.saveSermonEdits()">
                💾 Save Changes
            </button>
        `;
        this.updateEditingAvailability();
    }

    /**
     * Current values of the edit form's controls, keyed by stored field name
     * (only the controls that are present)
     */
    readEditControls() {
        const values = {};
        for (const [field, inputId] of Object.entries(SermonBrowser.EDIT_INPUTS)) {
            const input = document.getElementById(inputId);
            if (input) {
                values[field] = input.value;
            }
        }
        return values;
    }

    /**
     * Discard the user's edit of one field. Stays in edit mode: only that
     * field's control is reset (to the indexed value); other unsaved changes
     * in the form are kept.
     * @param {string} field - summary, date or location (as in the edit form)
     */
    async revertSermonField(field) {
        const fields = { summary: 'summary', date: 'preached_date', location: 'preached_location', title: 'title' };
        const storedField = fields[field] || field;
        const overlay = document.getElementById('sermon-detail-overlay');
        const sermonId = parseInt(overlay.dataset.sermonId);
        try {
            const result = await window.electronAPI.database.revertSermonField(sermonId, storedField);
            if (!result.success) {
                throw new Error(result.error);
            }
            const details = await window.electronAPI.database.sermonDetails(sermonId);
            if (!details.success) {
                throw new Error(details.error);
            }
            const sermon = details.data;
            overlay.dataset.sermonData = JSON.stringify(sermon);

            const input = document.getElementById(SermonBrowser.EDIT_INPUTS[storedField]);
            if (input) {
                input.value = sermon.indexed[storedField] ?? '';
                // The reverted value is now the saved one
                if (this.editBaseline) {
                    this.editBaseline[storedField] = input.value;
                }
            }
            overlay.querySelector(`.revert-field-button[data-field="${storedField}"]`)?.remove();
            this.renderSermonMeta(sermon);
            await this.refreshSermonCard(sermonId);
        } catch (error) {
            console.error('Error reverting sermon field:', error);
            alert('Failed to revert: ' + error.message);
        }
    }

    /**
     * Exit edit mode without saving
     */
    exitEditMode() {
        const overlay = document.getElementById('sermon-detail-overlay');
        if (!overlay.classList.contains('edit-mode')) {
            return;
        }

        overlay.classList.remove('edit-mode');
        this.editBaseline = null;

        // Restore the sermon details from stored data instead of reloading
        const sermonData = JSON.parse(overlay.dataset.sermonData);
        if (sermonData) {
            this.renderSermonDetails(sermonData);
        }
    }

    /**
     * Save edited sermon details
     */
    async saveSermonEdits() {
        try {
            const overlay = document.getElementById('sermon-detail-overlay');
            const sermonId = parseInt(overlay.dataset.sermonId);
            
            // Send only fields the user changed (compared with what the
            // controls showed on entering edit mode); an emptied field is
            // cleared, the date included
            const baseline = this.editBaseline || {};
            const current = this.readEditControls();
            const updates = {};
            for (const [field, value] of Object.entries(current)) {
                if (value !== baseline[field]) {
                    updates[field] = value;
                }
            }

            if (Object.keys(updates).length === 0) {
                // Nothing changed: back to the details view, overlay stays open
                this.exitEditMode();
                return;
            }

            // Update database via electronAPI
            const result = await window.electronAPI.database.updateSermon(sermonId, updates);
            if (!result.success) {
                throw new Error(result.error);
            }

            // Refresh the sermon card with updated data
            await this.refreshSermonCard(sermonId);

            // Close the overlay after successful save
            this.closeSermonDetails();

        } catch (error) {
            console.error('Error saving sermon edits:', error);
            alert('Failed to save changes: ' + error.message);
        }
    }

    /**
     * Refresh a specific sermon card with updated data
     * @param {number} sermonId - ID of the sermon to refresh
     */
    async refreshSermonCard(sermonId) {
        try {
            // Find the card element by sermon ID
            const cardElement = document.querySelector(`[data-sermon-id="${sermonId}"]`);
            if (!cardElement) {
                console.log('Card not found for sermon ID:', sermonId);
                return;
            }

            // Fetch updated sermon data
            const result = await window.electronAPI.database.sermonDetails(sermonId);
            if (!result.success) {
                throw new Error(result.error);
            }
            const updatedSermon = result.data;

            // Update the summary (only editable field in the card)
            const summaryElement = cardElement.querySelector('.result-summary');
            if (summaryElement) {
                summaryElement.textContent = updatedSermon.summary || '';
            }

            // Update date and location in the "More Info" section
            const cardId = cardElement.querySelector('[id$="-content"]')?.id.replace('-content', '');
            if (cardId) {
                const contentElement = document.getElementById(`${cardId}-content`);
                if (contentElement) {
                    const metaSection = contentElement.querySelector('.result-meta');
                    if (metaSection) {
                        // Update or create date/location meta tag
                        metaSection.innerHTML = this.dateLocationTag(updatedSermon);
                    }
                }
            }

            console.log('Sermon card refreshed for ID:', sermonId);
        } catch (error) {
            console.error('Error refreshing sermon card:', error);
            // Don't show alert - this is a non-critical enhancement
        }
    }

    /**
     * Open the current sermon's document in its default app (e.g. Word)
     */
    async openSermonDocument() {
        const sermonId = parseInt(document.getElementById('sermon-detail-overlay').dataset.sermonId);
        const result = await window.electronAPI.openDocument(sermonId);
        if (!result.success) {
            alert('Could not open document: ' + result.error);
        }
    }

    /**
     * Show the current sermon's document in Finder / Explorer
     */
    async revealSermonDocument() {
        const sermonId = parseInt(document.getElementById('sermon-detail-overlay').dataset.sermonId);
        const result = await window.electronAPI.revealDocument(sermonId);
        if (!result.success) {
            alert('Could not show document: ' + result.error);
        }
    }

    /**
     * Toggle archive status for current sermon
     */
    async toggleArchiveSermon() {
        try {
            const overlay = document.getElementById('sermon-detail-overlay');
            const sermonId = parseInt(overlay.dataset.sermonId);
            const currentArchived = parseInt(overlay.dataset.archived);
            
            const confirmMsg = currentArchived ? 
                'Unarchive this sermon? It will appear in regular browsing again.' :
                'Archive this sermon? It will be hidden from regular browsing.';
                
            if (!confirm(confirmMsg)) {
                return;
            }

            // Toggle archive in database via electronAPI
            const result = await window.electronAPI.database.toggleArchive(sermonId);
            if (!result.success) {
                throw new Error(result.error);
            }
            const newStatus = result.data;

            // Show success message and reload
            const actions = document.getElementById('sermon-detail-actions');
            const statusMsg = newStatus ? 'Sermon archived' : 'Sermon unarchived';
            actions.innerHTML = `
                <div style="flex: 1; color: #4caf50; font-weight: 600; display: flex; align-items: center;">
                    ✓ ${statusMsg}
                </div>
                <button class="sermon-detail-button secondary" onclick="window.sermonBrowser.closeSermonDetails()">
                    Close
                </button>
            `;

            // Reload using stored sermonId after a delay
            setTimeout(() => {
                const reloadSermonId = overlay.dataset.sermonId;
                if (reloadSermonId) {
                    this.openSermonDetails(parseInt(reloadSermonId));
                }
            }, 1500);

        } catch (error) {
            console.error('Error toggling archive:', error);
            alert('Failed to archive sermon: ' + error.message);
        }
    }

    updateConfig(newConfig) {
        this.config = { ...this.config, ...newConfig };
        if (newConfig.dbPath) {
            this.dbPath = newConfig.dbPath;
        }
        this.checkConnection();
    }

    destroy() {
        // Remove scroll listener if it exists
        const sermonsContainer = this.container?.querySelector('#sermonsContainer');
        if (sermonsContainer && this.handleSermonsScroll) {
            sermonsContainer.removeEventListener('scroll', this.handleSermonsScroll);
        }
        
        if (this.container && this.handleSearchLinkClick) {
            this.container.removeEventListener('click', this.handleSearchLinkClick);
        }

        // Clear all references
        this.container = null;
        this.loadedSeries.clear();
    }
}

// Edit form control for each editable field
SermonBrowser.EDIT_INPUTS = {
    summary: 'edit-summary',
    preached_date: 'edit-date',
    preached_location: 'edit-location'
};

// Display names for editable fields (the "Edited" tag's tooltip)
SermonBrowser.FIELD_LABELS = {
    title: 'title',
    summary: 'summary',
    preached_date: 'preached date',
    preached_location: 'preached location'
};

// Make available globally for onclick handlers
window.sermonBrowser = null;
