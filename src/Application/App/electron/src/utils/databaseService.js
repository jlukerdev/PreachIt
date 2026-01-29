/**
 * Database Service
 * Provides direct SQLite database access for sermon data
 * Mirrors the Python API functionality but runs directly in Node.js
 * Uses sql.js for cross-platform compatibility
 */

const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

class DatabaseService {
    constructor(dbPath = null) {
        this.dbPath = dbPath;
        this.db = null;
        this.SQL = null;
    }

    /**
     * Initialize sql.js
     */
    async initSQL() {
        if (!this.SQL) {
            this.SQL = await initSqlJs();
        }
    }

    /**
     * Open database connection
     */
    async open(dbPath = null) {
        if (dbPath) {
            this.dbPath = dbPath;
        }
        
        if (!this.dbPath) {
            throw new Error('Database path not specified');
        }

        try {
            await this.initSQL();
            
            // Read database file
            const buffer = fs.readFileSync(this.dbPath);
            this.db = new this.SQL.Database(buffer);
            return true;
        } catch (error) {
            throw new Error(`Failed to open database: ${error.message}`);
        }
    }

    /**
     * Close database connection
     */
    close() {
        if (this.db) {
            this.db.close();
            this.db = null;
        }
    }

    /**
     * Check if database is connected
     */
    isConnected() {
        return this.db !== null;
    }

    /**
     * Execute a query and return all rows as objects
     */
    queryAll(sql, params = []) {
        if (!this.isConnected()) {
            throw new Error('Database not connected');
        }

        const stmt = this.db.prepare(sql);
        stmt.bind(params);
        
        const results = [];
        while (stmt.step()) {
            const row = stmt.getAsObject();
            results.push(row);
        }
        stmt.free();
        
        return results;
    }

    /**
     * Execute a query and return first row as object
     */
    queryOne(sql, params = []) {
        if (!this.isConnected()) {
            throw new Error('Database not connected');
        }

        const stmt = this.db.prepare(sql);
        stmt.bind(params);
        
        let result = null;
        if (stmt.step()) {
            result = stmt.getAsObject();
        }
        stmt.free();
        
        return result;
    }

    /**
     * Health check
     */
    healthCheck() {
        if (!this.isConnected()) {
            return { status: 'disconnected', database: this.dbPath };
        }
        return { status: 'ok', database: this.dbPath };
    }

    /**
     * Get database statistics
     */
    getStatistics() {
        // Get counts
        const totalSermons = this.queryOne('SELECT COUNT(*) as count FROM sermons').count;
        const totalSeries = this.queryOne('SELECT COUNT(DISTINCT s.id) as count FROM series s INNER JOIN sermons ser ON s.id = ser.series_id').count;
        const totalThemes = this.queryOne('SELECT COUNT(*) as count FROM themes').count;
        const totalCategories = this.queryOne('SELECT COUNT(*) as count FROM categories').count;
        const totalScriptures = this.queryOne('SELECT COUNT(*) as count FROM scriptures').count;

        // Get last updated
        const lastUpdatedRow = this.queryOne("SELECT value FROM index_metadata WHERE key = 'last_updated'");
        const lastUpdated = lastUpdatedRow ? lastUpdatedRow.value : null;

        // Get top themes
        const topThemes = this.queryAll(`
            SELECT t.theme_name as theme, COUNT(*) as count
            FROM themes t
            JOIN sermon_themes st ON t.id = st.theme_id
            GROUP BY t.theme_name
            ORDER BY count DESC, t.theme_name
            LIMIT 5
        `);

        // Get top categories
        const topCategories = this.queryAll(`
            SELECT c.category_name as category, COUNT(*) as count
            FROM categories c
            JOIN sermon_categories sc ON c.id = sc.category_id
            GROUP BY c.category_name
            ORDER BY count DESC, c.category_name
            LIMIT 5
        `);

        // Get most cited scriptures
        const mostCitedScriptures = this.queryAll(`
            SELECT sc.reference as scripture, COUNT(*) as count
            FROM scriptures sc
            JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
            GROUP BY sc.reference
            ORDER BY count DESC, sc.reference
            LIMIT 5
        `);

        return {
            total_documents: totalSermons,
            total_series: totalSeries,
            total_themes: totalThemes,
            total_categories: totalCategories,
            total_scriptures: totalScriptures,
            last_updated: lastUpdated,
            top_themes: topThemes,
            top_categories: topCategories,
            most_cited_scriptures: mostCitedScriptures
        };
    }

