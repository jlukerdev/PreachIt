#!/usr/bin/env python3
"""
Sermon Index API Server

Flask API that serves sermon data from SQLite database to the web application.
Enables the web app to work with SQLite databases through HTTP requests.
"""

from flask import Flask, jsonify, request, send_file
from flask_cors import CORS
import sqlite3
from pathlib import Path
from typing import Dict, List, Optional


app = Flask(__name__)
CORS(app)  # Enable CORS for browser access

# Database path (can be configured)
DB_PATH = "sermon_index.db"


def get_db():
    """Get database connection."""
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


@app.route('/api/statistics', methods=['GET'])
def get_statistics():
    """Get index statistics."""
    conn = get_db()
    cursor = conn.cursor()
    
    # Get counts
    cursor.execute("SELECT COUNT(*) FROM sermons")
    total_sermons = cursor.fetchone()[0]
    
    cursor.execute("SELECT COUNT(*) FROM series")
    total_series = cursor.fetchone()[0]
    
    cursor.execute("SELECT COUNT(*) FROM themes")
    total_themes = cursor.fetchone()[0]
    
    cursor.execute("SELECT COUNT(*) FROM scriptures")
    total_scriptures = cursor.fetchone()[0]
    
    # Get last updated
    cursor.execute("SELECT value FROM index_metadata WHERE key = 'last_updated'")
    result = cursor.fetchone()
    last_updated = result[0] if result else None
    
    # Get top themes
    cursor.execute("""
        SELECT t.theme_name, COUNT(*) as count
        FROM themes t
        JOIN sermon_themes st ON t.id = st.theme_id
        GROUP BY t.theme_name
        ORDER BY count DESC
        LIMIT 10
    """)
    top_themes = [{"theme": row['theme_name'], "count": row['count']} for row in cursor.fetchall()]
    
    # Get most cited scriptures
    cursor.execute("""
        SELECT sc.reference, COUNT(*) as count
        FROM scriptures sc
        JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
        GROUP BY sc.reference
        ORDER BY count DESC
        LIMIT 10
    """)
    top_scriptures = [{"scripture": row['reference'], "count": row['count']} for row in cursor.fetchall()]
    
    conn.close()
    
    return jsonify({
        "total_documents": total_sermons,
        "total_series": total_series,
        "total_themes": total_themes,
        "total_scriptures": total_scriptures,
        "last_updated": last_updated,
        "top_themes": top_themes,
        "most_cited_scriptures": top_scriptures
    })


@app.route('/api/search/theme/<theme>', methods=['GET'])
def search_by_theme(theme):
    """Search sermons by theme."""
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT DISTINCT s.id, s.filename, s.summary, s.series_id, s.series_order,
               s.preached_date, s.preached_location, ser.name as series_name
        FROM sermons s
        LEFT JOIN series ser ON s.series_id = ser.id
        JOIN sermon_themes st ON s.id = st.sermon_id
        JOIN themes t ON st.theme_id = t.id
        WHERE t.theme_name LIKE ?
    """, (f'%{theme}%',))
    
    results = []
    for row in cursor.fetchall():
        sermon_id = row['id']
        
        # Get all themes for this sermon
        cursor.execute("""
            SELECT t.theme_name
            FROM themes t
            JOIN sermon_themes st ON t.id = st.theme_id
            WHERE st.sermon_id = ?
        """, (sermon_id,))
        all_themes = [r['theme_name'] for r in cursor.fetchall()]
        
        # Get scriptures
        cursor.execute("""
            SELECT sc.reference
            FROM scriptures sc
            JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
            WHERE ss.sermon_id = ?
        """, (sermon_id,))
        scriptures = [r['reference'] for r in cursor.fetchall()]
        
        results.append({
            "filename": row['filename'],
            "summary": row['summary'],
            "series": row['series_name'],
            "series_order": row['series_order'],
            "preached_date": row['preached_date'],
            "preached_location": row['preached_location'],
            "matched_theme": theme,
            "all_themes": all_themes,
            "scriptures": scriptures
        })
    
    conn.close()
    return jsonify(results)


@app.route('/api/search/scripture/<path:reference>', methods=['GET'])
def search_by_scripture(reference):
    """Search sermons by scripture reference."""
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT DISTINCT s.id, s.filename, s.summary, ss.context, sc.reference
        FROM sermons s
        JOIN sermon_scriptures ss ON s.id = ss.sermon_id
        JOIN scriptures sc ON ss.scripture_id = sc.id
        WHERE sc.reference LIKE ?
    """, (f'%{reference}%',))
    
    results = []
    for row in cursor.fetchall():
        sermon_id = row['id']
        
        # Get themes
        cursor.execute("""
            SELECT t.theme_name
            FROM themes t
            JOIN sermon_themes st ON t.id = st.theme_id
            WHERE st.sermon_id = ?
        """, (sermon_id,))
        themes = [r['theme_name'] for r in cursor.fetchall()]
        
        results.append({
            "filename": row['filename'],
            "summary": row['summary'],
            "scripture": row['reference'],
            "context": row['context'],
            "all_themes": themes
        })
    
    conn.close()
    return jsonify(results)


