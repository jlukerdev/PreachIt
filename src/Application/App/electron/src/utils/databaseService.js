/**
 * Database Service
 * Provides direct SQLite database access for sermon data.
 * Runs in the main process over a live better-sqlite3 connection to the
 * database file (FTS5 available). Writes are row-level, in short transactions.
 *
 * Only the driver section below (open/close/isConnected/queryAll/queryOne/
 * run/transaction) touches better-sqlite3; every query method goes through it,
 * so another backend (e.g. sql.js with FTS4) can be swapped in behind the same
 * public interface.
 */

const Database = require('better-sqlite3');
const path = require('path');
const { normalizeAlias } = require('../main/db/scripture');

// Schema version this app's queries are written for. Must equal the Python
// indexer's migrations.CURRENT_VERSION (tests/python/test_schema_version_sync.py
// checks this). The app never migrates: an older database is upgraded by
// running the indexer with migrateOnly.
const REQUIRED_SCHEMA_VERSION = 3;

// Sermon fields a user can edit. Edits are stored in sermon_overrides (never
// written by the indexer) and read back through the v_sermons view.
const OVERRIDABLE_FIELDS = ['title', 'summary', 'preached_date', 'preached_location'];

// Same text, treating NULL and '' alike (an unanalysed sermon has '' fields)
function sameText(a, b) {
    return (a ?? '') === (b ?? '');
}

// sql.js bound these silently; better-sqlite3 throws on them
function toBindable(value) {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value;
}

class DatabaseService {
    constructor(dbPath = null, rootFolder = null) {
        this.dbPath = dbPath;
        this.db = null;
        // Prepared statements for the current connection, keyed by SQL
        this.statements = new Map();
        // Sermon folder that stored document paths are relative to
        this.rootFolder = rootFolder;
    }

    /**
     * Set the sermon folder used to resolve stored relative paths
     * @param {string} rootFolder - Absolute path to the configured sermon folder
     */
    setRootFolder(rootFolder) {
        this.rootFolder = rootFolder || null;
    }

    /**
     * Resolve a stored document path to an absolute path on this machine.
     * Paths are stored relative to the sermon folder with forward slashes.
     * Values that are still absolute (from a database indexed before the move
     * to relative paths) are returned unchanged.
     * @param {string} storedPath - Path as held in the database
     * @returns {string|null} Absolute path, or null when it cannot be resolved
     */
    resolveDocumentPath(storedPath) {
        if (!storedPath) {
            return null;
        }

        // POSIX absolute, Windows drive-absolute, or UNC
        if (/^\//.test(storedPath) || /^[A-Za-z]:[\\/]/.test(storedPath) || /^\\\\/.test(storedPath)) {
            return storedPath;
        }

        if (!this.rootFolder) {
            return null;
        }

        return path.join(this.rootFolder, ...storedPath.split('/'));
    }

    // ===== Driver (better-sqlite3) =====

    /**
     * Open the database file, replacing any connection already open.
     * The previous connection is kept if the new one can't be opened.
     */
    async open(dbPath = null) {
        const previousPath = this.dbPath;
        if (dbPath) {
            this.dbPath = dbPath;
        }

        if (!this.dbPath) {
            throw new Error('Database path not specified');
        }

        let db = null;
        try {
            console.log(`[db] Loading database: opening connection to ${this.dbPath}`);
            db = new Database(this.dbPath, { fileMustExist: true, timeout: 5000 });
            // Never WAL: the database lives in OneDrive, which syncs the
            // -wal/-shm sidecar files badly
            db.pragma('journal_mode = DELETE');
            db.pragma('busy_timeout = 5000');
            db.pragma('foreign_keys = ON');
        } catch (error) {
            if (db) {
                db.close();
            }
            // Still connected to the previous file: keep reporting that path
            if (this.isConnected()) {
                this.dbPath = previousPath;
            }
            throw new Error(`Failed to open database: ${error.message}`);
        }

        this.close();
        this.db = db;
        return true;
    }

    /**
     * Close database connection
     */
    close() {
        this.statements.clear();
        if (this.db) {
            this.db.close();
            this.db = null;
        }
    }

    /**
     * Check if database is connected
     */
    isConnected() {
        return this.db !== null && this.db.open;
    }

    /**
     * Prepare (or reuse) a statement on the current connection
     */
    statement(sql) {
        if (!this.isConnected()) {
            throw new Error('Database not connected');
        }

        let stmt = this.statements.get(sql);
        if (!stmt) {
            stmt = this.db.prepare(sql);
            this.statements.set(sql, stmt);
        }
        return stmt;
    }

    /**
     * Execute a query and return all rows as plain objects
     */
    queryAll(sql, params = []) {
        return this.statement(sql).all(params.map(toBindable));
    }

