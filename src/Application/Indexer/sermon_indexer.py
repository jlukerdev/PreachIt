#!/usr/bin/env python3
"""
Enhanced Sermon Document Indexer

Features:
- Scans nested directories for sermon series (folders with .library files)
- Extracts preached date and location from document footers
- Maintains series relationships and order
- Full support for SQLite backend
"""

import os
import sys
import sqlite3
import hashlib
import re
import json
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from dataclasses import dataclass
import anthropic

# Bible Books mapping to Testament (in biblical order)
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

@dataclass
class IndexerSettings:
    """Configuration settings for the sermon indexer."""
    documents_dir: str
    db_path: str = "sermon_index.db"
    is_running_as_app: bool = False
    enable_claude_integration: bool = False
    force_reindex: bool = False
    prompt_template: str = ""


class OutputHandler:
    """Handles output formatting for CLI and Electron app environments."""
    
    def __init__(self, is_running_as_app: bool = False):
        """
        Initialize the output handler.
        
        Args:
            is_running_as_app: Whether running as Electron app
        """
        self._is_running_as_app = is_running_as_app
    
    def send(self, message: str, output_type: str = "log", level: str = "info"):
        """
        Send output message, formatted appropriately based on environment.
        
        When running as Electron app: sends JSON formatted message
        Otherwise: sends plain text output
        Always flushes stdout immediately.
        
        Args:
            message: The message to output
            output_type: Type of output (default: "log")
            level: Log level (default: "info", can be "trace", "warning", "error")
        """
        if self._is_running_as_app:
            output = json.dumps({
                "type": output_type,
                "level": level,
                "payload": message
            })
            print(output)
            sys.stdout.flush()
        else:
            print(message)

