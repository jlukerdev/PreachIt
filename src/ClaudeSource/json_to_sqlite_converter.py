#!/usr/bin/env python3
"""
JSON to SQLite Converter for Sermon Index

Converts the sermon_index.json file to a normalized SQLite database
with full-text search, indexed queries, and relationship management.
"""

import sqlite3
import json
import re
from pathlib import Path
from datetime import datetime
from typing import Dict, List, Tuple, Optional


class SermonIndexConverter:
    def __init__(self, db_path: str = "sermon_index.db"):
        """Initialize the converter with database path."""
        self.db_path = Path(db_path)
        self.conn = None
        
    def create_schema(self):
        """Create the database schema."""
        cursor = self.conn.cursor()
        
        # Core sermons table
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
        
        # Themes catalog
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS themes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                theme_name TEXT NOT NULL UNIQUE COLLATE NOCASE
            )
        """)
        
        # Scripture references catalog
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
        
        # Many-to-many: sermons <-> themes
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS sermon_themes (
                sermon_id INTEGER,
                theme_id INTEGER,
                PRIMARY KEY (sermon_id, theme_id),
                FOREIGN KEY (sermon_id) REFERENCES sermons(id) ON DELETE CASCADE,
                FOREIGN KEY (theme_id) REFERENCES themes(id) ON DELETE CASCADE
            )
        """)
        
        # Many-to-many: sermons <-> scriptures with context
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
        
        # Metadata table
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS index_metadata (
                key TEXT PRIMARY KEY,
                value TEXT
            )
        """)
        
        # Create indexes for performance
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_sermons_filename ON sermons(filename)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_themes_name ON themes(theme_name)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_scriptures_reference ON scriptures(reference)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_scriptures_book ON scriptures(book)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_sermon_themes_sermon ON sermon_themes(sermon_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_sermon_themes_theme ON sermon_themes(theme_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_sermon_scriptures_sermon ON sermon_scriptures(sermon_id)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_sermon_scriptures_scripture ON sermon_scriptures(scripture_id)")
        
        # Full-text search virtual table
        cursor.execute("""
            CREATE VIRTUAL TABLE IF NOT EXISTS sermons_fts USING fts5(
                filename,
                summary,
                content=sermons,
                content_rowid=id
            )
        """)
        
        # Triggers to keep FTS table in sync
        cursor.execute("""
            CREATE TRIGGER IF NOT EXISTS sermons_ai AFTER INSERT ON sermons BEGIN
                INSERT INTO sermons_fts(rowid, filename, summary)
                VALUES (new.id, new.filename, new.summary);
            END
        """)
        
        cursor.execute("""
            CREATE TRIGGER IF NOT EXISTS sermons_ad AFTER DELETE ON sermons BEGIN
                DELETE FROM sermons_fts WHERE rowid = old.id;
            END
        """)
        
        cursor.execute("""
            CREATE TRIGGER IF NOT EXISTS sermons_au AFTER UPDATE ON sermons BEGIN
                UPDATE sermons_fts SET filename = new.filename, summary = new.summary
                WHERE rowid = new.id;
            END
        """)
        
        self.conn.commit()
        print("✓ Database schema created")
    
    def parse_scripture_reference(self, reference: str) -> Tuple[str, Optional[int], Optional[int], Optional[int]]:
        """
        Parse scripture reference into components.
        
        Examples:
            "John 3:16" -> ("John", 3, 16, 16)
            "Romans 8:28-30" -> ("Romans", 8, 28, 30)
            "1 Corinthians 13:4-7" -> ("1 Corinthians", 13, 4, 7)
        """
        # Pattern: Book Chapter:Verse or Chapter:Verse-Verse
        pattern = r'^((?:\d\s)?[A-Za-z\s]+?)\s*(\d+):(\d+)(?:-(\d+))?$'
        match = re.match(pattern, reference.strip())
        
        if match:
            book = match.group(1).strip()
            chapter = int(match.group(2))
            verse_start = int(match.group(3))
            verse_end = int(match.group(4)) if match.group(4) else verse_start
            return (book, chapter, verse_start, verse_end)
        
        # Fallback for references we can't parse
        return (reference, None, None, None)
    
    def get_or_create_theme(self, theme_name: str) -> int:
        """Get theme ID or create if doesn't exist."""
        cursor = self.conn.cursor()
        
        # Try to get existing
        cursor.execute("SELECT id FROM themes WHERE theme_name = ? COLLATE NOCASE", (theme_name,))
        result = cursor.fetchone()
        
        if result:
            return result[0]
        
        # Create new
        cursor.execute("INSERT INTO themes (theme_name) VALUES (?)", (theme_name,))
        return cursor.lastrowid
    
    def get_or_create_scripture(self, reference: str) -> int:
        """Get scripture ID or create if doesn't exist."""
        cursor = self.conn.cursor()
        
        # Try to get existing
        cursor.execute("SELECT id FROM scriptures WHERE reference = ?", (reference,))
        result = cursor.fetchone()
        
        if result:
            return result[0]
        
        # Parse and create new
        book, chapter, verse_start, verse_end = self.parse_scripture_reference(reference)
        cursor.execute("""
            INSERT INTO scriptures (reference, book, chapter, verse_start, verse_end)
            VALUES (?, ?, ?, ?, ?)
        """, (reference, book, chapter, verse_start, verse_end))
        
        return cursor.lastrowid
    
    def convert_json_to_sqlite(self, json_path: str):
        """Convert JSON index to SQLite database."""
        # Load JSON data
        print(f"Loading JSON from {json_path}...")
        with open(json_path, 'r') as f:
            data = json.load(f)
        
        # Connect to database
        print(f"Creating/opening database at {self.db_path}...")
        self.conn = sqlite3.connect(self.db_path)
        self.conn.execute("PRAGMA foreign_keys = ON")
        
        # Create schema
        self.create_schema()
        
        cursor = self.conn.cursor()
        
        # Store metadata
        if 'last_updated' in data:
            cursor.execute("""
                INSERT OR REPLACE INTO index_metadata (key, value)
                VALUES ('last_updated', ?)
            """, (data['last_updated'],))
        
        if 'metadata' in data:
            for key, value in data['metadata'].items():
                cursor.execute("""
                    INSERT OR REPLACE INTO index_metadata (key, value)
                    VALUES (?, ?)
                """, (key, str(value)))
        
        print(f"\nConverting {len(data.get('documents', {}))} sermons...")
        
        # Process each sermon
        for doc_key, doc_data in data.get('documents', {}).items():
            # Insert sermon
            cursor.execute("""
                INSERT INTO sermons (filename, filepath, file_hash, last_modified, indexed_at, summary)
                VALUES (?, ?, ?, ?, ?, ?)
            """, (
                doc_data.get('filename', doc_key),
                doc_data.get('filepath', ''),
                doc_data.get('hash', ''),
                doc_data.get('last_modified'),
                doc_data.get('indexed_at'),
                doc_data.get('summary', '')
            ))
            
            sermon_id = cursor.lastrowid
            
            # Process themes
            for theme in doc_data.get('themes', []):
                theme_id = self.get_or_create_theme(theme)
                cursor.execute("""
                    INSERT OR IGNORE INTO sermon_themes (sermon_id, theme_id)
                    VALUES (?, ?)
                """, (sermon_id, theme_id))
            
            # Process scriptures
            for scripture in doc_data.get('scriptures', []):
                reference = scripture.get('reference') if isinstance(scripture, dict) else scripture
                context = scripture.get('context', '') if isinstance(scripture, dict) else ''
                
                scripture_id = self.get_or_create_scripture(reference)
                cursor.execute("""
                    INSERT OR IGNORE INTO sermon_scriptures (sermon_id, scripture_id, context)
                    VALUES (?, ?, ?)
                """, (sermon_id, scripture_id, context))
            
            print(f"  ✓ {doc_data.get('filename', doc_key)}")
        
        self.conn.commit()
        
        # Print statistics
        print("\n" + "="*60)
        print("CONVERSION COMPLETE")
        print("="*60)
        
        cursor.execute("SELECT COUNT(*) FROM sermons")
        print(f"Total Sermons: {cursor.fetchone()[0]}")
        
        cursor.execute("SELECT COUNT(*) FROM themes")
        print(f"Unique Themes: {cursor.fetchone()[0]}")
        
        cursor.execute("SELECT COUNT(*) FROM scriptures")
        print(f"Unique Scriptures: {cursor.fetchone()[0]}")
        
        print(f"\nDatabase saved to: {self.db_path.absolute()}")
        
    def close(self):
        """Close database connection."""
        if self.conn:
            self.conn.close()


def main():
    """Command-line interface for the converter."""
    import argparse
    
    parser = argparse.ArgumentParser(description="Convert sermon index JSON to SQLite")
    parser.add_argument("json_file", help="Path to sermon_index.json file")
    parser.add_argument("--output", "-o", default="sermon_index.db",
                       help="Output SQLite database file (default: sermon_index.db)")
    parser.add_argument("--overwrite", action="store_true",
                       help="Overwrite existing database")
    
    args = parser.parse_args()
    
    # Check if database exists
    if Path(args.output).exists() and not args.overwrite:
        response = input(f"Database {args.output} already exists. Overwrite? (y/n): ")
        if response.lower() != 'y':
            print("Conversion cancelled.")
            return
        Path(args.output).unlink()
    
    # Convert
    converter = SermonIndexConverter(args.output)
    try:
        converter.convert_json_to_sqlite(args.json_file)
    finally:
        converter.close()


if __name__ == "__main__":
    main()
