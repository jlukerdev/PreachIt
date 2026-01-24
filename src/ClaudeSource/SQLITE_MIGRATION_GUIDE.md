# SQLite Migration Guide

## Overview

This guide explains how to convert your sermon index from JSON to SQLite and when each approach makes sense.

## 📊 JSON vs SQLite Comparison

| Feature | JSON | SQLite |
|---------|------|--------|
| **Setup** | Simple - just a file | Requires database library |
| **Size** | < 100 sermons | 100+ sermons |
| **Speed** | Fast for small datasets | Fast at any scale |
| **Queries** | Basic filtering only | Complex JOINs, aggregations |
| **Concurrent Access** | Single user | Multiple users/processes |
| **Full-text Search** | Manual implementation | Built-in FTS5 |
| **Relationships** | Manual references | Foreign keys, constraints |
| **Portability** | Very portable | Requires SQLite library |
| **Human-readable** | Yes | No (binary format) |

## 🎯 When to Use Each

### Use JSON When:
- ✅ Small sermon library (< 100 documents)
- ✅ Single user
- ✅ Simple searches only
- ✅ Want human-readable data
- ✅ Need maximum portability
- ✅ Don't need complex relationships

### Use SQLite When:
- ✅ Large sermon library (100+ documents)
- ✅ Multiple users or concurrent access
- ✅ Complex queries needed (JOIN, GROUP BY, etc.)
- ✅ Full-text search required
- ✅ Performance is critical
- ✅ Building web application
- ✅ Want data integrity (foreign keys, constraints)

## 🔄 Converting JSON to SQLite

### Step 1: Convert Existing Index

```bash
# Basic conversion
python json_to_sqlite_converter.py sermon_index.json

# Custom output location
python json_to_sqlite_converter.py sermon_index.json --output /path/to/sermons.db

# Overwrite existing database
python json_to_sqlite_converter.py sermon_index.json --overwrite
```

### Step 2: Verify Conversion

```bash
# Open database with SQLite CLI
sqlite3 sermon_index.db

# Run some queries to verify
sqlite> SELECT COUNT(*) FROM sermons;
sqlite> SELECT COUNT(*) FROM themes;
sqlite> SELECT * FROM sermons LIMIT 5;
sqlite> .quit
```

## 📚 Database Schema

### Tables

**sermons** - Core sermon documents
```sql
CREATE TABLE sermons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL,
    filepath TEXT NOT NULL,
    file_hash TEXT NOT NULL,
    last_modified TIMESTAMP,
    indexed_at TIMESTAMP,
    summary TEXT,
    UNIQUE(filepath)
);
```

**themes** - Theological themes catalog
```sql
CREATE TABLE themes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    theme_name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
```

**scriptures** - Bible references catalog
```sql
CREATE TABLE scriptures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reference TEXT NOT NULL UNIQUE,
    book TEXT,
    chapter INTEGER,
    verse_start INTEGER,
    verse_end INTEGER
);
```

**sermon_themes** - Many-to-many relationship
```sql
CREATE TABLE sermon_themes (
    sermon_id INTEGER,
    theme_id INTEGER,
    PRIMARY KEY (sermon_id, theme_id),
    FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
    FOREIGN KEY (theme_id) REFERENCES themes(id) ON DELETE CASCADE
);
```

**sermon_scriptures** - Many-to-many with context
```sql
CREATE TABLE sermon_scriptures (
    sermon_id INTEGER,
    scripture_id INTEGER,
    context TEXT,
    PRIMARY KEY (sermon_id, scripture_id),
    FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
    FOREIGN KEY (scripture_id) REFERENCES scriptures(id) ON DELETE CASCADE
);
```

**sermons_fts** - Full-text search (virtual table)
```sql
CREATE VIRTUAL TABLE sermons_fts USING fts5(
    filename,
    summary,
    content=sermons,
    content_rowid=id
);
```

## 🔍 Example Queries

### Basic Searches

