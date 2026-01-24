# Enhanced Sermon Index System Guide

## New Features

This enhanced version adds two powerful features:

### 1. 📚 **Sermon Series Support**
- Automatically detects series by scanning for `.scan` marker files
- Groups related sermons together
- Tracks series order (Part 1, 2, 3, etc.)
- Maintains series metadata and relationships

### 2. 📅 **Preached Metadata**
- Extracts date and location from document footers
- Supports multiple date formats
- Tracks where and when sermons were delivered
- Enables chronological and location-based searches

---

## Directory Structure

### Setting Up Sermon Series

Create a `.scan` file in any folder you want to treat as a series:

```
Sermons/
├── Romans - The Gospel/
│   ├── .scan                          ← Marks this as a series
│   ├── Part 1 - Introduction.docx
│   ├── Part 2 - Sin and Judgment.docx
│   ├── Part 3 - Justification.docx
│   └── Part 4 - Life in the Spirit.docx
│
├── Ephesians - Our Identity/
│   ├── .scan                          ← Another series
│   ├── Week 1 - Blessed in Christ.docx
│   ├── Week 2 - Saved by Grace.docx
│   └── Week 3 - Walking in Love.docx
│
└── Easter 2024/
    ├── .scan                          ← Easter series
    ├── Palm Sunday.docx
    ├── Good Friday.docx
    └── Resurrection Sunday.docx
```

### The `.scan` File

The `.scan` file can be empty or contain series metadata:

```
# Create a simple .scan file
touch ".scan"

# Or with content (optional)
echo "Romans sermon series - verse by verse exposition" > .scan
```

**The folder name becomes the series name.**

---

## Document Footer Format

### Adding Preached Information

Add a "Preached" line to your document footer. The system recognizes multiple formats:

**Format 1: ISO Date**
```
Preached: 2024-01-15 at First Baptist Church
```

**Format 2: US Date**
```
Preached 1/15/2024 - First Baptist Church
```

**Format 3: Long Date**
```
Preached January 15, 2024 @ First Baptist Church
```

**Format 4: Minimal**
```
Preached: 1/15/2024
```

### Location Patterns

The system looks for location after:
- `at` - "Preached 1/15/2024 at First Baptist"
- `@` - "Preached 1/15/2024 @ Main Campus"
- `-` - "Preached 1/15/2024 - Downtown Service"

---

## Series Order Detection

The indexer automatically detects sermon order from filenames:

### Supported Patterns

| Pattern | Example | Order |
|---------|---------|-------|
| Part N | `Part 1 - Introduction.docx` | 1 |
| Week N | `Week 3 - Walking in Love.docx` | 3 |
| Session N | `Session 5 - Prayer.docx` | 5 |
| Leading number | `01_Introduction.docx` | 1 |
| Message N | `Message 7 - Faith.docx` | 7 |

**Best Practice:** Use consistent naming within each series.

---

## Usage

### Basic Indexing

```bash
# Index all sermons with series detection
python enhanced_sermon_indexer.py /path/to/sermons

# Specify custom database
python enhanced_sermon_indexer.py /path/to/sermons --database my_sermons.db

# Force reindex everything
python enhanced_sermon_indexer.py /path/to/sermons --reindex
```

### What Gets Indexed

For each sermon:
- ✅ Content (themes, scriptures, summary)
- ✅ Series membership
- ✅ Order within series
- ✅ Preached date
- ✅ Preached location
- ✅ File metadata

---

## Database Schema

### New Tables

**series**
```sql
CREATE TABLE series (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,              -- From folder name
    folder_path TEXT NOT NULL,       -- Full path to folder
    description TEXT,                -- From .scan file (optional)
    created_at TIMESTAMP
);
```

**Enhanced sermons**
```sql
CREATE TABLE sermons (
    id INTEGER PRIMARY KEY,
    -- ... existing fields ...
    series_id INTEGER,               -- Link to series
    series_order INTEGER,            -- Part 1, 2, 3...
    preached_date DATE,              -- When preached
    preached_location TEXT,          -- Where preached
    FOREIGN KEY (series_id) REFERENCES series(id)
);
```

---

## Example Queries

### Series Queries

```sql
-- Get all sermon series
SELECT name, folder_path, 
       (SELECT COUNT(*) FROM sermons WHERE series_id = s.id) as sermon_count
FROM series s
ORDER BY name;

-- Get all sermons in a series, in order
SELECT filename, series_order, preached_date, summary
FROM sermons
WHERE series_id = (SELECT id FROM series WHERE name = 'Romans - The Gospel')
ORDER BY series_order;

-- Find incomplete series (sermons not yet preached)
SELECT s.name, 
       COUNT(CASE WHEN ser.preached_date IS NULL THEN 1 END) as unpreached
FROM series s
JOIN sermons ser ON s.id = ser.series_id
GROUP BY s.id
HAVING unpreached > 0;
```

### Preached Metadata Queries

