#!/usr/bin/env python3
"""
SQLite to JSON Exporter

Exports sermon index from SQLite database back to JSON format
for use with the web application.
"""

import sqlite3
import json
from pathlib import Path
from typing import Dict, List


class SQLiteToJSONExporter:
    def __init__(self, db_path: str):
        """Initialize exporter with database path."""
        self.db_path = Path(db_path)
        if not self.db_path.exists():
            raise FileNotFoundError(f"Database not found: {db_path}")
        
        self.conn = sqlite3.connect(self.db_path)
        self.conn.row_factory = sqlite3.Row
    
    def export_to_json(self, output_path: str):
        """Export SQLite database to JSON format."""
        cursor = self.conn.cursor()
        
        # Initialize JSON structure
        json_data = {
            "last_updated": None,
            "documents": {},
            "themes": {},
            "scriptures": {},
            "metadata": {}
        }
        
        # Get metadata
        cursor.execute("SELECT key, value FROM index_metadata")
        for row in cursor.fetchall():
            if row['key'] == 'last_updated':
                json_data['last_updated'] = row['value']
            else:
                json_data['metadata'][row['key']] = row['value']
        
        # Get all sermons
        cursor.execute("""
            SELECT id, filename, filepath, file_hash, 
                   last_modified, indexed_at, summary
            FROM sermons
        """)
        
        sermons = {}
        for row in cursor.fetchall():
            sermon_id = row['id']
            doc_key = row['filename'].replace('.docx', '.docx')
            
            # Get themes for this sermon
            cursor.execute("""
                SELECT t.theme_name
                FROM themes t
                JOIN sermon_themes st ON t.id = st.theme_id
                WHERE st.sermon_id = ?
            """, (sermon_id,))
            themes = [r['theme_name'] for r in cursor.fetchall()]
            
            # Get scriptures for this sermon
            cursor.execute("""
                SELECT sc.reference, ss.context
                FROM scriptures sc
                JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
                WHERE ss.sermon_id = ?
            """, (sermon_id,))
            scriptures = [
                {"reference": r['reference'], "context": r['context']}
                for r in cursor.fetchall()
            ]
            
            # Build sermon entry
            sermons[doc_key] = {
                "filename": row['filename'],
                "filepath": row['filepath'],
                "hash": row['file_hash'],
                "last_modified": row['last_modified'],
                "indexed_at": row['indexed_at'],
                "themes": themes,
                "scriptures": scriptures,
                "summary": row['summary']
            }
        
        json_data['documents'] = sermons
        
        # Build themes index
        cursor.execute("""
            SELECT t.theme_name, COUNT(*) as count
            FROM themes t
            JOIN sermon_themes st ON t.id = st.theme_id
            GROUP BY t.theme_name
        """)
        
        for row in cursor.fetchall():
            theme_name = row['theme_name']
            
            # Get documents for this theme
            cursor.execute("""
                SELECT s.filename
                FROM sermons s
                JOIN sermon_themes st ON s.id = st.sermon_id
                JOIN themes t ON st.theme_id = t.id
                WHERE t.theme_name = ?
            """, (theme_name,))
            
            documents = [r['filename'].replace('.docx', '.docx') for r in cursor.fetchall()]
            
            json_data['themes'][theme_name.lower()] = {
                "theme": theme_name,
                "count": row['count'],
                "documents": documents
            }
        
        # Build scriptures index
        cursor.execute("""
            SELECT sc.reference, COUNT(*) as count
            FROM scriptures sc
            JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
            GROUP BY sc.reference
        """)
        
        for row in cursor.fetchall():
            reference = row['reference']
            
            # Get documents for this scripture
            cursor.execute("""
                SELECT s.filename, ss.context
                FROM sermons s
                JOIN sermon_scriptures ss ON s.id = ss.sermon_id
                JOIN scriptures sc ON ss.scripture_id = sc.id
                WHERE sc.reference = ?
            """, (reference,))
            
            documents = [
                {
                    "document": r['filename'].replace('.docx', '.docx'),
                    "context": r['context']
                }
                for r in cursor.fetchall()
            ]
            
            json_data['scriptures'][reference] = {
                "count": row['count'],
                "documents": documents
            }
        
        # Calculate metadata
        json_data['metadata']['total_documents'] = len(json_data['documents'])
        json_data['metadata']['total_themes'] = len(json_data['themes'])
        json_data['metadata']['total_scriptures'] = len(json_data['scriptures'])
        
        # Write JSON file
        output_path = Path(output_path)
        with open(output_path, 'w') as f:
            json.dump(json_data, f, indent=2)
        
        print(f"✓ Exported {len(json_data['documents'])} sermons to {output_path}")
        print(f"  Themes: {len(json_data['themes'])}")
        print(f"  Scriptures: {len(json_data['scriptures'])}")
        
        return output_path
    
    def close(self):
        """Close database connection."""
        if self.conn:
            self.conn.close()


def main():
    """Command-line interface."""
    import argparse
    
    parser = argparse.ArgumentParser(description="Export SQLite sermon index to JSON")
    parser.add_argument("database", help="SQLite database file")
    parser.add_argument("--output", "-o", default="sermon_index.json",
                       help="Output JSON file (default: sermon_index.json)")
    
    args = parser.parse_args()
    
    exporter = SQLiteToJSONExporter(args.database)
    try:
        exporter.export_to_json(args.output)
    finally:
        exporter.close()


if __name__ == "__main__":
    main()