```sql
-- Find all sermons
SELECT * FROM sermons;

-- Search by filename
SELECT * FROM sermons WHERE filename LIKE '%grace%';

-- Full-text search in summaries
SELECT s.* FROM sermons s
JOIN sermons_fts fts ON s.id = fts.rowid
WHERE sermons_fts MATCH 'faith AND prayer';
```

### Theme Queries

```sql
-- Find sermons by theme
SELECT s.filename, s.summary
FROM sermons s
JOIN sermon_themes st ON s.id = st.sermon_id
JOIN themes t ON st.theme_id = t.id
WHERE t.theme_name LIKE '%grace%';

-- Count sermons per theme
SELECT t.theme_name, COUNT(*) as sermon_count
FROM themes t
JOIN sermon_themes st ON t.id = st.theme_id
GROUP BY t.theme_name
ORDER BY sermon_count DESC;

-- Find sermons with multiple specific themes
SELECT s.filename
FROM sermons s
JOIN sermon_themes st ON s.id = st.sermon_id
JOIN themes t ON st.theme_id = t.id
WHERE t.theme_name IN ('faith', 'prayer')
GROUP BY s.id
HAVING COUNT(DISTINCT t.theme_name) = 2;
```

### Scripture Queries

```sql
-- Find sermons by scripture
SELECT s.filename, ss.context
FROM sermons s
JOIN sermon_scriptures ss ON s.id = ss.sermon_id
JOIN scriptures sc ON ss.scripture_id = sc.id
WHERE sc.reference LIKE '%Romans 8%';

-- Find sermons by book of the Bible
SELECT s.filename, sc.reference
FROM sermons s
JOIN sermon_scriptures ss ON s.id = ss.sermon_id
JOIN scriptures sc ON ss.scripture_id = sc.id
WHERE sc.book = 'Romans'
ORDER BY sc.chapter, sc.verse_start;

-- Most frequently cited scriptures
SELECT sc.reference, COUNT(*) as citation_count
FROM scriptures sc
JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
GROUP BY sc.reference
ORDER BY citation_count DESC
LIMIT 10;
```

### Advanced Queries

```sql
-- Find sermons that share themes with a specific sermon
SELECT s2.filename, COUNT(*) as shared_themes
FROM sermons s1
JOIN sermon_themes st1 ON s1.id = st1.sermon_id
JOIN sermon_themes st2 ON st1.theme_id = st2.theme_id
JOIN sermons s2 ON st2.sermon_id = s2.id
WHERE s1.filename = 'Faith That Moves Mountains.docx'
  AND s2.id != s1.id
GROUP BY s2.id
ORDER BY shared_themes DESC;

-- Find themes never used together
SELECT t1.theme_name, t2.theme_name
FROM themes t1, themes t2
WHERE t1.id < t2.id
  AND NOT EXISTS (
    SELECT 1 FROM sermon_themes st1
    JOIN sermon_themes st2 ON st1.sermon_id = st2.sermon_id
    WHERE st1.theme_id = t1.id AND st2.theme_id = t2.id
  );

-- Gap analysis - books with no sermons
SELECT DISTINCT book 
FROM scriptures 
WHERE book NOT IN (
    SELECT DISTINCT sc.book
    FROM sermons s
    JOIN sermon_scriptures ss ON s.id = ss.sermon_id
    JOIN scriptures sc ON ss.scripture_id = sc.id
);
```

## 🚀 Using SQLite Version

### Indexing New Sermons

```bash
# Use the SQLite indexer instead of JSON version
python sermon_indexer_sqlite.py /path/to/sermons

# Specify custom database
python sermon_indexer_sqlite.py /path/to/sermons --database custom.db

# Force reindex all
python sermon_indexer_sqlite.py /path/to/sermons --reindex
```

### Python API Example

