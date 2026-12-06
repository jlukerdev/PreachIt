"""
Version 1: the schema as the indexer created it before migrations existed.

Kept identical to that schema (including the original bible_books seed, with
both "Psalm" and "Psalms", no Song of Solomon, and New Testament sort_order
restarting at 1) so a
new database matches existing ones exactly. Later migrations change it.

Every statement is CREATE ... IF NOT EXISTS and the seed only fills an empty
table, so this is also safe to run against a partially built old database.
"""

import sqlite3

VERSION = 1

OLD_TESTAMENT_BOOKS = [
    'Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy', 'Joshua', 'Judges',
    'Ruth', '1 Samuel', '2 Samuel', '1 Kings', '2 Kings', '1 Chronicles', '2 Chronicles',
    'Ezra', 'Nehemiah', 'Esther', 'Job', 'Psalm', 'Psalms', 'Proverbs', 'Ecclesiastes',
    'Isaiah', 'Jeremiah', 'Lamentations', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos',
    'Obadiah', 'Jonah', 'Micah', 'Nahum', 'Habakkuk', 'Zephaniah', 'Haggai', 'Zechariah',
    'Malachi'
]

NEW_TESTAMENT_BOOKS = [
    'Matthew', 'Mark', 'Luke', 'John', 'Acts', 'Romans', '1 Corinthians', '2 Corinthians',
    'Galatians', 'Ephesians', 'Philippians', 'Colossians', '1 Thessalonians', '2 Thessalonians',
    '1 Timothy', '2 Timothy', 'Titus', 'Philemon', 'Hebrews', 'James', '1 Peter', '2 Peter',
    '1 John', '2 John', '3 John', 'Jude', 'Revelation'
]

_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS series (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        folder_path TEXT NOT NULL UNIQUE,
        description TEXT,
        created_at TIMESTAMP
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS sermons (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        filename TEXT NOT NULL,
        filepath TEXT NOT NULL,
        file_hash TEXT NOT NULL,
        last_modified TIMESTAMP,
        indexed_at TIMESTAMP,
        title TEXT,
        summary TEXT,
        series_id INTEGER,
        series_order INTEGER,
        preached_date DATE,
        preached_location TEXT,
        additional_metadata TEXT,
        archived INTEGER DEFAULT 0,
        UNIQUE(filepath),
        FOREIGN KEY (series_id) REFERENCES series(id) ON DELETE SET NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS themes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        theme_name TEXT NOT NULL UNIQUE COLLATE NOCASE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category_name TEXT NOT NULL UNIQUE COLLATE NOCASE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS scriptures (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reference TEXT NOT NULL UNIQUE,
        book TEXT,
        chapter INTEGER,
        verse_start INTEGER,
        verse_end INTEGER,
        testament TEXT
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS sermon_themes (
        sermon_id INTEGER,
        theme_id INTEGER,
        PRIMARY KEY (sermon_id, theme_id),
        FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
        FOREIGN KEY (theme_id) REFERENCES themes(id) ON DELETE CASCADE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS sermon_categories (
        sermon_id INTEGER,
        category_id INTEGER,
        PRIMARY KEY (sermon_id, category_id),
        FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
        FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS sermon_scriptures (
        sermon_id INTEGER,
        scripture_id INTEGER,
        context TEXT,
        primary_scripture BOOLEAN DEFAULT 0,
        PRIMARY KEY (sermon_id, scripture_id),
        FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
        FOREIGN KEY (scripture_id) REFERENCES scriptures(id) ON DELETE CASCADE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS index_metadata (
        key TEXT PRIMARY KEY,
        value TEXT
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS bible_books (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        book_name TEXT NOT NULL UNIQUE,
        testament TEXT NOT NULL,
        sort_order INTEGER NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_sermons_filename ON sermons(filename)",
    "CREATE INDEX IF NOT EXISTS idx_sermons_series ON sermons(series_id)",
    "CREATE INDEX IF NOT EXISTS idx_sermons_preached_date ON sermons(preached_date)",
    "CREATE INDEX IF NOT EXISTS idx_series_name ON series(name)",
    "CREATE INDEX IF NOT EXISTS idx_themes_name ON themes(theme_name)",
    "CREATE INDEX IF NOT EXISTS idx_scriptures_book ON scriptures(book)",
    "CREATE INDEX IF NOT EXISTS idx_scriptures_testament ON scriptures(testament)",
    "CREATE INDEX IF NOT EXISTS idx_categories_name ON categories(category_name)",
    "CREATE INDEX IF NOT EXISTS idx_bible_books_name ON bible_books(book_name)",
    "CREATE INDEX IF NOT EXISTS idx_bible_books_testament ON bible_books(testament)",
    """
    CREATE VIRTUAL TABLE IF NOT EXISTS sermons_fts USING fts5(
        filename, summary, content=sermons, content_rowid=id
    )
    """,
]


def _seed_bible_books(conn: sqlite3.Connection) -> None:
    """Fill bible_books when empty, exactly as the original indexer did."""
    if conn.execute("SELECT COUNT(*) FROM bible_books").fetchone()[0] > 0:
        return
    rows = [(book, 'OT', order) for order, book in enumerate(OLD_TESTAMENT_BOOKS, 1)]
    rows += [(book, 'NT', order) for order, book in enumerate(NEW_TESTAMENT_BOOKS, 1)]
    conn.executemany(
        "INSERT INTO bible_books (book_name, testament, sort_order) VALUES (?, ?, ?)",
        rows,
    )


def up(conn: sqlite3.Connection) -> None:
    for statement in _STATEMENTS:
        conn.execute(statement)
    _seed_bible_books(conn)
