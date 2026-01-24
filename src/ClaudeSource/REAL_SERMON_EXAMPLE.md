# Real Sermon Example: Going Further with Jesus

## Document Analysis

**Filename:** Going_Further_with_Jesus__2026_.docx

This demonstrates how the enhanced sermon indexing system would process your actual sermon document.

---

## 📊 What the System Would Extract

### **1. Primary Scripture**
- **Luke 24:13-35** - The Road to Emmaus (main passage)

### **2. Supporting Scriptures Referenced**
- **John 11:5-6** - Jesus delayed going to Lazarus
- **John 4** - Jesus and the Samaritan woman at the well
- **Matthew 10:14** (implied) - "Shake the dust off your feet"

### **3. Key Themes Identified**
The AI analysis would extract these theological themes:

1. **Intentionality in faith**
2. **Perseverance** 
3. **Spiritual growth**
4. **Following Christ**
5. **Divine appointments**
6. **Pressing forward**
7. **Kingdom perspective**

### **4. Main Message Summary**
*"This sermon challenges believers to be intentional in their faith walk, going further with Christ even when tired or comfortable. Using the Emmaus road account, it illustrates three key practices: lingering where needed, leaving what holds us back, and taking the path God directs—all to press on toward a deeper relationship with Jesus."*

---

## 🏷️ Series Detection

### Current Structure
```
Going_Further_with_Jesus__2026_.docx
```

### Recommended Structure for Series
If this is part of a series on intentional faith or spiritual disciplines:

```
Sermons/
└── Intentional Faith 2026/
    ├── .scan                                    ← Add this marker
    ├── Part 1 - Going Further with Jesus.docx  ← Rename with order
    ├── Part 2 - [Next sermon].docx
    └── Part 3 - [Next sermon].docx
```

**Without `.scan` file:** Treated as standalone sermon  
**With `.scan` file:** Grouped into series with order tracking

---

## 📅 Preached Metadata

### Current Status
**No preached footer detected** in this document.

### How to Add Preached Information

Add to the document footer:

**Option 1: Full format**
```
Preached: January 12, 2026 at First Baptist Church
```

**Option 2: Short format**
```
Preached: 1/12/2026 @ Main Campus
```

**Option 3: Minimal**
```
Preached: 1/12/2026
```

The system will automatically extract:
- **Date:** 2026-01-12 (converted to ISO format)
- **Location:** "First Baptist Church" or "Main Campus"

---

## 🔍 How This Sermon Would Be Indexed

### Database Entry

```sql
-- Sermon record
INSERT INTO sermons (
    filename,
    filepath,
    summary,
    series_id,      -- NULL (not in a series yet)
    series_order,   -- NULL
    preached_date,  -- NULL (not in footer)
    preached_location  -- NULL
) VALUES (
    'Going_Further_with_Jesus__2026_.docx',
    '/path/to/Going_Further_with_Jesus__2026_.docx',
    'This sermon challenges believers to be intentional...',
    NULL,
    NULL,
    NULL,
    NULL
);

-- Themes linked
INSERT INTO sermon_themes VALUES
    (sermon_id, theme_id_for_'intentionality'),
    (sermon_id, theme_id_for_'perseverance'),
    (sermon_id, theme_id_for_'spiritual_growth'),
    (sermon_id, theme_id_for_'following_christ'),
    (sermon_id, theme_id_for_'divine_appointments');

-- Scriptures linked
INSERT INTO sermon_scriptures VALUES
    (sermon_id, scripture_id_for_'Luke 24:13-35', 'Main passage: Road to Emmaus'),
    (sermon_id, scripture_id_for_'John 11:5-6', 'Jesus lingered where needed'),
    (sermon_id, scripture_id_for_'John 4', 'Divine appointment at the well');
```

---

## 🔎 Search Capabilities

Once indexed, users could find this sermon by:

### **By Theme**
```sql
SELECT * FROM sermons 
WHERE id IN (
    SELECT sermon_id FROM sermon_themes 
    JOIN themes ON theme_id = themes.id 
    WHERE theme_name LIKE '%perseverance%'
);
```
**Result:** "Going Further with Jesus" appears

### **By Scripture**
```sql
SELECT * FROM sermons 
WHERE id IN (
    SELECT sermon_id FROM sermon_scriptures 
    JOIN scriptures ON scripture_id = scriptures.id 
    WHERE reference LIKE '%Luke 24%'
);
```
**Result:** "Going Further with Jesus" appears

### **By Book**
```sql
SELECT * FROM sermons 
WHERE id IN (
    SELECT sermon_id FROM sermon_scriptures 
    JOIN scriptures ON scripture_id = scriptures.id 
    WHERE book = 'Luke'
);
```
**Result:** "Going Further with Jesus" appears