    /**
     * Execute a query and return the first row as a plain object, or null
     */
    queryOne(sql, params = []) {
        return this.statement(sql).get(params.map(toBindable)) ?? null;
    }

    /**
     * Execute a write statement
     * @returns {{changes: number, lastInsertRowid: number}}
     */
    run(sql, params = []) {
        return this.statement(sql).run(params.map(toBindable));
    }

    /**
     * Run fn in a short write transaction. BEGIN IMMEDIATE takes the write
     * lock up front (waiting up to busy_timeout) instead of failing midway.
     */
    transaction(fn) {
        if (!this.isConnected()) {
            throw new Error('Database not connected');
        }
        return this.db.transaction(fn).immediate();
    }

    // ===== Queries =====

    /**
     * Health check
     */
    healthCheck() {
        if (!this.isConnected()) {
            return { status: 'disconnected', database: this.dbPath };
        }
        // The schema check is informational: never fail the health check on it
        let schema = null;
        try {
            schema = this.getSchemaStatus();
        } catch (error) {
            console.error('Error reading schema version:', error);
        }
        return { status: 'ok', database: this.dbPath, schema };
    }

    /**
     * Schema version of the open database: MAX(version) in schema_version,
     * or 0 for a database built before migrations existed (no such table)
     */
    getSchemaVersion() {
        const table = this.queryOne(
            "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'"
        );
        if (!table) {
            return 0;
        }
        const row = this.queryOne('SELECT MAX(version) AS version FROM schema_version');
        return (row && row.version) || 0;
    }

    /**
     * Compare the open database's schema with the version this app requires
     * @returns {{version: number, required: number, needsUpgrade: boolean, newerThanApp: boolean}}
     */
    getSchemaStatus() {
        const version = this.getSchemaVersion();
        return {
            version,
            required: REQUIRED_SCHEMA_VERSION,
            needsUpgrade: version < REQUIRED_SCHEMA_VERSION,
            newerThanApp: version > REQUIRED_SCHEMA_VERSION
        };
    }

    /**
     * Get database statistics
     */
    getStatistics() {
        // Get counts (excluding archived sermons)
        const totalSermons = this.queryOne('SELECT COUNT(*) as count FROM v_sermons WHERE archived = 0').count;
        const totalSeries = this.queryOne('SELECT COUNT(DISTINCT s.id) as count FROM series s INNER JOIN v_sermons ser ON s.id = ser.series_id WHERE ser.archived = 0').count;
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
            FROM v_sermons s
            LEFT JOIN series ser ON s.series_id = ser.id
            JOIN sermon_categories sc ON s.id = sc.sermon_id
            WHERE sc.category_id = ?
              AND s.archived = 0
            ORDER BY date(s.preached_date) DESC, s.title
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
                id: sermon.id,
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
            FROM v_sermons s
            LEFT JOIN series ser ON s.series_id = ser.id
            JOIN sermon_themes st ON s.id = st.sermon_id
            JOIN themes t ON st.theme_id = t.id
            WHERE t.theme_name LIKE ?
              AND s.archived = 0
            ORDER BY date(s.preached_date) DESC, s.title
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
                id: sermon.id,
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
            FROM v_sermons s
            LEFT JOIN series ser ON s.series_id = ser.id
            JOIN sermon_scriptures ss ON s.id = ss.sermon_id
            JOIN scriptures sc ON ss.scripture_id = sc.id
            WHERE sc.reference LIKE ?
              AND s.archived = 0
            ORDER BY date(s.preached_date) DESC, s.title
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
                id: sermon.id,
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
     * Canonical book name for a book name or alias ("Ps", "1 Cor."), via
     * book_aliases; null when it isn't a known alias (or the database
     * predates book_aliases).
     * @param {string} input
     * @returns {string|null}
     */
    resolveBookName(input) {
        const key = normalizeAlias(input ?? '');
        if (!key) {
            return null;
        }
        try {
            const row = this.queryOne(`
                SELECT b.book_name
                FROM book_aliases a
                JOIN bible_books b ON b.id = a.book_id
                WHERE a.alias = ?
            `, [key]);
            return row ? row.book_name : null;
        } catch (error) {
            // Schema older than v3: no book_aliases yet
            if (/no such table/.test(error.message)) {
                return null;
            }
            throw error;
        }
    }

