#!/usr/bin/env python3
"""
Sermon Index API Server

Flask API that serves sermon data from SQLite database to the web application.
Enables the web app to work with SQLite databases through HTTP requests.
"""

from flask import Flask, jsonify, request, send_file
from flask_cors import CORS
import sqlite3
import sys
import json
from pathlib import Path
from typing import Dict, List, Optional
sys.path.insert(0, str(Path(__file__).parent.parent))
from output_handler import OutputHandler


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
    
    cursor.execute("SELECT COUNT(DISTINCT s.id) FROM series s INNER JOIN sermons ser ON s.id = ser.series_id")
    total_series = cursor.fetchone()[0]
    
    cursor.execute("SELECT COUNT(*) FROM themes")
    total_themes = cursor.fetchone()[0]
    
    cursor.execute("SELECT COUNT(*) FROM categories")
    total_categories = cursor.fetchone()[0]
    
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
        ORDER BY count DESC, t.theme_name
        LIMIT 5
    """)
    top_themes = [{"theme": row['theme_name'], "count": row['count']} for row in cursor.fetchall()]
    
    # Get top categories
    cursor.execute("""
        SELECT c.category_name, COUNT(*) as count
        FROM categories c
        JOIN sermon_categories sc ON c.id = sc.category_id
        GROUP BY c.category_name
        ORDER BY count DESC, c.category_name
        LIMIT 5
    """)
    top_categories = [{"category": row['category_name'], "count": row['count']} for row in cursor.fetchall()]
    
    # Get most cited scriptures
    cursor.execute("""
        SELECT sc.reference, COUNT(*) as count
        FROM scriptures sc
        JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
        GROUP BY sc.reference
        ORDER BY count DESC, sc.reference
        LIMIT 5
    """)
    top_scriptures = [{"scripture": row['reference'], "count": row['count']} for row in cursor.fetchall()]
    
    conn.close()
    
    return jsonify({
        "total_documents": total_sermons,
        "total_series": total_series,
        "total_themes": total_themes,
        "total_categories": total_categories,
        "total_scriptures": total_scriptures,
        "last_updated": last_updated,
        "top_themes": top_themes,
        "top_categories": top_categories,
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
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT t.theme_name, COUNT(*) as count
        FROM themes t
        JOIN sermon_themes st ON t.id = st.theme_id
        GROUP BY t.theme_name
        ORDER BY count DESC, t.theme_name
    """)
    
    themes = [{"theme": row['theme_name'], "count": row['count']} for row in cursor.fetchall()]
    
    conn.close()
    return jsonify(themes)