### **Full-Text Search**
```sql
SELECT * FROM sermons_fts 
WHERE sermons_fts MATCH 'intentional kingdom perspective';
```
**Result:** "Going Further with Jesus" appears

---

## 📋 Example Queries That Would Find This Sermon

**1. "Find sermons about spiritual growth"**
   → Returns this sermon (theme: spiritual growth)

**2. "What sermons use Luke 24?"**
   → Returns this sermon (primary passage)

**3. "Show me sermons about pressing on / perseverance"**
   → Returns this sermon (theme: perseverance, pressing forward)

**4. "Find sermons with the Emmaus road story"**
   → Returns this sermon (Luke 24:13-35)

**5. "What sermons reference the woman at the well?"**
   → Returns this sermon (John 4 mentioned)

---

## 🎯 Recommendations for This Sermon

### 1. **Add to a Series**
If you have related sermons on intentional faith or spiritual disciplines:

```bash
# Create series folder
mkdir "Intentional Faith 2026"
cd "Intentional Faith 2026"

# Mark as series
touch .scan

# Move sermon here with order number
mv "../Going_Further_with_Jesus__2026_.docx" "Part 1 - Going Further with Jesus.docx"
```

### 2. **Add Preached Metadata**
Open the document and add to footer:

```
Preached: January 12, 2026 at First Baptist Church
```

This enables:
- Chronological searches
- Location-based filtering
- Calendar views
- Tracking what's been preached vs. prepared

### 3. **Consider Related Sermons**
Based on themes, you might pair this with sermons on:
- Spiritual disciplines
- The Emmaus road story
- Faith journey / spiritual growth
- Pressing toward the mark (Philippians 3:14)

---

## 🚀 Quick Index This Sermon

### Setup Your Folder Structure

```
MySermons/
└── Intentional Faith 2026/
    ├── .scan
    └── Part 1 - Going Further with Jesus.docx
```

### Run the Enhanced Indexer

```bash
# Index this sermon
python enhanced_sermon_indexer.py /path/to/MySermons

# Output:
# Found 1 sermon series
# ============================================================
# Series: Intentional Faith 2026
# Folder: /path/to/MySermons/Intentional Faith 2026
# ============================================================
# Found 1 sermons in this series
#
#   ▶ Processing Part 1 - Going Further with Jesus.docx...
#     Series Order: 1
#     Analyzing with Claude...
#     ✓ Found 7 themes, 3 scriptures
#
# ============================================================
# INDEXING COMPLETE
# ============================================================
# Processed: 1
# Total sermons: 1
# Total series: 1
# Unique themes: 7
# Unique scriptures: 3
```

### Search Results

After indexing, you could search for:
- "intentional" → Finds this sermon
- "Luke 24" → Finds this sermon  
- "Emmaus" → Finds this sermon
- "perseverance" → Finds this sermon

---

## 📊 Enhanced Features Demonstrated

### ✅ What Works Now
- Theme extraction (7 themes identified)
- Scripture detection (3 references found)
- Summary generation
- Full-text searchability

### ⚠️ What Could Be Enhanced
- **Series:** Add `.scan` file and organize into folder
- **Order:** Rename with "Part 1" prefix
- **Preached:** Add footer with date/location
- **Related:** Link to other sermons in series

---

## 🎁 Complete Example Workflow

**1. Organize:**
```bash
mkdir "MySermons/Intentional Faith 2026"
touch "MySermons/Intentional Faith 2026/.scan"
mv Going_Further_with_Jesus__2026_.docx "MySermons/Intentional Faith 2026/Part 1 - Going Further.docx"
```

**2. Add Footer:**
Open document, add to footer:
```
Preached: January 12, 2026 at First Baptist Church
```

**3. Index:**
```bash
python enhanced_sermon_indexer.py MySermons
```

**4. Search:**
```bash
# Via command line
python sermon_search_agent.py --theme "intentional"

# Via web interface
# Open sermon_index_app.html, search "intentional"

# Via API
curl http://localhost:5000/api/search/theme/intentional
```

**5. Result:**
```json
{
  "filename": "Part 1 - Going Further.docx",
  "series": "Intentional Faith 2026",
  "series_order": 1,
  "preached_date": "2026-01-12",
  "preached_location": "First Baptist Church",
  "themes": [
    "intentionality in faith",
    "perseverance",
    "spiritual growth",
    "following Christ",
    "divine appointments",
    "pressing forward",
    "kingdom perspective"
  ],
  "scriptures": [
    "Luke 24:13-35",
    "John 11:5-6",
    "John 4"
  ],
  "summary": "This sermon challenges believers..."
}
```

---

This is exactly how your real sermon would be processed by the enhanced indexing system! The AI would automatically extract themes, scriptures, and create a searchable summary—all ready for your sermon library.
