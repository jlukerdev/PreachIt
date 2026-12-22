/**
 * Database Service
 * The main process's connection to the library database: a live
 * better-sqlite3 connection to the file (FTS5 available), the schema check,
 * and the sermon edits that keep the full-text index in step. The queries the
 * interface runs are in src/main/db/queries/, over this service. Writes are
 * row-level, in short transactions.
 *
 * Only the driver section below (open/close/isConnected/statement/queryAll/
 * queryOne/run/transaction) touches better-sqlite3; everything else goes
 * through it.
 */

const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const { createParser } = require('../main/db/scripture');
const fts = require('../main/db/fts');

// Schema version this app's queries are written for. Must equal the Python
// indexer's migrations.CURRENT_VERSION (tests/python/test_schema_version_sync.py
// checks this). The app never migrates: an older database is upgraded by
// running the indexer with migrateOnly.
const REQUIRED_SCHEMA_VERSION = 9;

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
     * Where a sermon's document is: the stored path (relative to the sermon
     * folder) and the absolute path it resolves to on this machine
     * @param {number} sermonId
     * @returns {{filepath: string, absolutePath: string|null}}
     */
    documentPath(sermonId) {
        const row = this.queryOne('SELECT filepath FROM sermons WHERE id = ?', [sermonId]);
        if (!row) {
            throw new Error('Sermon not found');
        }
        return { filepath: row.filepath, absolutePath: this.resolveDocumentPath(row.filepath) };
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

    // ===== Writes =====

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
}

function storedLayoutMode(db) {
    const row = db.prepare("SELECT value FROM index_metadata WHERE key = 'library_layout'").get();
    try {
        return JSON.parse(row.value).mode ?? null;
    } catch {
        return null;
    }
}

/**
 * Whether a file is a Preach It library database, opened read-only (nothing
 * is written, not even a journal mode): {valid, schemaVersion, sermons,
 * newerThanApp, needsUpgrade, layoutMode, error?}. A database from before
 * migrations (version 0) counts when it has a sermons table. layoutMode is the
 * stored layout's mode, null when there is none (or it can't be read).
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
            newerThanApp: version > REQUIRED_SCHEMA_VERSION,
            layoutMode: tables.has('index_metadata') ? storedLayoutMode(db) : null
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
