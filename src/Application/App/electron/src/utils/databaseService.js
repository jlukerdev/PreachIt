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
const fs = require('fs');
const path = require('path');
const { createParser, normalizeAlias } = require('../main/db/scripture');
const fts = require('../main/db/fts');
const passageQueries = require('../main/db/queries/passage');

// Schema version this app's queries are written for. Must equal the Python
// indexer's migrations.CURRENT_VERSION (tests/python/test_schema_version_sync.py
// checks this). The app never migrates: an older database is upgraded by
// running the indexer with migrateOnly.
const REQUIRED_SCHEMA_VERSION = 7;

// Sermon fields a user can edit. Edits are stored in sermon_overrides (never
// written by the indexer) and read back through the v_sermons view.
const OVERRIDABLE_FIELDS = ['title', 'summary', 'preached_date', 'preached_location'];

// scripture_refs roles, strongest first, and their ranking weights
const ROLE_WEIGHT = { main: 3, reading: 2, supporting: 1, mention: 0 };
const ROLE_NAMES = ['mention', 'supporting', 'reading', 'main'];
const roleWeightSql = (t) =>
    `CASE ${t}.role WHEN 'main' THEN 3 WHEN 'reading' THEN 2 WHEN 'supporting' THEN 1 ELSE 0 END`;
const roleOrderSql = (t) =>
    `CASE ${t}.role WHEN 'main' THEN 0 WHEN 'reading' THEN 1 WHEN 'supporting' THEN 2 ELSE 3 END`;

// Matches within a sermon: best role, most relevant, narrowest, then citation order
function sortMatches(matches) {
    return matches.sort((a, b) =>
        ROLE_WEIGHT[b.role] - ROLE_WEIGHT[a.role]
        || (b.relevance ?? 0) - (a.relevance ?? 0)
        || (a.width ?? Infinity) - (b.width ?? Infinity)
        || a.ordinal - b.ordinal);
}

// A LIKE pattern matching `text` anywhere, its wildcards taken literally
// (use with ESCAPE '\\')
const likeContains = (text) => `%${String(text).replace(/[\\%_]/g, c => `\\${c}`)}%`;

// SQLite's LIKE folds ASCII case only
const asciiLower = (text) => String(text).replace(/[A-Z]/g, c => c.toLowerCase());
const TESTAMENT_NAMES = { OT: 'Old Testament', NT: 'New Testament' };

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

/**
 * Which file a path names right now (device and inode), or null if it is
 * missing. A sync client (OneDrive) can replace the database file with a new
 * one: a connection still on the old file reads stale data and every write
 * fails with SQLITE_READONLY_DBMOVED ("attempt to write a readonly database").
 */
function fileIdentity(file) {
    try {
        const stat = fs.statSync(file);
        return `${stat.dev}:${stat.ino}`;
    } catch {
        return null;
    }
}

/** A read-write connection with the app's settings */
function connect(dbPath) {
    const db = new Database(dbPath, { fileMustExist: true, timeout: 5000 });
    try {
        // Never WAL: the database lives in OneDrive, which syncs the
        // -wal/-shm sidecar files badly
        db.pragma('journal_mode = DELETE');
        db.pragma('busy_timeout = 5000');
        db.pragma('foreign_keys = ON');
    } catch (error) {
        db.close();
        throw error;
    }
    return db;
}

const MOVED_MESSAGE = 'The library database file was replaced while it was open (a sync client such as OneDrive may still be updating it). Try again in a moment.';

class DatabaseService {
    constructor(dbPath = null, rootFolder = null) {
        this.dbPath = dbPath;
        this.db = null;
        // Prepared statements for the current connection, keyed by SQL
        this.statements = new Map();
        // Scripture parser for the open database (undefined = not built yet)
        this.scriptureParser = undefined;
        this.aliasesByLength = null;
        // Unparsed refs with their book (unparsedRefBooks), per connection
        this.unparsedBooks = null;
        // Whether the open database has the v5 search index (undefined = not checked yet)
        this.searchIndexPresent = undefined;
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
        let identity = null;
        try {
            console.log(`[db] Loading database: opening connection to ${this.dbPath}`);
            identity = fileIdentity(this.dbPath);
            db = connect(this.dbPath);
        } catch (error) {
            // Still connected to the previous file: keep reporting that path
            if (this.isConnected()) {
                this.dbPath = previousPath;
            }
            throw new Error(`Failed to open database: ${error.message}`);
        }

        this.close();
        this.db = db;
        this.fileIdentity = identity;
        return true;
    }