    /**
     * Search sermons by book of the Bible. A known book name or alias matches
     * that book exactly ("Jude" is not Judges); anything else falls back to a
     * prefix match on the stored book name.
     */
    searchByBook(book) {
        const canonical = this.resolveBookName(book);
        const bookCondition = canonical ? 'sc.book = ?' : 'sc.book LIKE ?';
        const bookParam = canonical ?? `${book}%`;

        const sermons = this.queryAll(`
            SELECT DISTINCT s.id, s.filename, s.title, s.summary
            FROM v_sermons s
            JOIN sermon_scriptures ss ON s.id = ss.sermon_id
            JOIN scriptures sc ON ss.scripture_id = sc.id
            WHERE ${bookCondition}
              AND s.archived = 0
            ORDER BY date(s.preached_date) DESC, s.title
        `, [bookParam]);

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
                WHERE ss.sermon_id = ? AND ${bookCondition}
            `, [sermon.id, bookParam]);

            results.push({
                id: sermon.id,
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
            FROM v_sermons s
            JOIN sermons_fts fts ON s.id = fts.rowid
            WHERE sermons_fts MATCH ?
              AND s.archived = 0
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
                id: sermon.id,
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
            INNER JOIN v_sermons ser ON s.id = ser.series_id
            WHERE ser.archived = 0
            GROUP BY s.id
            ORDER BY s.name
        `).map(series => ({
            ...series,
            absolute_path: this.resolveDocumentPath(series.folder_path)
        }));
    }

    /**
     * Get all sermons in a specific series
     */
    getSeriesSermons(seriesId) {
        return this.queryAll(`
            SELECT id, filename, title, summary, series_order, preached_date, preached_location
            FROM v_sermons
            WHERE series_id = ?
              AND archived = 0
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
            FROM v_sermons s
            LEFT JOIN series ser ON s.series_id = ser.id
            WHERE s.archived = 0
            ORDER BY date(s.preached_date) DESC, s.title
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
                id: sermon.id,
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
            INNER JOIN v_sermons ser ON s.id = ser.series_id
            WHERE ser.archived = 0
            GROUP BY s.id, s.name, s.description, s.folder_path
            ORDER BY s.name
        `).map(series => ({
            ...series,
            absolute_path: this.resolveDocumentPath(series.folder_path)
        }));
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
            FROM v_sermons s
            INNER JOIN series ser ON s.series_id = ser.id
            WHERE s.series_id = ?
              AND s.archived = 0
            ORDER BY 
                CASE WHEN s.series_order IS NOT NULL THEN 0 ELSE 1 END,
                s.series_order,
                date(s.preached_date)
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
                id: sermon.id,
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
     * Get comprehensive sermon details for the detail view
     * Includes all metadata, scriptures with context, series information, and indexed timestamp
     * @param {number} sermonId - The sermon ID
     * @returns {object} Comprehensive sermon details
     */
    getSermonDetails(sermonId) {
        // Get main sermon data
        const sermon = this.queryOne(`
            SELECT s.id, s.filename, s.filepath, s.title, s.summary, s.series_id, s.series_order,
                   s.preached_date, s.preached_location, s.indexed_at, s.last_modified, s.archived,
                   s.additional_metadata, s.edited_fields,
                   s.indexed_title, s.indexed_summary, s.indexed_preached_date, s.indexed_preached_location,
                   ser.name as series_name
            FROM v_sermons s
            LEFT JOIN series ser ON s.series_id = ser.id
            WHERE s.id = ?
        `, [sermonId]);

        if (!sermon) {
            throw new Error('Sermon not found');
        }

        // Get themes
        const themes = this.queryAll(`
            SELECT t.theme_name
            FROM themes t
            JOIN sermon_themes st ON t.id = st.theme_id
            WHERE st.sermon_id = ?
            ORDER BY t.theme_name
        `, [sermon.id]).map(r => r.theme_name);

        // Get categories
        const categories = this.queryAll(`
            SELECT c.category_name
            FROM categories c
            JOIN sermon_categories sc ON c.id = sc.category_id
            WHERE sc.sermon_id = ?
            ORDER BY c.category_name
        `, [sermon.id]).map(r => r.category_name);

        // Get scriptures with context and primary flag
        const scriptures = this.queryAll(`
            SELECT sc.id, sc.reference, sc.book, sc.chapter, sc.verse_start, sc.verse_end,
                   ss.context, ss.primary_scripture
            FROM scriptures sc
            JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
            WHERE ss.sermon_id = ?
            ORDER BY ss.primary_scripture DESC, sc.reference
        `, [sermon.id]);

        // Get other sermons in the same series (if sermon is part of a series)
        let seriesSermons = [];
        if (sermon.series_id) {
            seriesSermons = this.queryAll(`
                SELECT s.id, s.filename, s.title, s.series_order, s.preached_date
                FROM v_sermons s
                WHERE s.series_id = ? AND s.id != ?
                  AND s.archived = 0
                ORDER BY 
                    CASE WHEN s.series_order IS NOT NULL THEN 0 ELSE 1 END,
                    s.series_order,
                    date(s.preached_date),
                    s.filename
            `, [sermon.series_id, sermon.id]);
        }

        return {
            id: sermon.id,
            filename: sermon.filename,
            filepath: sermon.filepath,
            absolute_path: this.resolveDocumentPath(sermon.filepath),
            title: sermon.title,
            summary: sermon.summary,
            series: sermon.series_name,
            series_id: sermon.series_id,
            series_order: sermon.series_order,
            preached_date: sermon.preached_date,
            preached_location: sermon.preached_location,
            indexed_at: sermon.indexed_at,
            last_modified: sermon.last_modified,
            archived: sermon.archived || 0,
            additional_metadata: sermon.additional_metadata,
            // Fields the user has edited, and what the indexer found for them
            edited_fields: sermon.edited_fields ? sermon.edited_fields.split(',') : [],
            indexed: {
                title: sermon.indexed_title,
                summary: sermon.indexed_summary,
                preached_date: sermon.indexed_preached_date,
                preached_location: sermon.indexed_preached_location
            },
            themes: themes,
            categories: categories,
            scriptures: scriptures,
            series_sermons: seriesSermons
        };
    }

    /**
     * Save a user's edits to a sermon.
     *
     * title, summary, preached_date and preached_location are stored as
     * overrides (sermon_overrides), so re-indexing never overwrites them:
     * - an empty string clears the field (stored as a NULL override);
     * - a value equal to what the indexer found (NULL and '' alike) removes
     *   the override instead, so the field follows the document again.
     * archived is written to sermons directly. Other keys are ignored.
     * @param {number} sermonId - The sermon ID
     * @param {object} updates - Field values to save
     */
    updateSermon(sermonId, updates) {
        if (!this.isConnected()) {
            throw new Error('Database not connected');
        }

        const overrides = OVERRIDABLE_FIELDS
            .filter(field => updates[field] !== undefined)
            .map(field => {
                const raw = updates[field];
                if (raw !== null && typeof raw !== 'string') {
                    throw new Error(`Invalid value for ${field}`);
                }
                const value = raw === '' ? null : raw;
                if (field === 'preached_date' && value !== null && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
                    throw new Error('Preached date must be YYYY-MM-DD');
                }
                return { field, value };
            });
        const archived = updates.archived !== undefined ? (updates.archived ? 1 : 0) : undefined;

        if (overrides.length === 0 && archived === undefined) {
            return;
        }

        this.transaction(() => {
            const indexed = this.queryOne(
                'SELECT title, summary, preached_date, preached_location FROM sermons WHERE id = ?',
                [sermonId]
            );
            if (!indexed) {
                throw new Error('Sermon not found');
            }

            const now = new Date().toISOString();
            for (const { field, value } of overrides) {
                if (sameText(value, indexed[field])) {
                    this.run('DELETE FROM sermon_overrides WHERE sermon_id = ? AND field = ?', [sermonId, field]);
                } else {
                    this.run(`
                        INSERT INTO sermon_overrides (sermon_id, field, value, updated_at)
                        VALUES (?, ?, ?, ?)
                        ON CONFLICT(sermon_id, field) DO UPDATE SET
                            value = excluded.value,
                            updated_at = excluded.updated_at
                    `, [sermonId, field, value, now]);
                }
            }

            if (archived !== undefined) {
                this.run('UPDATE sermons SET archived = ? WHERE id = ?', [archived, sermonId]);
            }
        });
    }

    /**
     * Drop a user's edit of one field, so it shows the indexed value again
     * @param {number} sermonId - The sermon ID
     * @param {string} field - title, summary, preached_date or preached_location
     * @returns {boolean} Whether there was an edit to drop
     */
    revertSermonField(sermonId, field) {
        if (!this.isConnected()) {
            throw new Error('Database not connected');
        }
        if (!OVERRIDABLE_FIELDS.includes(field)) {
            throw new Error(`Not an editable field: ${field}`);
        }
        return this.transaction(() => {
            return this.run(
                'DELETE FROM sermon_overrides WHERE sermon_id = ? AND field = ?',
                [sermonId, field]
            ).changes > 0;
        });
    }

    /**
     * Toggle archive status for a sermon
     * @param {number} sermonId - The sermon ID
     * @returns {boolean} New archived status
     */
    toggleArchive(sermonId) {
        if (!this.isConnected()) {
            throw new Error('Database not connected');
        }

        // Read and flip in one transaction so a concurrent write can't interleave
        return this.transaction(() => {
            const sermon = this.queryOne('SELECT archived FROM sermons WHERE id = ?', [sermonId]);
            if (!sermon) {
                throw new Error('Sermon not found');
            }

            const newStatus = sermon.archived ? 0 : 1;
            this.run('UPDATE sermons SET archived = ? WHERE id = ?', [newStatus, sermonId]);

            return newStatus === 1;
        });
    }
}

module.exports = DatabaseService;
module.exports.REQUIRED_SCHEMA_VERSION = REQUIRED_SCHEMA_VERSION;
module.exports.OVERRIDABLE_FIELDS = OVERRIDABLE_FIELDS;