    /**
     * Get last indexed timestamp
     */
    getLastIndexed() {
        try {
            const row = this.queryOne("SELECT value FROM index_metadata WHERE key = 'last_updated'");
            return row ? row.value : null;
        } catch (error) {
            return null;
        }
    }

    /**
     * Get sermons for a specific category
     */
    searchByCategory(category) {
        const catRow = this.queryOne('SELECT id FROM categories WHERE category_name = ? COLLATE NOCASE', [category]);
        
        if (!catRow) {
            throw new Error('Category not found');
        }

        const categoryId = catRow.id;

        const sermons = this.queryAll(`
            SELECT s.id, s.filename, s.title, s.summary, s.series_id, s.series_order,
                   s.preached_date, s.preached_location, ser.name as series_name
            FROM sermons s
            LEFT JOIN series ser ON s.series_id = ser.id
            JOIN sermon_categories sc ON s.id = sc.sermon_id
            WHERE sc.category_id = ?
            ORDER BY s.filename
        `, [categoryId]);

        const results = sermons.map(sermon => {
            // Get all themes for this sermon
            const themes = this.queryAll(`
                SELECT t.theme_name
                FROM themes t
                JOIN sermon_themes st ON t.id = st.theme_id
                WHERE st.sermon_id = ?
            `, [sermon.id]).map(r => r.theme_name);

            // Get all categories for this sermon
            const categories = this.queryAll(`
                SELECT c.category_name
                FROM categories c
                JOIN sermon_categories sc ON c.id = sc.category_id
                WHERE sc.sermon_id = ?
            `, [sermon.id]).map(r => r.category_name);

            // Get scriptures with primary flag
            const scriptures = this.queryAll(`
                SELECT sc.reference, ss.primary_scripture
                FROM scriptures sc
                JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
                WHERE ss.sermon_id = ?
            `, [sermon.id]);

            return {
                filename: sermon.filename,
                title: sermon.title,
                summary: sermon.summary,
                series: sermon.series_name,
                series_order: sermon.series_order,
                preached_date: sermon.preached_date,
                preached_location: sermon.preached_location,
                matched_category: category,
                themes: themes,
                categories: categories,
                scriptures: scriptures
            };
        });

        return results;
    }

    /**
     * Search sermons by theme
     */
    searchByTheme(theme) {
        const sermons = this.queryAll(`
            SELECT DISTINCT s.id, s.filename, s.title, s.summary, s.series_id, s.series_order,
                   s.preached_date, s.preached_location, ser.name as series_name
            FROM sermons s
            LEFT JOIN series ser ON s.series_id = ser.id
            JOIN sermon_themes st ON s.id = st.sermon_id
            JOIN themes t ON st.theme_id = t.id
            WHERE t.theme_name LIKE ?
        `, [`%${theme}%`]);

        const results = sermons.map(sermon => {
            // Get all themes for this sermon
            const themes = this.queryAll(`
                SELECT t.theme_name
                FROM themes t
                JOIN sermon_themes st ON t.id = st.theme_id
                WHERE st.sermon_id = ?
            `, [sermon.id]).map(r => r.theme_name);

            // Get all categories for this sermon
            const categories = this.queryAll(`
                SELECT c.category_name
                FROM categories c
                JOIN sermon_categories sc ON c.id = sc.category_id
                WHERE sc.sermon_id = ?
            `, [sermon.id]).map(r => r.category_name);

            // Get scriptures with primary flag
            const scriptures = this.queryAll(`
                SELECT sc.reference, ss.primary_scripture
                FROM scriptures sc
                JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
                WHERE ss.sermon_id = ?
            `, [sermon.id]);

            return {
                filename: sermon.filename,
                title: sermon.title,
                summary: sermon.summary,
                series: sermon.series_name,
                series_order: sermon.series_order,
                preached_date: sermon.preached_date,
                preached_location: sermon.preached_location,
                matched_theme: theme,
                themes: themes,
                categories: categories,
                scriptures: scriptures
            };
        });

        return results;
    }