```python
import sqlite3

# Connect to database
conn = sqlite3.connect('sermon_index.db')
conn.row_factory = sqlite3.Row
cursor = conn.cursor()

# Search by theme
cursor.execute("""
    SELECT s.filename, s.summary
    FROM sermons s
    JOIN sermon_themes st ON s.id = st.sermon_id
    JOIN themes t ON st.theme_id = t.id
    WHERE t.theme_name LIKE ?
""", ('%grace%',))

for row in cursor.fetchall():
    print(f"{row['filename']}: {row['summary']}")

conn.close()
```

## 🔧 Maintenance

### Optimize Database

```bash
sqlite3 sermon_index.db "VACUUM;"
sqlite3 sermon_index.db "ANALYZE;"
```

### Backup Database

```bash
# Create backup
cp sermon_index.db sermon_index.backup.db

# Or use SQLite backup command
sqlite3 sermon_index.db ".backup sermon_index.backup.db"
```

### Export to JSON

```python
import sqlite3
import json

conn = sqlite3.connect('sermon_index.db')
conn.row_factory = sqlite3.Row

# Export data structure similar to original JSON
# (You can create a script for this if needed)
```

## 🌐 Web Application Integration

SQLite is perfect for web apps:

```python
from flask import Flask, g
import sqlite3

app = Flask(__name__)

def get_db():
    db = getattr(g, '_database', None)
    if db is None:
        db = g._database = sqlite3.connect('sermon_index.db')
        db.row_factory = sqlite3.Row
    return db

@app.route('/search/<theme>')
def search_theme(theme):
    cursor = get_db().cursor()
    cursor.execute("""
        SELECT s.filename, s.summary
        FROM sermons s
        JOIN sermon_themes st ON s.id = st.sermon_id
        JOIN themes t ON st.theme_id = t.id
        WHERE t.theme_name LIKE ?
    """, (f'%{theme}%',))
    
    results = [dict(row) for row in cursor.fetchall()]
    return {'results': results}

@app.teardown_appcontext
def close_connection(exception):
    db = getattr(g, '_database', None)
    if db is not None:
        db.close()
```

## ⚡ Performance Tips

1. **Use Indexes**: Already created in schema, but you can add more:
   ```sql
   CREATE INDEX idx_custom ON table(column);
   ```

2. **Use Prepared Statements**: Prevents SQL injection and improves performance
   ```python
   cursor.execute("SELECT * FROM sermons WHERE id = ?", (sermon_id,))
   ```

3. **Batch Operations**: Use transactions for multiple inserts
   ```python
   conn.execute("BEGIN TRANSACTION")
   # ... multiple inserts ...
   conn.execute("COMMIT")
   ```

4. **Use FTS for Text Search**: Instead of LIKE queries
   ```sql
   SELECT * FROM sermons_fts WHERE sermons_fts MATCH 'faith prayer';
   ```

## 🔄 Migration Checklist

- [ ] Convert JSON to SQLite using converter script
- [ ] Verify data integrity with test queries
- [ ] Update indexer to use SQLite version
- [ ] Update search scripts/applications
- [ ] Test all queries and functionality
- [ ] Backup original JSON file
- [ ] Update documentation
- [ ] Train users on new queries (if applicable)

## 📝 Notes

- SQLite is a single file - easy to backup, copy, share
- Database file can be opened with many tools (DB Browser for SQLite, etc.)
- Full-text search is incredibly fast even with 1000+ sermons
- Foreign keys ensure data integrity
- ACID compliant - data safety guaranteed
- No server required - embedded database

## 🆘 Troubleshooting

**"Table already exists" error**
```bash
# Use --overwrite flag
python json_to_sqlite_converter.py sermon_index.json --overwrite
```

**"Database is locked" error**
- Another process has the database open
- Close all connections and try again

**Slow queries**
- Run ANALYZE to update statistics
- Check that indexes exist
- Use EXPLAIN QUERY PLAN to optimize

**Want to go back to JSON**
- Keep your original JSON file as backup
- You can always regenerate JSON from SQLite if needed