class EnhancedSermonIndexer:
   
    def __init__(self, settings: IndexerSettings):
        """
        Initialize the sermon indexer.
        
        Args:
            settings: IndexerSettings object containing configuration
        """
        self.settings = settings
        self.client = anthropic.Anthropic()
        self.conn = None
        self.output_handler = OutputHandler(is_running_as_app=settings.is_running_as_app)
        self.prompt_template = settings.prompt_template if settings.prompt_template else self._get_default_prompt_template()

        self._backup_database()
        self._init_database()
        self._init_database_schema()
        
        # Clear all data if force reindex is enabled
        if settings.force_reindex:
            self._clear_database()
        
    def _init_database(self):
        """Initialize database connection."""
        self.conn = sqlite3.connect(Path(self.settings.db_path))
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.row_factory = sqlite3.Row

    def _get_default_prompt_template(self) -> str:
        """Return the hardcoded default prompt template."""
        return """Analyze this sermon outline and extract the following information:

1. **Category**: Identify a main-category theological theme (e.g., Salvation, Grace, Faith, Sin, Redemption).

2. **Key Themes**: Identify 2-3 major theological themes or topics covered. Keep the theme names concise (1-3 words each).

3. **Scripture References**: List all Bible verses referenced, including:
   - The reference (e.g., "John 3:16", "Romans 8:28-30")
   - If a reference goes across chapters, (e.g. John 3:23 - 4:3), break it down into multiple segments so that the exact start/end verse is known for each chapter listed. Use the NKJV translation
   - If only a chapter is mentioned (e.g., "Psalm 23"), assume the entire chapter is referenced.
   - The book name (e.g., "John", "Romans")
   - Brief context of how it's used (1 sentence)

4. **Summary**: Provide a 2-3 sentence summary of the sermon's main message

Format your response as JSON:
{{
  "category": "Main theological category",
  "themes": ["theme1", "theme2", ...],
  "scriptures": [
    {{
      "reference": "Book Chapter:Verse",
      "book": "Book Name",
      "context": "How it's used in the sermon"
    }},
    ...
  ],
  "summary": "Brief summary of main message"
}}

SERMON OUTLINE:
{text}

Return ONLY the JSON object, no other text."""
        
    def _init_database_schema(self):
        """Initialize database schema."""
        cursor = self.conn.cursor()
        
        # Create series table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS series (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                folder_path TEXT NOT NULL UNIQUE,
                description TEXT,
                created_at TIMESTAMP
            )
        """)
        
        # Enhanced sermons table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS sermons (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                filename TEXT NOT NULL,
                filepath TEXT NOT NULL,
                file_hash TEXT NOT NULL,
                last_modified TIMESTAMP,
                indexed_at TIMESTAMP,
                summary TEXT,
                series_id INTEGER,
                series_order INTEGER,
                preached_date DATE,
                preached_location TEXT,
                UNIQUE(filepath),
                FOREIGN KEY (series_id) REFERENCES series(id) ON DELETE SET NULL
            )
        """)
        
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS themes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                theme_name TEXT NOT NULL UNIQUE COLLATE NOCASE
            )
        """)
        
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS categories (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category_name TEXT NOT NULL UNIQUE COLLATE NOCASE
            )
        """)
        
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS scriptures (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                reference TEXT NOT NULL UNIQUE,
                book TEXT,
                chapter INTEGER,
                verse_start INTEGER,
                verse_end INTEGER,
                testament TEXT
            )
        """)
        
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS sermon_themes (
                sermon_id INTEGER,
                theme_id INTEGER,
                PRIMARY KEY (sermon_id, theme_id),
                FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
                FOREIGN KEY (theme_id) REFERENCES themes(id) ON DELETE CASCADE
            )
        """)
        
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS sermon_categories (
                sermon_id INTEGER,
                category_id INTEGER,
                PRIMARY KEY (sermon_id, category_id),
                FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
                FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
            )
        """)
        
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS sermon_scriptures (
                sermon_id INTEGER,
                scripture_id INTEGER,
                context TEXT,
                PRIMARY KEY (sermon_id, scripture_id),
                FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
                FOREIGN KEY (scripture_id) REFERENCES scriptures(id) ON DELETE CASCADE
            )
        """)
        
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS index_metadata (
                key TEXT PRIMARY KEY,
                value TEXT
            )
        """)
        
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS bible_books (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                book_name TEXT NOT NULL UNIQUE,
                testament TEXT NOT NULL,
                sort_order INTEGER NOT NULL
            )
        """)
        
        # Create indexes
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_sermons_filename ON sermons(filename)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_sermons_series ON sermons(series_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_sermons_preached_date ON sermons(preached_date)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_series_name ON series(name)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_themes_name ON themes(theme_name)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_scriptures_book ON scriptures(book)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_scriptures_testament ON scriptures(testament)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_categories_name ON categories(category_name)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_bible_books_name ON bible_books(book_name)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_bible_books_testament ON bible_books(testament)")
        # cursor.execute("CREATE INDEX IF NOT EXISTS idx_bible_books_order ON bible_books(sort_order)")
        
        # Full-text search
        cursor.execute("""
            CREATE VIRTUAL TABLE IF NOT EXISTS sermons_fts USING fts5(
                filename, summary, content=sermons, content_rowid=id
            )
        """)
        
        self.conn.commit()
        
        # Populate bible_books table if empty
        self._populate_bible_books()
    
    
    def _populate_bible_books(self):
        """Populate bible_books table with master data if empty."""
        cursor = self.conn.cursor()
        
        # Check if table is already populated
        cursor.execute("SELECT COUNT(*) FROM bible_books")
        if cursor.fetchone()[0] > 0:
            return
        
        # Create list of books with their testament and sort order
        books_data = []
        sort_order = 1
        
        # Old Testament books (1-39)
        for book in OLD_TESTAMENT_BOOKS:
            books_data.append((book, 'OldTestament', sort_order))
            sort_order += 1
        
        # New Testament books (40-66)
        sort_order = 1
        for book in NEW_TESTAMENT_BOOKS:
            books_data.append((book, 'NewTestament', sort_order))
            sort_order += 1
        
        # Insert all books
        cursor.executemany("""
            INSERT INTO bible_books (book_name, testament, sort_order)
            VALUES (?, ?, ?)
        """, books_data)
        
        self.conn.commit()
    
    def _clear_database(self):
        """Clear all sermon data from the database (keeps bible_books master data)."""
        cursor = self.conn.cursor()
        
        self.SendOutput("Force reindex enabled: Clearing all existing data...")
        
        # Delete all data from tables (in correct order to respect foreign keys)
        cursor.execute("DELETE FROM sermon_scriptures")
        cursor.execute("DELETE FROM sermon_categories")
        cursor.execute("DELETE FROM sermon_themes")
        cursor.execute("DELETE FROM sermons")
        cursor.execute("DELETE FROM series")
        cursor.execute("DELETE FROM scriptures")
        cursor.execute("DELETE FROM categories")
        cursor.execute("DELETE FROM themes")
        cursor.execute("DELETE FROM index_metadata")
        
        # Clear FTS table
        cursor.execute("DELETE FROM sermons_fts")
        
        # Reset autoincrement counters
        cursor.execute("DELETE FROM sqlite_sequence WHERE name IN ('series', 'sermons', 'themes', 'categories', 'scriptures')")
        
        self.conn.commit()
        self.SendOutput("Database cleared successfully", level="trace")
    
    def _find_sermon_folders(self) -> List[Tuple[Path, str]]:
        """
        Find all folders containing .library files (or the main documents directory)
        
        Returns:
            List of tuples: (folder_path, series_name)
        """
        sermon_folders = []

        self.SendOutput(f"Searching {Path(self.settings.documents_dir)} directory for sermon files...")
        
        # Always include the main documents directory
        main_path = Path(self.settings.documents_dir)
        sermon_folders.append((main_path, main_path.name))
        
        for root, dirs, files in os.walk(main_path):
            folder_path = Path(root)
            
            # Skip the main directory, it's already added
            if folder_path == main_path:
                continue
            
            # Check if this subfolder has a .library file
            scan_files = [f for f in files if f.endswith('.library')]
            
            if scan_files:
                # Build series name from relative path (parent folders + current folder)
                relative_path = folder_path.relative_to(main_path)
                series_name = ": ".join(relative_path.parts[-2:] if len(relative_path.parts) > 2 else relative_path.parts)
                sermon_folders.append((folder_path, series_name))
        
        return sermon_folders
    
    def _get_or_create_series(self, folder_path: Path, series_name: str) -> int:
        """Get series ID or create if doesn't exist."""
        cursor = self.conn.cursor()
        
        cursor.execute("SELECT id FROM series WHERE folder_path = ?", (str(folder_path),))
        result = cursor.fetchone()
        
        if result:
            return result[0]
        
        # Create new series
        cursor.execute("""
            INSERT INTO series (name, folder_path, created_at)
            VALUES (?, ?, ?)
        """, (series_name, str(folder_path), datetime.now().isoformat()))
        
        return cursor.lastrowid
    
    def _extract_preached_metadata(self, filepath: Path) -> Tuple[Optional[str], Optional[str]]:
        """
        Extract preached date and location from document footer.
        
        Uses python-docx to read footer content directly.
        
        Returns:
            Tuple of (date, location) or (None, None) if not found
        """
        try:
            from docx import Document
            
            doc = Document(str(filepath))
            
            # Extract footer text from all sections
            footer_text = []
            for section in doc.sections:
                footer = section.footer
                for paragraph in footer.paragraphs:
                    if paragraph.text.strip():
                        footer_text.append(paragraph.text)
            
            footer_full = '\n'.join(footer_text)
            
            preached_date = None
            preached_location = None
            
            # Search footer for preached information
            lines = footer_full.split('\n')
            
            for line in lines:
                line_lower = line.lower()
                
                if 'preached' in line_lower:
                    # Extract date patterns
                    # ISO format: 2024-01-15
                    iso_match = re.search(r'(\d{4}-\d{2}-\d{2})', line)
                    us_match = None
                    long_match = None

                    if iso_match:
                        preached_date = iso_match.group(1)
                    else:
                        # US format: 1/15/2024 or 01/15/2024
                        us_match = re.search(r'(\d{1,2}/\d{1,2}/\d{4})', line)
                        if us_match:
                            try:
                                dt = datetime.strptime(us_match.group(1), '%m/%d/%Y')
                                preached_date = dt.strftime('%Y-%m-%d')
                            except:
                                pass
                        else:
                            # Long format: January 15, 2024
                            long_match = re.search(r'([A-Z][a-z]+ \d{1,2},? \d{4})', line)
                            if long_match:
                                try:
                                    dt = datetime.strptime(long_match.group(1), '%B %d, %Y')
                                    preached_date = dt.strftime('%Y-%m-%d')
                                except:
                                    try:
                                        dt = datetime.strptime(long_match.group(1), '%B %d %Y')
                                        preached_date = dt.strftime('%Y-%m-%d')
                                    except:
                                        pass
                    
                    # Extract location (text after date or after "at"/"@")
                    location_text = re.sub(r'preached:?\s*', '', line_lower)
                    if preached_date:
                        # Remove date portion
                        for date_str in [iso_match, us_match, long_match]:
                            if date_str:
                                location_text = location_text.replace(date_str.group(0).lower(), '')
                    
                    # Look for location markers
                    at_match = re.search(r'(?:at|@)\s+(.+)', location_text)
                    if at_match:
                        preached_location = at_match.group(1).strip(' ,-')
                    elif location_text.strip():
                        # Take remaining text as location
                        preached_location = location_text.strip(' ,-:')
                    
                    # Clean up location: remove special chars but preserve internal whitespace, convert to upper case
                    if preached_location:
                        # Remove all non-alphanumeric characters except spaces, strip leading/trailing whitespace, then convert to upper case
                        preached_location = re.sub(r'[^a-zA-Z0-9\s]', '', preached_location).strip().upper()
                    
                    break
            
            return (preached_date, preached_location)
            
        except Exception as e:
            self.SendOutput(f"Warning: Could not extract preached metadata: {e}", level="error")
            return (None, None)
    
    def _extract_text_from_docx(self, filepath: Path) -> str:
        """Extract text from Word document body using python-docx."""
        try:
            from docx import Document
            
            doc = Document(str(filepath))
            
            # Extract body text
            body_text = []
            for paragraph in doc.paragraphs:
                if paragraph.text.strip():
                    body_text.append(paragraph.text)
            
            return '\n'.join(body_text)
        except Exception as e:
            self.SendOutput(f"Error extracting text from {filepath}: {e}", level="error")
            return ""
    
    def _get_file_hash(self, filepath: Path) -> str:
        """Calculate MD5 hash of file."""
        hash_md5 = hashlib.md5()
        with open(filepath, "rb") as f:
            for chunk in iter(lambda: f.read(4096), b""):
                hash_md5.update(chunk)
        return hash_md5.hexdigest()
    
    def _analyze_sermon_with_claude(self, text: str, filename: str) -> Dict:
        """Use Claude to analyze sermon content."""
        # Use the loaded prompt template and substitute {text} with the actual sermon text
        prompt = self.prompt_template.replace('{text}', text)

        try:
            message = self.client.messages.create(
                model="claude-haiku-4-5",
                max_tokens=2000,
                messages=[{"role": "user", "content": prompt}]
            )
            
            response_text = message.content[0].text.strip()
            
            # Clean up response
            if response_text.startswith("```"):
                lines = response_text.split('\n')
                response_text = '\n'.join(lines[1:-1])
            if response_text.startswith("```json"):
                response_text = response_text[7:]
            if response_text.endswith("```"):
                response_text = response_text[:-3]
            
            import json
            return json.loads(response_text.strip())
            
        except Exception as e:
            self.SendOutput(f"Error analyzing sermon: {e}", level="error")
            return {"category": None, "themes": [], "scriptures": [], "summary": ""}
    
    def _determine_series_order(self, filepath: Path, series_folder: Path) -> Optional[int]:
        """
        Determine the order of this sermon within its series.
        Looks for patterns like "Part 1", "Week 2", "01_", etc.
        """
        filename = filepath.stem  # Without extension
        
        # Pattern 1: "Part N" or "Part N:"
        match = re.search(r'part\s*(\d+)', filename, re.IGNORECASE)
        if match:
            return int(match.group(1))
        
        # Pattern 2: "Week N" or "Session N"
        match = re.search(r'(?:week|session)\s*(\d+)', filename, re.IGNORECASE)
        if match:
            return int(match.group(1))
        
        # Pattern 3: Leading number "01_", "02_", etc.
        match = re.match(r'^(\d+)', filename)
        if match:
            return int(match.group(1))
        
        # Pattern 4: "Message N"
        match = re.search(r'message\s*(\d+)', filename, re.IGNORECASE)
        if match:
            return int(match.group(1))
        
        return None
    
    def _sermon_exists(self, filepath: Path) -> Optional[int]:
        """Check if sermon exists and is unchanged."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT id, file_hash FROM sermons WHERE filepath = ?", (str(filepath),))
        result = cursor.fetchone()
        
        if result:
            sermon_id, stored_hash = result
            current_hash = self._get_file_hash(filepath)
            
            if stored_hash == current_hash:
                return sermon_id
        
        return None
    
    def _classify_testament(self, book_name: str) -> Optional[str]:
        """
        Classify a book name as Old Testament or New Testament using lookup table.
        
        Args:
            book_name: Name of the biblical book
            
        Returns:
            'Old Testament', 'New Testament', or None if not found
        """
        cursor = self.conn.cursor()
        cursor.execute("SELECT testament FROM bible_books WHERE book_name = ? COLLATE NOCASE", (book_name,))
        result = cursor.fetchone()
        
        if result:
            return result[0]
        
        return None
    
    def _get_or_create_category(self, category_name: str) -> int:
        """Get category ID or create if doesn't exist."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT id FROM categories WHERE category_name = ? COLLATE NOCASE", (category_name,))
        result = cursor.fetchone()
        
        if result:
            return result[0]
        
        cursor.execute("INSERT INTO categories (category_name) VALUES (?)", (category_name,))
        return cursor.lastrowid
    
    def _get_or_create_theme(self, theme_name: str) -> int:
        """Get theme ID or create if doesn't exist."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT id FROM themes WHERE theme_name = ? COLLATE NOCASE", (theme_name,))
        result = cursor.fetchone()
        
        if result:
            return result[0]
        
        cursor.execute("INSERT INTO themes (theme_name) VALUES (?)", (theme_name,))
        return cursor.lastrowid
    
    def _get_or_create_scripture(self, reference: str) -> int:
        """Get scripture ID or create if doesn't exist."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT id FROM scriptures WHERE reference = ?", (reference,))
        result = cursor.fetchone()
        
        if result:
            return result[0]
        
        # Parse reference - verses are optional, only book and chapter required
        # Matches: "Genesis 1", "John 3:16", "Romans 8:28-30", "1 Samuel 2:4-8"
        pattern = r'^((?:\d\s)?[A-Za-z\s]+?)\s*(\d+)(?::(\d+)(?:-(\d+))?)?$'
        match = re.match(pattern, reference.strip())
        
        if match:
            book = match.group(1).strip()
            chapter = int(match.group(2))
            verse_start = int(match.group(3)) if match.group(3) else None
            verse_end = int(match.group(4)) if match.group(4) else verse_start
        else:
            book = reference
            chapter = None
            verse_start = None
            verse_end = None
        
        # Classify testament
        testament = self._classify_testament(book) if book else None
        
        cursor.execute("""
            INSERT INTO scriptures (reference, book, chapter, verse_start, verse_end, testament)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (reference, book, chapter, verse_start, verse_end, testament))
        
        return cursor.lastrowid
    
    def _backup_database(self):
        """Create a backup copy of the database with a standard name."""
        try:
            import shutil
            
            self.SendOutput(f"Creating database backup...")

            db_path = Path(self.settings.db_path)
            backup_path = db_path.parent / f"{db_path.stem}{db_path.suffix}.backup"
            
            if db_path.exists():
                shutil.copy2(db_path, backup_path)
                self.SendOutput(f"Database backed up to {backup_path.name}", level="trace")
            else:
                self.SendOutput(f"Database file does not exist yet, skipping backup", level="trace")
        except Exception as e:
            self.SendOutput(f"Warning: Could not create database backup: {e}", level="warning")
    
    def SendOutput(self, message: str, output_type: str = "log", level: str = "info"):
        """Wrapper to send output using instance output handler."""
        self.output_handler.send(message, output_type, level)
    
    def index_documents(self):
        """Index all documents, respecting series structure."""
        # Find all series folders
        sermon_folders = self._find_sermon_folders()
        
        self.SendOutput(f"Found {len(sermon_folders)} folders to process")
        
        total_processed = 0
        total_skipped = 0
        
        cursor = self.conn.cursor()
        
        for sFolder, sName in sermon_folders:
            # self.SendOutput(f"")
            self.SendOutput(f"{'='*15} Folder: {sName} {'='*15}")

            # Skip series classification if this is the main documents directory
            processAsSeries = False
            series_id = None

            if sFolder != Path(self.settings.documents_dir):
                # Get or create series
                processAsSeries = True
                series_id = self._get_or_create_series(sFolder, sName)
            
            # Find all .docx files in this series folder
            docx_files = list(sFolder.glob("*.docx"))
            docx_files = [f for f in docx_files if not f.name.startswith("~$")]
            
            fileCount = len(docx_files)

            self.SendOutput(f"Found {fileCount} files in this folder", level="trace")
            
            for i, filepath in enumerate(docx_files, 1):
                # self.SendOutput(f"")
                self.SendOutput(f"Processing {filepath.name} ({i} of {fileCount})...")

                # Check if already indexed and unchanged
                if not self.settings.force_reindex:
                    sermon_id = self._sermon_exists(filepath)
                    if sermon_id:
                        self.SendOutput(f"Skipping file (unchanged)", level="trace")
                        total_skipped += 1
                        continue
                
                # Extract text
                text = self._extract_text_from_docx(filepath)
                if not text:
                    self.SendOutput(f"Warning: No text extracted", level="warning")
                    continue
                
                # Extract preached metadata
                preached_date, preached_location = self._extract_preached_metadata(filepath)
                if preached_date:
                    self.SendOutput(f"Preached: {preached_date}" + (f" at {preached_location}" if preached_location else ""), level="trace")
                
                # Determine series order
                series_order = None
                if processAsSeries:
                    series_order = self._determine_series_order(filepath, sFolder)
                
                # Analyze with Claude
                if self.settings.enable_claude_integration:  
                    self.SendOutput(f"Analyzing with Claude...", level="trace")
                    analysis = self._analyze_sermon_with_claude(text, filepath.name)
                else:
                    self.SendOutput(f"Analyzing with Claude is disabled", level="trace")

                    analysis = {
                        "summary": "",
                        "category": None,
                        "themes": [],
                        "scriptures": []
                    }

                # Insert or update sermon
                cursor.execute("""
                    INSERT OR REPLACE INTO sermons 
                    (filename, filepath, file_hash, last_modified, indexed_at, summary,
                     series_id, series_order, preached_date, preached_location)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (
                    filepath.name,
                    str(filepath),
                    self._get_file_hash(filepath),
                    datetime.fromtimestamp(filepath.stat().st_mtime).isoformat(),
                    datetime.now().isoformat(),
                    analysis.get('summary', ''),
                    series_id,
                    series_order,
                    preached_date,
                    preached_location
                ))
                
                sermon_id = cursor.lastrowid
                
                # Clear existing relationships
                cursor.execute("DELETE FROM sermon_themes WHERE sermon_id = ?", (sermon_id,))
                cursor.execute("DELETE FROM sermon_categories WHERE sermon_id = ?", (sermon_id,))
                cursor.execute("DELETE FROM sermon_scriptures WHERE sermon_id = ?", (sermon_id,))
                
                # Add category
                category = analysis.get('category')
                if category:
                    category_id = self._get_or_create_category(category)
                    cursor.execute("""
                        INSERT INTO sermon_categories (sermon_id, category_id)
                        VALUES (?, ?)
                    """, (sermon_id, category_id))
                
                # Add themes
                for theme in analysis.get('themes', []):
                    theme_id = self._get_or_create_theme(theme)
                    cursor.execute("""
                        INSERT INTO sermon_themes (sermon_id, theme_id)
                        VALUES (?, ?)
                    """, (sermon_id, theme_id))
                
                # Add scriptures
                for scripture in analysis.get('scriptures', []):
                    reference = scripture.get('reference', '')
                    context = scripture.get('context', '')
                    
                    scripture_id = self._get_or_create_scripture(reference)
                    cursor.execute("""
                        INSERT INTO sermon_scriptures (sermon_id, scripture_id, context)
                        VALUES (?, ?, ?)
                    """, (sermon_id, scripture_id, context))
                
                self.conn.commit()
                
                self.SendOutput(f"Found {len(analysis.get('themes', []))} themes, {len(analysis.get('scriptures', []))} scriptures", level="trace")
                total_processed += 1
        
        # Update metadata
        cursor.execute("""
            INSERT OR REPLACE INTO index_metadata (key, value)
            VALUES ('last_updated', ?)
        """, (datetime.now().isoformat(),))
        
        self.conn.commit()
        
        # Print final statistics
        # self.SendOutput(f"")
        self.SendOutput(f"{'='*15} INDEXING COMPLETE {'='*15}")
        self.SendOutput(f"Processed: {total_processed}  Skipped: {total_skipped}")
        
        cursor.execute("SELECT COUNT(*) FROM sermons")
        self.SendOutput(f"Total sermons: {cursor.fetchone()[0]}")
        
        cursor.execute("SELECT COUNT(*) FROM series")
        self.SendOutput(f"Total series: {cursor.fetchone()[0]}")
        
        cursor.execute("SELECT COUNT(*) FROM categories")
        self.SendOutput(f"Unique categories: {cursor.fetchone()[0]}")

        cursor.execute("SELECT COUNT(*) FROM themes")
        self.SendOutput(f"Unique themes: {cursor.fetchone()[0]}")
        
        cursor.execute("SELECT COUNT(*) FROM scriptures")
        self.SendOutput(f"Unique scriptures: {cursor.fetchone()[0]}")
    
    def close(self):
        """Close database connection."""
        if self.conn:
            self.conn.close()


def main():
    """Command-line interface supporting both argparse and JSON arguments."""
    import argparse
    import json

    # Check if first argument is JSON (from Electron) or standard CLI args
    options = None
    if len(sys.argv) > 1:
        try:
            # Try to parse as JSON
            options = json.loads(sys.argv[1])
        except (json.JSONDecodeError, ValueError):
            # Not JSON, use standard argparse
            pass
    
    if options is not None:
        # Called from Electron with JSON options
        documents_dir = options.get('sermonFolder', '')
        database = options.get('databaseLocation', 'sermon_index.db')
        force_reindex = options.get('reindex', False)
        api_key = options.get('anthropicApiKey', '')
        enable_claude = options.get('enableClaudeIntegration', False)
        prompt_template = options.get('promptTemplate', '')
        
        # Set Anthropic API key if provided
        if enable_claude and api_key:
            os.environ['ANTHROPIC_API_KEY'] = api_key

        if not documents_dir:
            print("Error: sermonFolder is required in options")
            sys.exit(1)
        
        settings = IndexerSettings(
            documents_dir=documents_dir,
            db_path=database,
            is_running_as_app=True,
            enable_claude_integration=enable_claude,
            force_reindex=force_reindex,
            prompt_template=prompt_template
        )
    else:
        # Standard CLI usage
        parser = argparse.ArgumentParser(description="Enhanced Sermon Indexer with Series Support")
        parser.add_argument("documents_dir", help="Root directory containing sermon documents")
        parser.add_argument("--database", "-d", default="sermon_index.db",
                           help="SQLite database file (default: sermon_index.db)")
        parser.add_argument("--reindex", action="store_true",
                           help="Force reindex of all documents")
        parser.add_argument("--claude", action="store_true",
                           help="Enable Claude integration")
        
        args = parser.parse_args()
        
        settings = IndexerSettings(
            documents_dir=args.documents_dir,
            db_path=args.database,
            is_running_as_app=False,
            enable_claude_integration=args.claude,
            force_reindex=args.reindex
        )
    
    indexer = EnhancedSermonIndexer(settings)

    try:
        indexer.index_documents()
    finally:
        indexer.close()


if __name__ == "__main__":
    main()
