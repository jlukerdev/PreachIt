#!/usr/bin/env python3
"""
Sermon Document Indexer - SQLite Version

Enhanced version that stores index data in SQLite instead of JSON.
Provides better performance, complex queries, and scalability.
"""

import os
import sqlite3
import hashlib
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional
import anthropic


class SermonIndexerSQLite:
    def __init__(self, documents_dir: str, db_path: str = "sermon_index.db"):
        """
        Initialize the sermon indexer with SQLite backend.
        
        Args:
            documents_dir: Path to directory containing sermon .docx files
            db_path: Path to SQLite database file
        """
        self.documents_dir = Path(documents_dir)
        self.db_path = Path(db_path)
        self.client = anthropic.Anthropic()
        self.conn = None
        
        self._init_database()
        
    def _init_database(self):
        """Initialize database connection and schema."""
        self.conn = sqlite3.connect(self.db_path)
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.row_factory = sqlite3.Row
        
        cursor = self.conn.cursor()
        
        # Create tables
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS sermons (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                filename TEXT NOT NULL,
                filepath TEXT NOT NULL,
                file_hash TEXT NOT NULL,
                last_modified TIMESTAMP,
                indexed_at TIMESTAMP,
                summary TEXT,
                UNIQUE(filepath)
            )
        """)
        
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS themes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                theme_name TEXT NOT NULL UNIQUE COLLATE NOCASE
            )
        """)
        
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS scriptures (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                reference TEXT NOT NULL UNIQUE,
                book TEXT,
                chapter INTEGER,
                verse_start INTEGER,
                verse_end INTEGER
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
        
        # Create indexes
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_sermons_filename ON sermons(filename)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_themes_name ON themes(theme_name)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_scriptures_book ON scriptures(book)")
        
        # Full-text search
        cursor.execute("""
            CREATE VIRTUAL TABLE IF NOT EXISTS sermons_fts USING fts5(
                filename, summary, content=sermons, content_rowid=id
            )
        """)
        
        self.conn.commit()
    
    def _get_file_hash(self, filepath: Path) -> str:
        """Calculate MD5 hash of file."""
        hash_md5 = hashlib.md5()
        with open(filepath, "rb") as f:
            for chunk in iter(lambda: f.read(4096), b""):
                hash_md5.update(chunk)
        return hash_md5.hexdigest()
    
    def _extract_text_from_docx(self, filepath: Path) -> str:
        """Extract text from Word document using pandoc."""
        try:
            result = subprocess.run(
                ['pandoc', '--track-changes=all', str(filepath), '-t', 'plain'],
                capture_output=True,
                text=True,
                check=True
            )
            return result.stdout
        except subprocess.CalledProcessError as e:
            print(f"Error extracting text from {filepath}: {e}")
            return ""
    
    def _analyze_sermon_with_claude(self, text: str, filename: str) -> Dict:
        """Use Claude to analyze sermon content."""
        prompt = f"""Analyze this sermon outline and extract the following information:

1. **Key Themes**: Identify 3-7 major theological themes or topics covered

2. **Scripture References**: List all Bible verses referenced, including:
   - The reference (e.g., "John 3:16", "Romans 8:28-30")
   - Brief context of how it's used (1 sentence)

3. **Summary**: Provide a 2-3 sentence summary of the sermon's main message

Format your response as JSON:
{{
  "themes": ["theme1", "theme2", ...],
  "scriptures": [
    {{"reference": "Book Chapter:Verse", "context": "How it's used in the sermon"}},
    ...
  ],
  "summary": "Brief summary of main message"
}}

SERMON OUTLINE:
{text}

Return ONLY the JSON object, no other text."""

        try:
            message = self.client.messages.create(
                model="claude-sonnet-4-20250514",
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
            print(f"Error analyzing sermon: {e}")
            return {"themes": [], "scriptures": [], "summary": ""}
    
    def _find_docx_files(self) -> List[Path]:
        """Find all .docx files in the documents directory."""
        if not self.documents_dir.exists():
            raise FileNotFoundError(f"Documents directory not found: {self.documents_dir}")
        
        docx_files = list(self.documents_dir.glob("*.docx"))
        docx_files = [f for f in docx_files if not f.name.startswith("~$")]
        return docx_files
    
    def _sermon_exists(self, filepath: Path) -> Optional[int]:
        """Check if sermon exists in database and return ID."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT id, file_hash FROM sermons WHERE filepath = ?", (str(filepath),))
        result = cursor.fetchone()
        
        if result:
            sermon_id, stored_hash = result
            current_hash = self._get_file_hash(filepath)
            
            # Return sermon_id only if hash matches (file unchanged)
            if stored_hash == current_hash:
                return sermon_id
        
        return None
    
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
        import re
        
        cursor = self.conn.cursor()
        cursor.execute("SELECT id FROM scriptures WHERE reference = ?", (reference,))
        result = cursor.fetchone()
        
        if result:
            return result[0]
        
        # Parse reference
        pattern = r'^((?:\d\s)?[A-Za-z\s]+?)\s*(\d+):(\d+)(?:-(\d+))?$'
        match = re.match(pattern, reference.strip())
        
        if match:
            book = match.group(1).strip()
            chapter = int(match.group(2))
            verse_start = int(match.group(3))
            verse_end = int(match.group(4)) if match.group(4) else verse_start
        else:
            book = reference
            chapter = None
            verse_start = None
            verse_end = None
        
        cursor.execute("""
            INSERT INTO scriptures (reference, book, chapter, verse_start, verse_end)
            VALUES (?, ?, ?, ?, ?)
        """, (reference, book, chapter, verse_start, verse_end))
        
        return cursor.lastrowid
    
    def index_documents(self, force_reindex: bool = False):
        """Index all documents in the directory."""
        docx_files = self._find_docx_files()
        
        if not docx_files:
            print(f"No .docx files found in {self.documents_dir}")
            return
        
        print(f"Found {len(docx_files)} sermon documents")
        
        processed = 0
        skipped = 0
        
        cursor = self.conn.cursor()
        
        for filepath in docx_files:
            # Check if already indexed and unchanged
            if not force_reindex:
                sermon_id = self._sermon_exists(filepath)
                if sermon_id:
                    print(f"⊘ Skipping {filepath.name} (unchanged)")
                    skipped += 1
                    continue
            
            print(f"\n▶ Processing {filepath.name}...")
            
            # Extract text
            text = self._extract_text_from_docx(filepath)
            if not text:
                print(f"  Warning: No text extracted")
                continue
            
            # Analyze with Claude
            print(f"  Analyzing with Claude...")
            analysis = self._analyze_sermon_with_claude(text, filepath.name)
            
            # Insert or update sermon
            cursor.execute("""
                INSERT OR REPLACE INTO sermons 
                (filename, filepath, file_hash, last_modified, indexed_at, summary)
                VALUES (?, ?, ?, ?, ?, ?)
            """, (
                filepath.name,
                str(filepath),
                self._get_file_hash(filepath),
                datetime.fromtimestamp(filepath.stat().st_mtime).isoformat(),
                datetime.now().isoformat(),
                analysis.get('summary', '')
            ))
            
            sermon_id = cursor.lastrowid
            
            # Clear existing relationships
            cursor.execute("DELETE FROM sermon_themes WHERE sermon_id = ?", (sermon_id,))
            cursor.execute("DELETE FROM sermon_scriptures WHERE sermon_id = ?", (sermon_id,))
            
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
            
            print(f"  ✓ Found {len(analysis.get('themes', []))} themes, "
                  f"{len(analysis.get('scriptures', []))} scriptures")
            processed += 1
        
        # Update metadata
        cursor.execute("""
            INSERT OR REPLACE INTO index_metadata (key, value)
            VALUES ('last_updated', ?)
        """, (datetime.now().isoformat(),))
        
        self.conn.commit()
        
        # Print statistics
        print(f"\n{'='*60}")
        print(f"Indexing complete!")
        print(f"  Processed: {processed}")
        print(f"  Skipped: {skipped}")
        
        cursor.execute("SELECT COUNT(*) FROM sermons")
        print(f"  Total sermons: {cursor.fetchone()[0]}")
        
        cursor.execute("SELECT COUNT(*) FROM themes")
        print(f"  Unique themes: {cursor.fetchone()[0]}")
        
        cursor.execute("SELECT COUNT(*) FROM scriptures")
        print(f"  Unique scriptures: {cursor.fetchone()[0]}")
        
        print(f"{'='*60}")
    
    def close(self):
        """Close database connection."""
        if self.conn:
            self.conn.close()


def main():
    """Command-line interface."""
    import argparse
    
    parser = argparse.ArgumentParser(description="Index sermon documents in SQLite")
    parser.add_argument("documents_dir", help="Directory containing sermon .docx files")
    parser.add_argument("--database", "-d", default="sermon_index.db",
                       help="SQLite database file (default: sermon_index.db)")
    parser.add_argument("--reindex", action="store_true",
                       help="Force reindex of all documents")
    
    args = parser.parse_args()
    
    indexer = SermonIndexerSQLite(args.documents_dir, args.database)
    try:
        indexer.index_documents(force_reindex=args.reindex)
    finally:
        indexer.close()


if __name__ == "__main__":
    main()