    /**
     * Reconnect when the file at the database path is no longer the one this
     * connection opened (a sync client replaced it), so reads see the current
     * file and writes don't fail. Never inside a transaction. Main calls it at
     * the start of each IPC call; writes also retry through it. True when it
     * reconnected.
     */
    refreshIfReplaced() {
        if (!this.isConnected() || !this.dbPath || this.db.inTransaction) return false;
        const identity = fileIdentity(this.dbPath);
        // Missing for a moment while it is being swapped: keep the connection
        if (!identity || identity === this.fileIdentity) return false;
        let db;
        try {
            db = connect(this.dbPath);
        } catch (error) {
            console.error(`[db] The database file was replaced but couldn't be reopened yet: ${error.message}`);
            return false;
        }
        console.log('[db] The database file was replaced (a sync client may have swapped it): reconnected');
        this.close();
        this.db = db;
        this.fileIdentity = identity;
        return true;
    }

    /** Run a write; if the file was replaced under the connection, reconnect and run it once more (it was rolled back) */
    _retryIfMoved(write) {
        try {
            return write();
        } catch (error) {
            if (error.code !== 'SQLITE_READONLY_DBMOVED') throw error;
            if (this.refreshIfReplaced()) return write();
            throw new Error(MOVED_MESSAGE);
        }
    }

    /**
     * Close database connection
     */
    close() {
        this.statements.clear();
        this.scriptureParser = undefined;
        this.aliasesByLength = null;
        this.unparsedBooks = null;
        this.searchIndexPresent = undefined;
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
        const bound = params.map(toBindable);
        if (this.isConnected() && this.db.inTransaction) return this.statement(sql).run(bound);
        return this._retryIfMoved(() => this.statement(sql).run(bound));
    }