    /**
     * Search sermons by scripture reference
     */
    searchByScripture(reference) {
        const sermons = this.queryAll(`
            SELECT DISTINCT s.id, s.filename, s.title, s.summary, s.series_id, s.series_order,
                   s.preached_date, s.preached_location, ser.name as series_name,
                   ss.context, sc.reference
            FROM sermons s
            LEFT JOIN series ser ON s.series_id = ser.id
            JOIN sermon_scriptures ss ON s.id = ss.sermon_id
            JOIN scriptures sc ON ss.scripture_id = sc.id
            WHERE sc.reference LIKE ?
        `, [`%${reference}%`]);

        const results = sermons.map(sermon => {
            // Get all themes for this sermon
            const themes = this.queryAll(`
                SELECT t.theme_name
                FROM themes t
                JOIN sermon_themes st ON t.id = st.theme_id
                WHERE st.sermon_id = ?
            `, [sermon.id]).map(r => r.theme_name);

            // Get all categories for this sermon
            const categories = this.queryAll(`
                SELECT c.category_name
                FROM categories c
                JOIN sermon_categories sc ON c.id = sc.category_id
                WHERE sc.sermon_id = ?
            `, [sermon.id]).map(r => r.category_name);

            // Get all scriptures for this sermon with primary flag
            const scriptures = this.queryAll(`
                SELECT sc.reference, ss.primary_scripture
                FROM scriptures sc
                JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
                WHERE ss.sermon_id = ?
            `, [sermon.id]);

            return {
                filename: sermon.filename,
                title: sermon.title,
                summary: sermon.summary,
                series: sermon.series_name,
                series_order: sermon.series_order,
                preached_date: sermon.preached_date,
                preached_location: sermon.preached_location,
                matched_scripture: sermon.reference,
                context: sermon.context,
                themes: themes,
                categories: categories,
                scriptures: scriptures
            };
        });

        return results;
    }

    /**
     * Search sermons by book of the Bible
     */
    searchByBook(book) {
        const sermons = this.queryAll(`
            SELECT DISTINCT s.id, s.filename, s.title, s.summary
            FROM sermons s
            JOIN sermon_scriptures ss ON s.id = ss.sermon_id
            JOIN scriptures sc ON ss.scripture_id = sc.id
            WHERE sc.book LIKE ?
        `, [`${book}%`]);

        const seen = new Set();
        const results = [];

        sermons.forEach(sermon => {
            if (seen.has(sermon.id)) {
                return;
            }
            seen.add(sermon.id);

            // Get themes
            const themes = this.queryAll(`
                SELECT t.theme_name
                FROM themes t
                JOIN sermon_themes st ON t.id = st.theme_id
                WHERE st.sermon_id = ?
            `, [sermon.id]).map(r => r.theme_name);

            // Get scriptures from this book with primary flag
            const scriptures = this.queryAll(`
                SELECT sc.reference, ss.primary_scripture
                FROM scriptures sc
                JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
                WHERE ss.sermon_id = ? AND sc.book LIKE ?
            `, [sermon.id, `${book}%`]);

            results.push({
                filename: sermon.filename,
                title: sermon.title,
                summary: sermon.summary,
                all_themes: themes,
                scriptures: scriptures
            });
        });

        return results;
    }

    /**
     * Full-text search across sermon content
     */
    fulltextSearch(query) {
        const sermons = this.queryAll(`
            SELECT s.id, s.filename, s.title, s.summary
            FROM sermons s
            JOIN sermons_fts fts ON s.id = fts.rowid
            WHERE sermons_fts MATCH ?
            ORDER BY rank
            LIMIT 50
        `, [query]);

        const results = sermons.map(sermon => {
            // Get themes
            const themes = this.queryAll(`
                SELECT t.theme_name
                FROM themes t
                JOIN sermon_themes st ON t.id = st.theme_id
                WHERE st.sermon_id = ?
            `, [sermon.id]).map(r => r.theme_name);

            // Get scriptures with primary flag
            const scriptures = this.queryAll(`
                SELECT sc.reference, ss.primary_scripture
                FROM scriptures sc
                JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
                WHERE ss.sermon_id = ?
            `, [sermon.id]);

            return {
                filename: sermon.filename,
                title: sermon.title,
                summary: sermon.summary,
                all_themes: themes,
                scriptures: scriptures
            };
        });

        return results;
    }

    /**
     * Get all themes with counts
     */
    getAllThemes() {
        return this.queryAll(`
            SELECT t.theme_name as theme, COUNT(*) as count
            FROM themes t
            JOIN sermon_themes st ON t.id = st.theme_id
            GROUP BY t.theme_name
            ORDER BY count DESC, t.theme_name
        `);
    }

    /**
     * Get all categories with counts
     */
    getAllCategories() {
        return this.queryAll(`
            SELECT c.category_name as category, COUNT(*) as count
            FROM categories c
            JOIN sermon_categories sc ON c.id = sc.category_id
            GROUP BY c.category_name
            ORDER BY count DESC, c.category_name
        `);
    }