```sql
-- Sermons preached at a location
SELECT filename, preached_date, summary
FROM sermons
WHERE preached_location LIKE '%First Baptist%'
ORDER BY preached_date DESC;

-- Sermons preached in date range
SELECT filename, preached_date, preached_location
FROM sermons
WHERE preached_date BETWEEN '2024-01-01' AND '2024-12-31'
ORDER BY preached_date;

-- Upcoming sermons (prepared but not yet preached)
SELECT s.name as series, ser.filename, ser.series_order
FROM sermons ser
LEFT JOIN series s ON ser.series_id = s.id
WHERE ser.preached_date IS NULL
ORDER BY s.name, ser.series_order;

-- Preaching calendar (by month)
SELECT 
    strftime('%Y-%m', preached_date) as month,
    COUNT(*) as sermons_preached
FROM sermons
WHERE preached_date IS NOT NULL
GROUP BY month
ORDER BY month DESC;
```

### Combined Queries

```sql
-- Most productive months
SELECT 
    strftime('%Y-%m', preached_date) as month,
    COUNT(*) as total_sermons,
    COUNT(DISTINCT series_id) as series_count
FROM sermons
WHERE preached_date IS NOT NULL
GROUP BY month
ORDER BY total_sermons DESC;

-- Series completion status
SELECT 
    s.name,
    COUNT(ser.id) as total_sermons,
    COUNT(ser.preached_date) as preached_count,
    ROUND(100.0 * COUNT(ser.preached_date) / COUNT(ser.id), 1) as completion_pct
FROM series s
JOIN sermons ser ON s.id = ser.series_id
GROUP BY s.id
ORDER BY completion_pct DESC;
```

---

## Migration from Old System

### If You Have Existing Indexed Sermons

```bash
# 1. Backup your existing database
cp sermon_index.db sermon_index.backup.db

# 2. Reorganize files into series folders with .scan files
# (Manual step - organize your documents)

# 3. Run enhanced indexer with reindex
python enhanced_sermon_indexer.py /path/to/sermons --reindex
```

### Adding .scan Files to Existing Structure

```bash
# For each series folder, add a .scan file:
cd "Romans - The Gospel"
touch .scan

cd "../Ephesians - Our Identity"
touch .scan

# Or create them all at once (example for bash)
find /path/to/sermons -type d -mindepth 1 -maxdepth 1 -exec touch {}/.scan \;
```

---

## Best Practices

### 1. Organize Series Clearly

✅ **Good:**
```
Sermons/
└── Romans - The Gospel/
    ├── .scan
    ├── Part 1 - Introduction.docx
    ├── Part 2 - Sin.docx
    └── Part 3 - Grace.docx
```

❌ **Avoid:**
```
Sermons/
├── Romans1.docx
├── Romans2.docx
└── Romans3.docx
```

### 2. Consistent Naming

Within each series, use consistent ordering patterns:
- ✅ `Part 1`, `Part 2`, `Part 3`
- ✅ `Week 1`, `Week 2`, `Week 3`
- ❌ `Part 1`, `Week 2`, `Session 3` (mixed)

### 3. Footer Formatting

Add preached info to document footer template:
```
Preached: [DATE] at [LOCATION]
```

Common locations save time:
- "First Baptist Church"
- "Main Campus"
- "Downtown Service"
- "Youth Service"

### 4. Track Preparation

For sermons being prepared:
- Add to series folder
- Number appropriately
- Leave preached date blank until delivered

---

## Workflow Example

### Creating a New Series

```bash
# 1. Create series folder
mkdir "Sermons/Philippians - Joy in Christ"
cd "Sermons/Philippians - Joy in Christ"

# 2. Mark as series
touch .scan

# 3. Create sermon outlines
# (Create your .docx files: Part 1, Part 2, etc.)

# 4. Add preached info to footers as you preach each sermon
# Preached: 1/7/2024 at First Baptist Church

# 5. Index when ready
python enhanced_sermon_indexer.py ~/Sermons
```

### Output Example

```
Found 3 sermon series

============================================================
Series: Romans - The Gospel
Folder: /Users/pastor/Sermons/Romans - The Gospel
============================================================
Found 4 sermons in this series

  ▶ Processing Part 1 - Introduction.docx...
    Preached: 2024-01-07 at First Baptist Church
    Series Order: 1
    Analyzing with Claude...
    ✓ Found 5 themes, 8 scriptures

  ▶ Processing Part 2 - Sin and Judgment.docx...
    Preached: 2024-01-14 at First Baptist Church
    Series Order: 2
    Analyzing with Claude...
    ✓ Found 6 themes, 12 scriptures

  ⊘ Skipping Part 3 - Justification.docx (not yet preached)
  ⊘ Skipping Part 4 - Life in the Spirit.docx (not yet preached)
```

---

## Troubleshooting

### `.scan` files not detected

**Check:**
- File is named exactly `.scan` (hidden file on Unix/Mac)
- File is in the correct folder
- Folder contains `.docx` files

**Test:**
```bash
# List all .scan files
find /path/to/sermons -name ".scan"
```

### Preached date not extracted

**Common issues:**
- Footer text not detected by pandoc
- Date format not recognized
- "Preached" keyword spelled differently

**Test extraction:**
```bash
pandoc sermon.docx -t plain | grep -i preached
```

### Series order not detected

**Check filename patterns:**
- Must contain: Part, Week, Session, Message, or leading number
- Case insensitive
- Works: `part 1`, `Part 1`, `PART 1`

---

## Updates to Other Components

All system components have been updated:
- ✅ Enhanced indexer (this file)
- ✅ Enhanced API server (with series endpoints)
- ✅ Enhanced MCP server (series tools)
- ✅ Enhanced web app (series browser)
- ✅ Export/import tools (series support)

See the respective documentation files for details.