    /**
     * Run fn in a short write transaction. BEGIN IMMEDIATE takes the write
     * lock up front (waiting up to busy_timeout) instead of failing midway.
     */
    transaction(fn) {
        if (!this.isConnected()) {
            throw new Error('Database not connected');
        }
        // Nested: part of the outer transaction (which handles a moved file)
        if (this.db.inTransaction) return this.db.transaction(fn).immediate();
        this.refreshIfReplaced();
        return this._retryIfMoved(() => this.db.transaction(fn).immediate());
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
        // Distinct references (one per verse range, or per raw text when
        // unparsed) cited by non-archived sermons
        const totalScriptures = this.queryOne(`
            SELECT COUNT(DISTINCT COALESCE(r.start_idx || '-' || r.end_idx, 'raw:' || r.raw)) AS count
            FROM scripture_refs r
            JOIN v_sermons s ON s.id = r.sermon_id AND s.archived = 0
        `).count;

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

        // Most cited references: non-archived sermons citing exactly that range
        const mostCitedScriptures = this.queryAll(`
            SELECT COALESCE(MIN(r.display), MIN(r.raw)) AS scripture,
                   COUNT(DISTINCT r.sermon_id) AS count
            FROM scripture_refs r
            JOIN v_sermons s ON s.id = r.sermon_id AND s.archived = 0
            GROUP BY COALESCE(r.start_idx || '-' || r.end_idx, 'raw:' || r.raw)
            ORDER BY count DESC, MIN(r.start_idx) IS NULL, MIN(r.start_idx), scripture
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
            const scriptures = this.sermonCitations(sermon.id);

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
            const scriptures = this.sermonCitations(sermon.id);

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

    // ===== Scripture (source of truth: scripture_refs) =====

    /**
     * Scripture parser built from this database's bible_books + book_aliases,
     * once per open connection. null when the database predates them.
     * @returns {import('../main/db/scripture').ScriptureParser|null}
     */
    getScriptureParser() {
        if (this.scriptureParser === undefined) {
            try {
                this.scriptureParser = createParser({
                    books: this.queryAll('SELECT * FROM bible_books ORDER BY id'),
                    aliases: this.queryAll('SELECT alias, book_id FROM book_aliases'),
                });
            } catch (error) {
                console.warn(`[db] Scripture parser unavailable: ${error.message}`);
                this.scriptureParser = null;
            }
        }
        return this.scriptureParser;
    }

    /**
     * The book a raw (unparsed) reference starts with: the longest alias that
     * prefixes its normalised text at a word boundary ("1 Cor 13:4x" -> 1
     * Corinthians; "Judges 99" is not Jude). null when none does.
     * @param {string} raw
     * @returns {number|null} book id
     */
    bookOfRawReference(raw) {
        if (!this.aliasesByLength) {
            this.aliasesByLength = this.queryAll('SELECT alias, book_id FROM book_aliases')
                .sort((a, b) => b.alias.length - a.alias.length);
        }
        const text = normalizeAlias(raw ?? '');
        const hit = this.aliasesByLength.find(({ alias }) =>
            text.startsWith(alias) && !/[a-z]/.test(text.charAt(alias.length)));
        return hit ? hit.book_id : null;
    }

    /**
     * Every unparsed scripture_refs row with the book its text starts with
     * (bookOfRawReference), once per connection: scripture_refs only changes
     * when the indexer runs, after which the database is reopened.
     * @returns {{id: number, raw: string, book_id: number|null}[]}
     */
    unparsedRefBooks() {
        if (!this.unparsedBooks) {
            this.unparsedBooks = this.queryAll('SELECT id, raw FROM scripture_refs WHERE start_idx IS NULL')
                .map(r => ({ ...r, book_id: this.bookOfRawReference(r.raw) }));
        }
        return this.unparsedBooks;
    }

    /** Theme names of a sermon */
    sermonThemes(sermonId) {
        return this.queryAll(`
            SELECT t.theme_name
            FROM themes t
            JOIN sermon_themes st ON t.id = st.theme_id
            WHERE st.sermon_id = ?
        `, [sermonId]).map(r => r.theme_name);
    }

    /** Category names of a sermon */
    sermonCategories(sermonId) {
        return this.queryAll(`
            SELECT c.category_name
            FROM categories c
            JOIN sermon_categories sc ON c.id = sc.category_id
            WHERE sc.sermon_id = ?
        `, [sermonId]).map(r => r.category_name);
    }

    /**
     * A sermon's scripture citations, one entry per citation (a list such as
     * "Psalm 51:2,7" is one citation of several refs), main texts first.
     * Legacy shape ({reference, primary_scripture, context, book, chapter,
     * verse_start, verse_end}, taken from the citation's first ref) plus role.
     * @param {number} sermonId
     * @param {{bookIds?: number[], refIds?: number[]}} [only] - Only citations
     *   with a ref in these books, or containing these (unparsed) refs
     */
    sermonCitations(sermonId, only = null) {
        let filter = '';
        const params = [sermonId];
        if (only) {
            const bookIds = only.bookIds || [];
            const refIds = only.refIds || [];
            filter = `AND r.ordinal IN (
                SELECT ordinal FROM scripture_refs
                WHERE sermon_id = r.sermon_id
                  AND (book_id IN (${bookIds.map(() => '?').join(', ')})
                       OR id IN (${refIds.map(() => '?').join(', ')})))`;
            params.push(...bookIds, ...refIds);
        }
        return this.queryAll(`
            SELECT f.id, g.reference, f.raw, f.role, f.context, f.ordinal,
                   CASE WHEN f.role = 'main' THEN 1 ELSE 0 END AS primary_scripture,
                   b.book_name AS book, f.chapter_start AS chapter, f.verse_start,
                   f.chapter_end, f.verse_end
            FROM (
                SELECT r.ordinal, MIN(r.id) AS first_id,
                       group_concat(COALESCE(r.display, r.raw), '; ' ORDER BY r.id) AS reference
                FROM scripture_refs r
                WHERE r.sermon_id = ? ${filter}
                GROUP BY r.ordinal
            ) g
            JOIN scripture_refs f ON f.id = g.first_id
            LEFT JOIN bible_books b ON b.id = f.book_id
            ORDER BY ${roleOrderSql('f')}, f.ordinal
        `, params);
    }

    /**
     * Sermons citing any verse in the given ranges (the overlap query), one
     * row per non-archived sermon. Each sermon is ranked by its best match:
     * role, then relevance (overlap / union of the two ranges, in verses: a
     * close fit beats a reference that merely contains the passage, so
     * "Romans 1-11" doesn't lead a "Romans 8" search), then width (fewer
     * verses first), then date (newest first). `coverage` (overlap / searched
     * verses) is returned too.
     * @param {{start_idx: number, end_idx: number, start_ord: number|null, end_ord: number|null}[]} ranges
     */
    scripturePassage(ranges) {
        // The overlap query and its ranking live in the query layer
        const ranked = passageQueries.overlapMatches(this, ranges);
        if (ranked.length === 0) {
            return [];
        }
        const cards = new Map(this.queryAll(`
            SELECT s.id, s.filename, s.title, s.summary, s.series_id, s.series_order,
                   s.preached_date, s.preached_location, ser.name AS series_name
            FROM v_sermons s
            LEFT JOIN series ser ON ser.id = s.series_id
            WHERE s.id IN (SELECT value FROM json_each(?))
        `, [JSON.stringify(ranked.map(r => r.id))]).map(row => [row.id, row]));

        return ranked.map(r => ({
            ...cards.get(r.id),
            role: r.role,
            coverage: r.coverage,
            relevance: r.relevance,
            width: r.width,
            matches: r.matches
        }));
    }

    /**
     * Sermons with a stored reference whose text contains `text` (LIKE),
     * one row per non-archived sermon, best role then newest first.
     * @param {string} text
     * @param {boolean} unparsedOnly - Only references the parser couldn't read
     */
    scriptureTextMatches(text, unparsedOnly) {
        const like = likeContains(text);
        const where = unparsedOnly
            ? "r.start_idx IS NULL AND r.raw LIKE ? ESCAPE '\\'"
            : "(COALESCE(r.display, '') LIKE ? ESCAPE '\\' OR r.raw LIKE ? ESCAPE '\\')";
        const rows = this.queryAll(`
            SELECT s.id, s.filename, s.title, s.summary, s.series_id, s.series_order,
                   s.preached_date, s.preached_location, ser.name AS series_name,
                   MAX(${roleWeightSql('r')}) AS role_w,
                   json_group_array(json_object(
                       'ref', COALESCE(r.display, r.raw), 'role', r.role, 'context', r.context,
                       'ordinal', r.ordinal)) AS matches
            FROM scripture_refs r
            JOIN v_sermons s ON s.id = r.sermon_id AND s.archived = 0
            LEFT JOIN series ser ON ser.id = s.series_id
            WHERE ${where}
            GROUP BY s.id
            ORDER BY role_w DESC, date(s.preached_date) DESC, s.title
        `, unparsedOnly ? [like] : [like, like]);
        return rows.map(row => ({
            ...row,
            role: ROLE_NAMES[row.role_w],
            coverage: null,
            relevance: null,
            width: null,
            matches: sortMatches(JSON.parse(row.matches))
        }));
    }

    /**
     * Ranked sermons for a scripture search (what searchByScripture returns,
     * without the per-sermon tags). Parseable input: the overlap query, then
     * sermons with an unparsed reference whose text contains the input.
     * Otherwise a text match on all stored references.
     * @param {string} reference
     */
    findScriptureSermons(reference) {
        const text = String(reference ?? '').trim();
        const parser = this.getScriptureParser();
        const parsed = parser && text ? parser.parse(text) : null;
        if (!parsed || parsed.error) {
            return text ? this.scriptureTextMatches(text, false) : [];
        }

        const sermons = this.scripturePassage(parsed.refs);
        const byId = new Map(sermons.map(s => [s.id, s]));
        let merged = false;
        for (const extra of this.scriptureTextMatches(text, true)) {
            merged = true;
            const found = byId.get(extra.id);
            if (found) {
                // Best match first again; the sermon's role (and the context
                // shown) come from it
                found.matches = sortMatches(found.matches.concat(extra.matches));
                found.role = found.matches[0].role;
            } else {
                sermons.push(extra);
            }
        }
        if (merged) {
            // Stable: within a role the passage ranking (then text matches) stays
            sermons.sort((a, b) => ROLE_WEIGHT[b.role] - ROLE_WEIGHT[a.role]);
        }
        return sermons;
    }

    /**
     * Search sermons by scripture reference. Input the parser understands
     * ("Rom 8:30", "Jn 3:16-18; 4") finds every sermon citing an overlapping
     * passage; anything else falls back to a text match on the stored
     * references.
     */
    searchByScripture(reference) {
        return this.findScriptureSermons(reference).map(sermon => ({
            id: sermon.id,
            filename: sermon.filename,
            title: sermon.title,
            summary: sermon.summary,
            series: sermon.series_name,
            series_order: sermon.series_order,
            preached_date: sermon.preached_date,
            preached_location: sermon.preached_location,
            matched_scripture: [...new Set(sermon.matches.map(m => m.ref))].join('; '),
            context: sermon.matches[0] ? sermon.matches[0].context : null,
            role: sermon.role,
            coverage: sermon.coverage,
            relevance: sermon.relevance,
            matches: sermon.matches,
            themes: this.sermonThemes(sermon.id),
            categories: this.sermonCategories(sermon.id),
            scriptures: this.sermonCitations(sermon.id)
        }));
    }

    /**
     * Book ids for a book search: the book a name or alias ("Ps", "1 Cor.")
     * names, else every book whose name starts with the input ("Ju").
     * @param {string} input
     * @returns {number[]}
     */
    resolveBookIds(input) {
        const text = String(input ?? '').trim();
        const key = normalizeAlias(text);
        if (!key) {
            return [];
        }
        const row = this.queryOne('SELECT book_id FROM book_aliases WHERE alias = ?', [key]);
        if (row) {
            return [row.book_id];
        }
        // Plain prefix comparison: no LIKE, so "%" and "_" are literal
        return this.queryAll(
            'SELECT id FROM bible_books WHERE lower(substr(book_name, 1, ?)) = lower(?) ORDER BY id',
            [text.length, text]
        ).map(r => r.id);
    }

    /**
     * Search sermons by book of the Bible: sermons citing the book, those
     * preaching from it (a main text) first, then newest first. Unparsed
     * references that start with the book's name or an alias count too,
     * after the parsed ones. A known name or alias matches that book only
     * ("Jude" is not Judges).
     */
    searchByBook(book) {
        const bookIds = this.resolveBookIds(book);
        if (bookIds.length === 0) {
            return [];
        }
        const wanted = new Set(bookIds);
        const unparsedIds = this.unparsedRefBooks()
            .filter(r => wanted.has(r.book_id))
            .map(r => r.id);

        const sermons = this.queryAll(`
            SELECT s.id, s.filename, s.title, s.summary,
                   MAX(r.book_id IS NOT NULL) AS has_parsed,
                   MAX(CASE WHEN r.role = 'main' THEN 1 ELSE 0 END) AS has_main
            FROM scripture_refs r
            JOIN v_sermons s ON s.id = r.sermon_id AND s.archived = 0
            WHERE r.book_id IN (${bookIds.map(() => '?').join(', ')})
               OR r.id IN (${unparsedIds.map(() => '?').join(', ')})
            GROUP BY s.id
            ORDER BY has_parsed DESC, has_main DESC, date(s.preached_date) DESC, s.title
        `, [...bookIds, ...unparsedIds]);

        return sermons.map(sermon => ({
            id: sermon.id,
            filename: sermon.filename,
            title: sermon.title,
            summary: sermon.summary,
            all_themes: this.sermonThemes(sermon.id),
            // Citations from this book, with their primary flag
            scriptures: this.sermonCitations(sermon.id, { bookIds, refIds: unparsedIds })
        }));
    }

    // ===== Full-text search (sermons_fts over v_search_docs, schema v5) =====

    /**
     * Whether the open database has the full-text index over v_search_docs
     * (schema v5+). Older databases still open; they just can't be searched.
     */
    hasSearchIndex() {
        if (this.searchIndexPresent === undefined) {
            this.searchIndexPresent = !!this.queryOne(
                "SELECT 1 AS present FROM sqlite_master WHERE type = 'view' AND name = 'v_search_docs'"
            );
        }
        return this.searchIndexPresent;
    }

    /**
     * Remove a sermon's index entry using its current v_search_docs values.
     * sermons_fts is external content: call this before changing anything the
     * view reads (an override, ...) and searchIndexAdd after, in the same
     * transaction.
     */
    searchIndexRemove(sermonId) {
        if (!this.hasSearchIndex()) return;
        const cols = fts.FTS_COLUMNS.join(', ');
        this.run(`
            INSERT INTO sermons_fts (sermons_fts, rowid, ${cols})
            SELECT 'delete', id, ${cols} FROM v_search_docs WHERE id = ?
        `, [sermonId]);
    }

    /** Index a sermon's current v_search_docs values (see searchIndexRemove). */
    searchIndexAdd(sermonId) {
        if (!this.hasSearchIndex()) return;
        const cols = fts.FTS_COLUMNS.join(', ');
        this.run(`
            INSERT INTO sermons_fts (rowid, ${cols})
            SELECT id, ${cols} FROM v_search_docs WHERE id = ?
        `, [sermonId]);
    }

    /**
     * Full-text search. The input is sanitised (src/main/db/fts.js): words
     * ANDed, the last one as a prefix, "phrases", -exclusions and OR; when
     * that finds nothing, every word is ORed instead (mode 'any').
     * Ranked by bm25 with per-column weights (fts.BM25_WEIGHTS).
     *
     * Each hit has the sermon's legacy card fields plus:
     * - snippet: HTML (all text escaped; <mark>…</mark> are the only tags),
     *   from the body when it matched, else from the best-matching column;
     * - matched_in: the index columns the query's terms were found in;
     * - score: bm25 (lower is better).
     * @param {string} query - What the user typed
     * @param {{limit?: number, offset?: number, includeArchived?: boolean}} [options]
     * @returns {{hits: object[], total: number, mode: 'all'|'any'|null}}
     */
    searchText(query, { limit = 50, offset = 0, includeArchived = false } = {}) {
        const { all, any } = fts.buildMatchQueries(query);
        // A database older than v5 has no usable index (the app offers the upgrade)
        if (!all || !this.hasSearchIndex()) {
            return { hits: [], total: 0, mode: null };
        }

        const archived = includeArchived ? '' : 'AND s.archived = 0';
        const count = (match) => this.queryOne(`
            SELECT COUNT(*) AS n
            FROM sermons_fts JOIN sermons s ON s.id = sermons_fts.rowid
            WHERE sermons_fts MATCH ? ${archived}
        `, [match]).n;

        let mode = 'all';
        let match = all;
        let total = count(all);
        if (total === 0 && any) {
            mode = 'any';
            match = any;
            total = count(any);
        }
        if (total === 0) {
            return { hits: [], total: 0, mode };
        }

        // Rank first (index only), then build snippets for this page only
        const ranked = this.queryAll(`
            SELECT sermons_fts.rowid AS id, ${fts.BM25_SQL} AS score
            FROM sermons_fts JOIN sermons s ON s.id = sermons_fts.rowid
            WHERE sermons_fts MATCH ? ${archived}
            ORDER BY score, s.id
            LIMIT ? OFFSET ?
        `, [match, limit, offset]);
        if (ranked.length === 0) {
            return { hits: [], total, mode };
        }

        const ids = ranked.map(r => r.id);
        const marks = `'${fts.MARK_OPEN}', '${fts.MARK_CLOSE}'`;
        const highlights = fts.FTS_COLUMNS
            .map((column, i) => column === 'body' ? null
                : `highlight(sermons_fts, ${i}, ${marks}) AS h_${column}`)
            .filter(Boolean);
        const bodyIndex = fts.FTS_COLUMNS.indexOf('body');
        const marked = new Map(this.queryAll(`
            SELECT rowid AS id, ${highlights.join(', ')},
                   snippet(sermons_fts, ${bodyIndex}, ${marks}, '…', 24) AS s_body,
                   snippet(sermons_fts, -1, ${marks}, '…', 24) AS s_best
            FROM sermons_fts
            WHERE sermons_fts MATCH ? AND rowid IN (${ids.map(() => '?').join(', ')})
        `, [match, ...ids]).map(r => [r.id, r]));

        const sermons = new Map(this.queryAll(`
            SELECT s.id, s.filename, s.title, s.summary, s.series_order, s.preached_date,
                   s.preached_location, s.archived, s.edited_fields, ser.name AS series_name
            FROM v_sermons s
            LEFT JOIN series ser ON ser.id = s.series_id
            WHERE s.id IN (${ids.map(() => '?').join(', ')})
        `, ids).map(r => [r.id, r]));

        const hits = ranked.map(({ id, score }) => {
            const sermon = sermons.get(id);
            const m = marked.get(id) || {};
            const matchedIn = fts.FTS_COLUMNS.filter(column =>
                fts.hasMark(column === 'body' ? m.s_body : m[`h_${column}`]));
            const themes = this.sermonThemes(id);
            return {
                id,
                filename: sermon.filename,
                title: sermon.title,
                summary: sermon.summary,
                series: sermon.series_name,
                series_order: sermon.series_order,
                preached_date: sermon.preached_date,
                preached_location: sermon.preached_location,
                archived: sermon.archived || 0,
                themes,
                all_themes: themes,
                categories: this.sermonCategories(id),
                scriptures: this.sermonCitations(id),
                snippet: fts.markedToHtml(fts.hasMark(m.s_body) ? m.s_body : m.s_best),
                matched_in: matchedIn,
                score
            };
        });
        return { hits, total, mode };
    }

    /**
     * Full-text search across sermon content (legacy IPC shape: an array of
     * hits; see searchText)
     */
    fulltextSearch(query) {
        return this.searchText(query).hits;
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
     * How many sermons clicking each reference returns (the number of
     * findScriptureSermons(reference) results), for many references in one
     * grouped query: a reference the parser reads matches overlapping refs
     * plus unparsed refs whose text contains it; any other matches refs
     * whose display or raw text contains it. Non-archived sermons only.
     * @param {string[]} references
     * @returns {Map<string, number>}
     */
    clickCounts(references) {
        const counts = new Map();
        const parser = this.getScriptureParser();
        const needles = [...new Set(references.map(r => String(r ?? '').trim()).filter(Boolean))]
            .map(text => {
                const parsed = parser ? parser.parse(text) : null;
                const ranges = parsed && !parsed.error ? parsed.refs.map(r => [r.start_idx, r.end_idx]) : null;
                return { text, like: likeContains(text), ranges: ranges || [], all: ranges ? 0 : 1 };
            });
        if (needles.length === 0) {
            return counts;
        }
        const rows = this.queryAll(`
            WITH live AS (SELECT id FROM v_sermons WHERE archived = 0),
            needles AS (SELECT value AS v FROM json_each(?))
            SELECT n.v ->> '$.text' AS text, COUNT(DISTINCT o.sermon_id) AS count
            FROM needles n
            JOIN scripture_refs o ON o.sermon_id IN live
            WHERE EXISTS (
                      SELECT 1 FROM json_each(n.v, '$.ranges') g
                      WHERE o.start_idx <= g.value ->> 1 AND o.end_idx >= g.value ->> 0)
               OR (o.start_idx IS NULL AND o.raw LIKE n.v ->> '$.like' ESCAPE '\\')
               OR (n.v ->> '$.all' = 1
                   AND (COALESCE(o.display, '') LIKE n.v ->> '$.like' ESCAPE '\\'
                        OR o.raw LIKE n.v ->> '$.like' ESCAPE '\\'))
            GROUP BY n.v ->> '$.text'
        `, [JSON.stringify(needles)]);
        for (const row of rows) {
            counts.set(row.text, row.count);
        }
        return counts;
    }

    /**
     * Every cited reference, grouped by testament ("Old Testament" first) and
     * book in canonical order, then by range. Each count is the number of
     * sermons that clicking the reference (searchByScripture on it) returns:
     * non-archived sermons citing an overlapping passage, plus any whose
     * unparsed reference text contains it. References that couldn't be parsed
     * are listed last, under "Unknown Testament" / "Unknown Book".
     */
    getAllScriptures() {
        const parsed = this.queryAll(`
            WITH live AS (SELECT id FROM v_sermons WHERE archived = 0),
            g AS (
                SELECT r.start_idx, r.end_idx, MIN(r.id) AS ref_id
                FROM scripture_refs r
                WHERE r.start_idx IS NOT NULL AND r.sermon_id IN live
                GROUP BY r.start_idx, r.end_idx
            )
            SELECT b.id AS book_id, b.book_name AS book, b.testament, b.sort_order,
                   f.display AS reference, f.chapter_start, f.verse_start, f.chapter_end, f.verse_end,
                   g.start_idx, g.end_idx,
                   (SELECT COUNT(DISTINCT o.sermon_id)
                    FROM scripture_refs o
                    WHERE o.start_idx <= g.end_idx AND o.end_idx >= g.start_idx
                      AND o.sermon_id IN live) AS count
            FROM g
            JOIN scripture_refs f ON f.id = g.ref_id
            JOIN bible_books b ON b.id = f.book_id
            ORDER BY b.sort_order, g.start_idx, g.end_idx
        `);
        const unparsed = this.queryAll(`
            SELECT DISTINCT r.raw AS reference
            FROM scripture_refs r
            JOIN v_sermons s ON s.id = r.sermon_id AND s.archived = 0
            WHERE r.start_idx IS NULL
            ORDER BY r.raw
        `).map(r => r.reference);

        const organized = {};
        const add = (testament, book, entry) => {
            organized[testament] = organized[testament] || {};
            organized[testament][book] = organized[testament][book] || [];
            organized[testament][book].push(entry);
        };

        // A click also returns sermons whose unparsed text contains the
        // reference (LIKE: ASCII case-insensitive). Those few references, and
        // every unparsed one, are counted together in one grouped query.
        const unparsedLower = unparsed.map(asciiLower);
        const recount = parsed.filter(row =>
            unparsedLower.some(raw => raw.includes(asciiLower(row.reference))));
        const counts = this.clickCounts([
            ...recount.map(row => row.reference),
            ...unparsed
        ]);
        parsed.forEach(row => {
            const count = counts.has(row.reference) ? counts.get(row.reference) : row.count;
            add(TESTAMENT_NAMES[row.testament] || row.testament, row.book, {
                reference: row.reference,
                count,
                sort_order: row.sort_order,
                book_id: row.book_id,
                chapter: row.chapter_start,
                verse_start: row.verse_start,
                chapter_end: row.chapter_end,
                verse_end: row.verse_end,
                start_idx: row.start_idx,
                end_idx: row.end_idx
            });
        });
        unparsed.forEach(reference => {
            add('Unknown Testament', 'Unknown Book', {
                reference,
                count: counts.get(reference) || 0,
                sort_order: null,
                chapter: null,
                verse_start: null,
                verse_end: null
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

            const scriptures = this.sermonCitations(sermon.id);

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

            const scriptures = this.sermonCitations(sermon.id);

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

        // Scripture citations with role and context, main texts first
        const scriptures = this.sermonCitations(sermon.id);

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

            // Title and summary are indexed for search (v_search_docs): take
            // the old entry out before the edit, put the new one in after
            if (overrides.length > 0) {
                this.searchIndexRemove(sermonId);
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

            if (overrides.length > 0) {
                this.searchIndexAdd(sermonId);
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
            this.searchIndexRemove(sermonId);
            const reverted = this.run(
                'DELETE FROM sermon_overrides WHERE sermon_id = ? AND field = ?',
                [sermonId, field]
            ).changes > 0;
            this.searchIndexAdd(sermonId);
            return reverted;
        });
    }

    /**
     * Delete a sermon from the library: its row and everything hanging off
     * it (analysis, scripture references, topics, body text, the user's
     * edits; all ON DELETE CASCADE) and its full-text entry. The document on
     * disk is left alone, so if it still exists the next indexing run adds
     * it back as a new sermon.
     * @param {number} sermonId - The sermon ID
     */
    deleteSermon(sermonId) {
        if (!this.isConnected()) {
            throw new Error('Database not connected');
        }
        this.transaction(() => {
            if (!this.queryOne('SELECT 1 AS present FROM sermons WHERE id = ?', [sermonId])) {
                throw new Error('Sermon not found');
            }
            this.searchIndexRemove(sermonId);
            this.run('DELETE FROM sermons WHERE id = ?', [sermonId]);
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

/**
 * Whether a file is a Preach It library database, opened read-only (nothing
 * is written, not even a journal mode): {valid, schemaVersion, sermons,
 * newerThanApp, needsUpgrade, error?}. A database from before migrations
 * (version 0) counts when it has a sermons table.
 */
DatabaseService.inspect = function inspect(file) {
    let db = null;
    try {
        db = new Database(file, { readonly: true, fileMustExist: true, timeout: 5000 });
        const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
        if (!tables.has('sermons')) {
            return { valid: false, error: 'This file isn’t a Preach It library database' };
        }
        const version = tables.has('schema_version')
            ? (db.prepare('SELECT MAX(version) AS v FROM schema_version').get().v || 0)
            : 0;
        const sermons = db.prepare('SELECT COUNT(*) AS n FROM sermons').get().n;
        return {
            valid: true,
            schemaVersion: version,
            sermons,
            needsUpgrade: version < REQUIRED_SCHEMA_VERSION,
            newerThanApp: version > REQUIRED_SCHEMA_VERSION
        };
    } catch (error) {
        return { valid: false, error: /not a database|file is not a database/i.test(error.message)
            ? 'This file isn’t a database' : error.message };
    } finally {
        if (db) db.close();
    }
};

module.exports = DatabaseService;
module.exports.REQUIRED_SCHEMA_VERSION = REQUIRED_SCHEMA_VERSION;
module.exports.OVERRIDABLE_FIELDS = OVERRIDABLE_FIELDS;