@app.route('/api/search/book/<book>', methods=['GET'])
def search_by_book(book):
    """Search sermons by book of the Bible."""
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT DISTINCT s.id, s.filename, s.summary
        FROM sermons s
        JOIN sermon_scriptures ss ON s.id = ss.sermon_id
        JOIN scriptures sc ON ss.scripture_id = sc.id
        WHERE sc.book LIKE ?
    """, (f'{book}%',))
    
    results = []
    seen = set()
    
    for row in cursor.fetchall():
        sermon_id = row['id']
        
        if sermon_id in seen:
            continue
        seen.add(sermon_id)
        
        # Get themes
        cursor.execute("""
            SELECT t.theme_name
            FROM themes t
            JOIN sermon_themes st ON t.id = st.theme_id
            WHERE st.sermon_id = ?
        """, (sermon_id,))
        themes = [r['theme_name'] for r in cursor.fetchall()]
        
        # Get scriptures from this book
        cursor.execute("""
            SELECT sc.reference
            FROM scriptures sc
            JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
            WHERE ss.sermon_id = ? AND sc.book LIKE ?
        """, (sermon_id, f'{book}%'))
        scriptures = [r['reference'] for r in cursor.fetchall()]
        
        results.append({
            "filename": row['filename'],
            "summary": row['summary'],
            "all_themes": themes,
            "scriptures": scriptures
        })
    
    conn.close()
    return jsonify(results)


@app.route('/api/search/fulltext/<query>', methods=['GET'])
def fulltext_search(query):
    """Full-text search across sermon content."""
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT s.id, s.filename, s.summary
        FROM sermons s
        JOIN sermons_fts fts ON s.id = fts.rowid
        WHERE sermons_fts MATCH ?
        ORDER BY rank
        LIMIT 50
    """, (query,))
    
    results = []
    for row in cursor.fetchall():
        sermon_id = row['id']
        
        # Get themes
        cursor.execute("""
            SELECT t.theme_name
            FROM themes t
            JOIN sermon_themes st ON t.id = st.theme_id
            WHERE st.sermon_id = ?
        """, (sermon_id,))
        themes = [r['theme_name'] for r in cursor.fetchall()]
        
        # Get scriptures
        cursor.execute("""
            SELECT sc.reference
            FROM scriptures sc
            JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
            WHERE ss.sermon_id = ?
        """, (sermon_id,))
        scriptures = [r['reference'] for r in cursor.fetchall()]
        
        results.append({
            "filename": row['filename'],
            "summary": row['summary'],
            "all_themes": themes,
            "scriptures": scriptures
        })
    
    conn.close()
    return jsonify(results)


@app.route('/api/themes', methods=['GET'])
def get_all_themes():
    """Get all themes with counts."""
    limit = request.args.get('limit', 100, type=int)
    
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT t.theme_name, COUNT(*) as count
        FROM themes t
        JOIN sermon_themes st ON t.id = st.theme_id
        GROUP BY t.theme_name
        ORDER BY count DESC
        LIMIT ?
    """, (limit,))
    
    themes = [{"theme": row['theme_name'], "count": row['count']} for row in cursor.fetchall()]
    
    conn.close()
    return jsonify(themes)


@app.route('/api/scriptures', methods=['GET'])
def get_all_scriptures():
    """Get all scripture references with counts."""
    limit = request.args.get('limit', 100, type=int)
    
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT sc.reference, COUNT(*) as count
        FROM scriptures sc
        JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
        GROUP BY sc.reference
        ORDER BY count DESC
        LIMIT ?
    """, (limit,))
    
    scriptures = [{"scripture": row['reference'], "count": row['count']} for row in cursor.fetchall()]
    
    conn.close()
    return jsonify(scriptures)