@app.route('/api/categories', methods=['GET'])
def get_all_categories():
    """Get all categories with counts."""
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT c.category_name, COUNT(*) as count
        FROM categories c
        JOIN sermon_categories sc ON c.id = sc.category_id
        GROUP BY c.category_name
        ORDER BY count DESC, c.category_name
    """)
    
    categories = [{"category": row['category_name'], "count": row['count']} for row in cursor.fetchall()]
    
    conn.close()
    return jsonify(categories)


@app.route('/api/categories/<category>', methods=['GET'])
def get_category_details(category):
    """Get all sermons and themes for a specific category."""
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("SELECT id FROM categories WHERE category_name = ? COLLATE NOCASE", (category,))
    cat_result = cursor.fetchone()
    
    if not cat_result:
        conn.close()
        return jsonify({"error": "Category not found"}), 404
    
    category_id = cat_result[0]
    
    cursor.execute("""
        SELECT s.id, s.filename, s.summary, s.series_id, s.series_order,
               s.preached_date, s.preached_location, ser.name as series_name
        FROM sermons s
        LEFT JOIN series ser ON s.series_id = ser.id
        JOIN sermon_categories sc ON s.id = sc.sermon_id
        WHERE sc.category_id = ?
        ORDER BY s.filename
    """, (category_id,))
    
    sermons = []
    for row in cursor.fetchall():
        sermon_id = row['id']
        
        cursor.execute("""
            SELECT t.theme_name
            FROM themes t
            JOIN sermon_themes st ON t.id = st.theme_id
            WHERE st.sermon_id = ?
        """, (sermon_id,))
        themes = [r['theme_name'] for r in cursor.fetchall()]
        
        sermons.append({
            "filename": row['filename'],
            "summary": row['summary'],
            "series": row['series_name'],
            "series_order": row['series_order'],
            "preached_date": row['preached_date'],
            "preached_location": row['preached_location'],
            "themes": themes
        })
    
    cursor.execute("""
        SELECT DISTINCT t.theme_name
        FROM themes t
        JOIN sermon_themes st ON t.id = st.theme_id
        JOIN sermon_categories sc ON st.sermon_id = sc.sermon_id
        WHERE sc.category_id = ?
        ORDER BY t.theme_name
    """, (category_id,))
    all_themes = [r['theme_name'] for r in cursor.fetchall()]
    
    conn.close()
    
    return jsonify({
        "category": category,
        "sermons": sermons,
        "themes": all_themes,
        "sermon_count": len(sermons)
    })


@app.route('/api/scriptures', methods=['GET'])
def get_all_scriptures():
    """Get all scripture references organized by testament and book."""
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT sc.reference, sc.book, sc.testament, sc.chapter, sc.verse_start, sc.verse_end, bb.sort_order, COUNT(*) as count
        FROM scriptures sc
        JOIN sermon_scriptures ss ON sc.id = ss.scripture_id
        LEFT JOIN bible_books bb ON LOWER(sc.book) = LOWER(bb.book_name)
        GROUP BY sc.reference, sc.book, sc.testament, sc.chapter, sc.verse_start, sc.verse_end, bb.sort_order
        ORDER BY 
            sc.testament,
            COALESCE(bb.sort_order, 9999),
            sc.reference
    """)
    
    organized = {}
    for row in cursor.fetchall():
        testament = row['testament'] or 'Unknown Testament'
        book = row['book'] or 'Unknown Book'
        
        if testament not in organized:
            organized[testament] = {}
        if book not in organized[testament]:
            organized[testament][book] = []
        
        organized[testament][book].append({
            "reference": row['reference'],
            "count": row['count'],
            "sort_order": row['sort_order'],
            "chapter": row['chapter'],
            "verse_start": row['verse_start'],
            "verse_end": row['verse_end']
        })
    
    conn.close()
    return jsonify(organized)


@app.route('/api/series', methods=['GET'])
def get_all_series():
    """Get all sermon series with sermon counts."""
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT s.id, s.name, s.folder_path, s.description, s.created_at,
               COUNT(ser.id) as sermon_count
        FROM series s
        INNER JOIN sermons ser ON s.id = ser.series_id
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



@app.route('/api/health', methods=['GET'])
def health_check():
    """Health check endpoint."""
    return jsonify({"status": "ok", "database": DB_PATH})


def main():
    """Run the API server - supports both command-line and JSON arguments."""
    import argparse
    
    isRunningAsApp = False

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
        database = options.get('databaseLocation', 'sermon_index.db')
        host = options.get('host', '127.0.0.1')
        port = options.get('port', 5000)
        debug = options.get('debug', False)

        isRunningAsApp = True
    else:
        # Standard CLI usage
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
        
        database = args.database
        host = args.host
        port = args.port
        debug = args.debug
    
    output_handler = OutputHandler(is_running_as_app=isRunningAsApp)

    global DB_PATH
    DB_PATH = database
    
    if not Path(DB_PATH).exists():
        output_handler.send(f"Error: Database not found: {DB_PATH}", level="error")
        output_handler.send("Please create a database first using sermon_indexer.py", level="info")
        return
    
    output_handler.send(f"{'='*15}")
    output_handler.send("Sermon Index API Server")
    output_handler.send(f"Database: {DB_PATH}")
    output_handler.send(f"Server: http://{host}:{port}")
    output_handler.send(f"API Endpoints:", level="trace")
    output_handler.send(f"GET  /api/statistics", level="trace")
    output_handler.send(f"GET  /api/search/theme/<theme>", level="trace")
    output_handler.send(f"GET  /api/search/scripture/<reference>", level="trace")
    output_handler.send(f"GET  /api/search/book/<book>", level="trace")
    output_handler.send(f"GET  /api/search/fulltext/<query>", level="trace")
    output_handler.send(f"GET  /api/themes", level="trace")
    output_handler.send(f"GET  /api/categories", level="trace")
    output_handler.send(f"GET  /api/categories/<category>", level="trace")
    output_handler.send(f"GET  /api/scriptures", level="trace")
    output_handler.send(f"{'='*15}")
    
    app.run(host=host, port=port, debug=debug)


if __name__ == "__main__":
    main()
