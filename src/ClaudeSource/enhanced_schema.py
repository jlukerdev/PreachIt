"""
Enhanced Database Schema for Sermon Index System

Adds support for:
- Sermon series (folders with .scan files)
- Preached metadata (date and location from document footers)
- Nested directory structure
"""

SCHEMA_SQL = """
-- Sermon series table
CREATE TABLE IF NOT EXISTS series (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    folder_path TEXT NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMP,
    UNIQUE(folder_path)
);

-- Enhanced sermons table with series and preached info
CREATE TABLE IF NOT EXISTS sermons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL,
    filepath TEXT NOT NULL,
    file_hash TEXT NOT NULL,
    last_modified TIMESTAMP,
    indexed_at TIMESTAMP,
    summary TEXT,
    series_id INTEGER,
    series_order INTEGER,  -- Order within the series (e.g., Part 1, 2, 3)
    preached_date DATE,
    preached_location TEXT,
    UNIQUE(filepath),
    FOREIGN KEY (series_id) REFERENCES series(id) ON DELETE SET NULL
);

-- Themes catalog (unchanged)
CREATE TABLE IF NOT EXISTS themes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    theme_name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

-- Scripture references catalog (unchanged)
CREATE TABLE IF NOT EXISTS scriptures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reference TEXT NOT NULL UNIQUE,
    book TEXT,
    chapter INTEGER,
    verse_start INTEGER,
    verse_end INTEGER
);

-- Many-to-many: sermons <-> themes
CREATE TABLE IF NOT EXISTS sermon_themes (
    sermon_id INTEGER,
    theme_id INTEGER,
    PRIMARY KEY (sermon_id, theme_id),
    FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
    FOREIGN KEY (theme_id) REFERENCES themes(id) ON DELETE CASCADE
);

-- Many-to-many: sermons <-> scriptures with context
CREATE TABLE IF NOT EXISTS sermon_scriptures (
    sermon_id INTEGER,
    scripture_id INTEGER,
    context TEXT,
    PRIMARY KEY (sermon_id, scripture_id),
    FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
    FOREIGN KEY (scripture_id) REFERENCES scriptures(id) ON DELETE CASCADE
);

-- Metadata table
CREATE TABLE IF NOT EXISTS index_metadata (
    key TEXT PRIMARY KEY,
    value TEXT
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_sermons_filename ON sermons(filename);
CREATE INDEX IF NOT EXISTS idx_sermons_series ON sermons(series_id);
CREATE INDEX IF NOT EXISTS idx_sermons_preached_date ON sermons(preached_date);
CREATE INDEX IF NOT EXISTS idx_series_name ON series(name);
CREATE INDEX IF NOT EXISTS idx_themes_name ON themes(theme_name);
CREATE INDEX IF NOT EXISTS idx_scriptures_reference ON scriptures(reference);
CREATE INDEX IF NOT EXISTS idx_scriptures_book ON scriptures(book);
CREATE INDEX IF NOT EXISTS idx_sermon_themes_sermon ON sermon_themes(sermon_id);
CREATE INDEX IF NOT EXISTS idx_sermon_themes_theme ON sermon_themes(theme_id);
CREATE INDEX IF NOT EXISTS idx_sermon_scriptures_sermon ON sermon_scriptures(sermon_id);
CREATE INDEX IF NOT EXISTS idx_sermon_scriptures_scripture ON sermon_scriptures(scripture_id);

-- Full-text search virtual table
CREATE VIRTUAL TABLE IF NOT EXISTS sermons_fts USING fts5(
    filename,
    summary,
    content=sermons,
    content_rowid=id
);

-- Triggers to keep FTS table in sync
CREATE TRIGGER IF NOT EXISTS sermons_ai AFTER INSERT ON sermons BEGIN
    INSERT INTO sermons_fts(rowid, filename, summary)
    VALUES (new.id, new.filename, new.summary);
END;

CREATE TRIGGER IF NOT EXISTS sermons_ad AFTER DELETE ON sermons BEGIN
    DELETE FROM sermons_fts WHERE rowid = old.id;
END;

CREATE TRIGGER IF NOT EXISTS sermons_au AFTER UPDATE ON sermons BEGIN
    UPDATE sermons_fts SET filename = new.filename, summary = new.summary
    WHERE rowid = new.id;
END;
"""

# Example queries for series functionality
EXAMPLE_QUERIES = """
-- Get all series with sermon counts
SELECT s.name, s.description, COUNT(ser.id) as sermon_count
FROM series s
LEFT JOIN sermons ser ON s.id = ser.series_id
GROUP BY s.id
ORDER BY s.name;

-- Get all sermons in a series, ordered
SELECT ser.filename, ser.series_order, ser.preached_date, ser.summary
FROM sermons ser
JOIN series s ON ser.series_id = s.id
WHERE s.name = 'Romans: The Gospel'
ORDER BY ser.series_order;

-- Find sermons preached at a specific location
SELECT filename, preached_date, summary
FROM sermons
WHERE preached_location LIKE '%First Baptist%'
ORDER BY preached_date DESC;

-- Find sermons preached in a date range
SELECT filename, preached_date, preached_location
FROM sermons
WHERE preached_date BETWEEN '2024-01-01' AND '2024-12-31'
ORDER BY preached_date;

-- Get series progress (which sermons are complete)
SELECT s.name, 
       COUNT(ser.id) as total_sermons,
       COUNT(ser.preached_date) as preached_count
FROM series s
LEFT JOIN sermons ser ON s.id = ser.series_id
GROUP BY s.id;
"""