@app.route('/api/series', methods=['GET'])
def get_all_series():
    """Get all sermon series with sermon counts."""
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT s.id, s.name, s.folder_path, s.description, s.created_at,
               COUNT(ser.id) as sermon_count
        FROM series s
        LEFT JOIN sermons ser ON s.id = ser.series_id
        GROUP BY s.id
        ORDER BY s.name
    """)
    
    series = []
    for row in cursor.fetchall():
        series.append({
            "id": row['id'],
            "name": row['name'],
            "folder_path": row['folder_path'],
            "description": row['description'],
            "created_at": row['created_at'],
            "sermon_count": row['sermon_count']
        })
    
    conn.close()
    return jsonify(series)


@app.route('/api/series/<int:series_id>/sermons', methods=['GET'])
def get_series_sermons(series_id):
    """Get all sermons in a specific series."""
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT id, filename, summary, series_order, preached_date, preached_location
        FROM sermons
        WHERE series_id = ?
        ORDER BY series_order, filename
    """, (series_id,))
    
    sermons = []
    for row in cursor.fetchall():
        sermons.append({
            "filename": row['filename'],
            "summary": row['summary'],
            "series_order": row['series_order'],
            "preached_date": row['preached_date'],
            "preached_location": row['preached_location']
        })
    
    conn.close()
    return jsonify(sermons)


@app.route('/api/export/json', methods=['GET'])
def export_to_json():
    """Export entire database as JSON (for compatibility with web app)."""
    from sqlite_to_json_exporter import SQLiteToJSONExporter
    import tempfile
    
    # Export to temporary file
    exporter = SQLiteToJSONExporter(DB_PATH)
    temp_file = tempfile.NamedTemporaryFile(mode='w', suffix='.json', delete=False)
    temp_path = temp_file.name
    temp_file.close()
    
    try:
        exporter.export_to_json(temp_path)
        exporter.close()
        return send_file(temp_path, as_attachment=True, download_name='sermon_index.json')
    finally:
        # Cleanup handled by send_file
        pass


@app.route('/api/health', methods=['GET'])
def health_check():
    """Health check endpoint."""
    return jsonify({"status": "ok", "database": DB_PATH})


def main():
    """Run the API server."""
    import argparse
    
    parser = argparse.ArgumentParser(description="Sermon Index API Server")
    parser.add_argument("--database", "-d", default="sermon_index.db",
                       help="SQLite database file (default: sermon_index.db)")
    parser.add_argument("--host", default="127.0.0.1",
                       help="Host to bind to (default: 127.0.0.1)")
    parser.add_argument("--port", "-p", type=int, default=5000,
                       help="Port to listen on (default: 5000)")
    parser.add_argument("--debug", action="store_true",
                       help="Run in debug mode")
    
    args = parser.parse_args()
    
    global DB_PATH
    DB_PATH = args.database
    
    if not Path(DB_PATH).exists():
        print(f"Error: Database not found: {DB_PATH}")
        print("Please create a database first using sermon_indexer_sqlite.py")
        return
    
    print(f"\n{'='*60}")
    print("Sermon Index API Server")
    print(f"{'='*60}")
    print(f"Database: {DB_PATH}")
    print(f"Server: http://{args.host}:{args.port}")
    print(f"\nAPI Endpoints:")
    print(f"  GET  /api/statistics")
    print(f"  GET  /api/search/theme/<theme>")
    print(f"  GET  /api/search/scripture/<reference>")
    print(f"  GET  /api/search/book/<book>")
    print(f"  GET  /api/search/fulltext/<query>")
    print(f"  GET  /api/themes?limit=100")
    print(f"  GET  /api/scriptures?limit=100")
    print(f"  GET  /api/export/json")
    print(f"{'='*60}\n")
    
    app.run(host=args.host, port=args.port, debug=args.debug)


if __name__ == "__main__":
    main()