    /**
     * Get all scripture references organized by testament and book
     */
    getAllScriptures() {
        const scriptures = this.queryAll(`
            SELECT sc.reference, sc.book, sc.testament, sc.chapter, sc.verse_start, sc.verse_end, bb.sort_order, COUNT(*) as count
            FROM scriptures sc
            JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
            LEFT JOIN bible_books bb ON LOWER(sc.book) = LOWER(bb.book_name)
            GROUP BY sc.reference, sc.book, sc.testament, sc.chapter, sc.verse_start, sc.verse_end, bb.sort_order
            ORDER BY 
                sc.testament,
                COALESCE(bb.sort_order, 9999),
                sc.reference
        `);

        const organized = {};
        
        scriptures.forEach(row => {
            const testament = row.testament || 'Unknown Testament';
            const book = row.book || 'Unknown Book';

            if (!organized[testament]) {
                organized[testament] = {};
            }
            if (!organized[testament][book]) {
                organized[testament][book] = [];
            }

            organized[testament][book].push({
                reference: row.reference,
                count: row.count,
                sort_order: row.sort_order,
                chapter: row.chapter,
                verse_start: row.verse_start,
                verse_end: row.verse_end
            });
        });

        return organized;
    }

    /**
     * Get all sermon series with sermon counts
     */
    getAllSeries() {
        return this.queryAll(`
            SELECT s.id, s.name, s.folder_path, s.description, s.created_at,
                   COUNT(ser.id) as sermon_count
            FROM series s
            INNER JOIN sermons ser ON s.id = ser.series_id
            GROUP BY s.id
            ORDER BY s.name
        `);
    }

    /**
     * Get all sermons in a specific series
     */
    getSeriesSermons(seriesId) {
        return this.queryAll(`
            SELECT id, filename, title, summary, series_order, preached_date, preached_location
            FROM sermons
            WHERE series_id = ?
            ORDER BY series_order, filename
        `, [seriesId]);
    }

    /**
     * Get paginated sermons (for 'all' mode with infinite scroll)
     * @param {number} limit - Number of sermons to fetch
     * @param {number} offset - Starting position
     */
    getSermonsPage(limit = 25, offset = 0) {
        const sermons = this.queryAll(`
            SELECT s.id, s.filename, s.title, s.summary, s.series_id, s.series_order,
                   s.preached_date, s.preached_location,
                   ser.name as series_name
            FROM sermons s
            LEFT JOIN series ser ON s.series_id = ser.id
            ORDER BY s.preached_date DESC, s.title
            LIMIT ? OFFSET ?
        `, [limit, offset]);

        // Enrich with themes, categories, and scriptures
        return sermons.map(sermon => {
            const themes = this.queryAll(`
                SELECT t.theme_name
                FROM themes t
                JOIN sermon_themes st ON t.id = st.theme_id
                WHERE st.sermon_id = ?
            `, [sermon.id]).map(r => r.theme_name);

            const categories = this.queryAll(`
                SELECT c.category_name
                FROM categories c
                JOIN sermon_categories sc ON c.id = sc.category_id
                WHERE sc.sermon_id = ?
            `, [sermon.id]).map(r => r.category_name);

            const scriptures = this.queryAll(`
                SELECT sc.reference, ss.primary_scripture
                FROM scriptures sc
                JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
                WHERE ss.sermon_id = ?
            `, [sermon.id]);

            return {
                filename: sermon.filename,
                title: sermon.title,
                summary: sermon.summary,
                series: sermon.series_name,
                series_order: sermon.series_order,
                preached_date: sermon.preached_date,
                preached_location: sermon.preached_location,
                themes: themes,
                categories: categories,
                scriptures: scriptures
            };
        });
    }

    /**
     * Get all series metadata (without loading all sermons)
     */
    getSeriesMetadata() {
        return this.queryAll(`
            SELECT s.id, s.name, s.description, s.folder_path,
                   COUNT(ser.id) as sermon_count
            FROM series s
            INNER JOIN sermons ser ON s.id = ser.series_id
            GROUP BY s.id, s.name, s.description, s.folder_path
            ORDER BY s.name
        `);
    }

