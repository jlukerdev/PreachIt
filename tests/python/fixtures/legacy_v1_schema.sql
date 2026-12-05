-- Schema of a sermon index built by the indexer before migrations existed
-- (v1.0.5 and earlier), dumped from a real library database. Schema only.

CREATE TABLE series (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    folder_path TEXT NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMP
);

CREATE TABLE sermons (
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
);

CREATE TABLE themes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    theme_name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category_name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE scriptures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reference TEXT NOT NULL UNIQUE,
    book TEXT,
    chapter INTEGER,
    verse_start INTEGER,
    verse_end INTEGER,
    testament TEXT
);

CREATE TABLE sermon_themes (
    sermon_id INTEGER,
    theme_id INTEGER,
    PRIMARY KEY (sermon_id, theme_id),
    FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
    FOREIGN KEY (theme_id) REFERENCES themes(id) ON DELETE CASCADE
);

CREATE TABLE sermon_categories (
    sermon_id INTEGER,
    category_id INTEGER,
    PRIMARY KEY (sermon_id, category_id),
    FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
);

CREATE TABLE sermon_scriptures (
    sermon_id INTEGER,
    scripture_id INTEGER,
    context TEXT,
    primary_scripture BOOLEAN DEFAULT 0,
    PRIMARY KEY (sermon_id, scripture_id),
    FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
    FOREIGN KEY (scripture_id) REFERENCES scriptures(id) ON DELETE CASCADE
);

CREATE TABLE index_metadata (
    key TEXT PRIMARY KEY,
    value TEXT
);

CREATE TABLE bible_books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_name TEXT NOT NULL UNIQUE,
    testament TEXT NOT NULL,
    sort_order INTEGER NOT NULL
);

CREATE INDEX idx_sermons_filename ON sermons(filename);

CREATE INDEX idx_sermons_series ON sermons(series_id);

CREATE INDEX idx_sermons_preached_date ON sermons(preached_date);

CREATE INDEX idx_series_name ON series(name);

CREATE INDEX idx_themes_name ON themes(theme_name);

CREATE INDEX idx_scriptures_book ON scriptures(book);

CREATE INDEX idx_scriptures_testament ON scriptures(testament);

CREATE INDEX idx_categories_name ON categories(category_name);

CREATE INDEX idx_bible_books_name ON bible_books(book_name);

CREATE INDEX idx_bible_books_testament ON bible_books(testament);

CREATE VIRTUAL TABLE sermons_fts USING fts5(
    filename, summary, content=sermons, content_rowid=id
);