    /**
     * Get sermons for a specific series with full metadata
     * @param {number} seriesId - The series ID to load sermons for
     */
    getSermonsBySeries(seriesId) {
        const sermons = this.queryAll(`
            SELECT s.id, s.filename, s.title, s.summary, s.series_id, s.series_order,
                   s.preached_date, s.preached_location,
                   ser.name as series_name
            FROM sermons s
            INNER JOIN series ser ON s.series_id = ser.id
            WHERE s.series_id = ?
            ORDER BY 
                CASE WHEN s.series_order IS NOT NULL THEN 0 ELSE 1 END,
                s.series_order,
                s.preached_date
        `, [seriesId]);

        // Enrich with themes, categories, and scriptures
        return sermons.map(sermon => {
            const themes = this.queryAll(`
                SELECT t.theme_name
                FROM themes t
                JOIN sermon_themes st ON t.id = st.theme_id
                WHERE st.sermon_id = ?
            `, [sermon.id]).map(r => r.theme_name);

            const categories = this.queryAll(`
                SELECT c.category_name
                FROM categories c
                JOIN sermon_categories sc ON c.id = sc.category_id
                WHERE sc.sermon_id = ?
            `, [sermon.id]).map(r => r.category_name);

            const scriptures = this.queryAll(`
                SELECT sc.reference, ss.primary_scripture
                FROM scriptures sc
                JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
                WHERE ss.sermon_id = ?
            `, [sermon.id]);

            return {
                filename: sermon.filename,
                title: sermon.title,
                summary: sermon.summary,
                series: sermon.series_name,
                series_order: sermon.series_order,
                preached_date: sermon.preached_date,
                preached_location: sermon.preached_location,
                themes: themes,
                categories: categories,
                scriptures: scriptures
            };
        });
    }

    /**
     * Get all sermons grouped by series
     * Returns object with series array and standalone sermons array
     * @param {string} mode - 'all' to include all sermons, 'series' to only include sermons in a series
     */
    getAllSermonsGrouped(mode = 'all') {
        // Get all sermons with series info (if any)
        const query = mode === 'series' 
            ? 
            `SELECT s.id, s.filename, s.title, s.summary, s.series_id, s.series_order,
                   s.preached_date, s.preached_location,
                   ser.id as series_db_id, ser.name as series_name, 
                   ser.description as series_description
            FROM sermons s
            INNER JOIN series ser ON s.series_id = ser.id
            ORDER BY 
                ser.name,
                CASE WHEN s.series_order IS NOT NULL THEN 0 ELSE 1 END,
                s.series_order,
                s.preached_date`
            : 
            `SELECT s.id, s.filename, s.title, s.summary, s.series_id, s.series_order,
                   s.preached_date, s.preached_location,
                   ser.id as series_db_id, ser.name as series_name, 
                   ser.description as series_description
            FROM sermons s
            LEFT JOIN series ser ON s.series_id = ser.id
            ORDER BY 
                s.preached_date,
                s.filename`;

        const allSermons = this.queryAll(query);

        // Enrich all sermons with themes, categories, and scriptures
        const enrichedSermons = allSermons.map(sermon => {
            const themes = this.queryAll(`
                SELECT t.theme_name
                FROM themes t
                JOIN sermon_themes st ON t.id = st.theme_id
                WHERE st.sermon_id = ?
            `, [sermon.id]).map(r => r.theme_name);

            const categories = this.queryAll(`
                SELECT c.category_name
                FROM categories c
                JOIN sermon_categories sc ON c.id = sc.category_id
                WHERE sc.sermon_id = ?
            `, [sermon.id]).map(r => r.category_name);

            const scriptures = this.queryAll(`
                SELECT sc.reference, ss.primary_scripture
                FROM scriptures sc
                JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
                WHERE ss.sermon_id = ?
            `, [sermon.id]);

            return {
                filename: sermon.filename,
                title: sermon.title,
                summary: sermon.summary,
                series: sermon.series_name,
                series_id: sermon.series_db_id,
                series_order: sermon.series_order,
                series_description: sermon.series_description,
                preached_date: sermon.preached_date,
                preached_location: sermon.preached_location,
                themes: themes,
                categories: categories,
                scriptures: scriptures
            };
        });

        // Group by series
        const seriesMap = new Map();
        const standalone = [];

        if (mode === 'series') {
            // Group sermons by series
            enrichedSermons.forEach(sermon => {
                if (sermon.series_id) {
                    // Sermon is part of a series
                    if (!seriesMap.has(sermon.series_id)) {
                        seriesMap.set(sermon.series_id, {
                            id: sermon.series_id,
                            name: sermon.series,
                            description: sermon.series_description,
                            sermons: []
                        });
                    }
                    seriesMap.get(sermon.series_id).sermons.push(sermon);
                }
            });

            return {
                series: Array.from(seriesMap.values()),
                standalone: []
            };
        } else {
            // Return all sermons ungrouped
            return {
                series: [],
                standalone: enrichedSermons
            };
        }
    }
}

module.exports = DatabaseService;
