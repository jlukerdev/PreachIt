# SQLite Web Interface Setup Guide

## Two Ways to Use the Web App with SQLite

### Option 1: Export SQLite to JSON (Simplest)

This converts your SQLite database to JSON format that the original web app can load.

**Steps:**
```bash
# 1. Export your SQLite database to JSON
python sqlite_to_json_exporter.py sermon_index.db --output sermon_index.json

# 2. Open the web app
open sermon_index_app.html

# 3. Load the exported JSON file
```

**When to use:**
- You want to use the existing web app
- Don't want to run a server
- Just need occasional access

---

### Option 2: Run API Server (More Powerful)

This runs a Flask API server that serves data directly from SQLite to the web app.

**Setup:**
```bash
# 1. Install Flask and CORS
pip install flask flask-cors

# 2. Start the API server
python sermon_api_server.py --database sermon_index.db

# Server starts at http://127.0.0.1:5000
```

**Use the Web App:**
```bash
# 1. Open the SQLite-compatible web app
open sermon_index_app_sqlite.html

# 2. In the browser:
#    - Select "SQLite via API" radio button
#    - Enter API URL: http://127.0.0.1:5000
#    - Click "Connect"
```

**When to use:**
- Working with large databases (100+ sermons)
- Need real-time data (no export step)
- Want faster searches
- Multiple users accessing same data
- Building a web application

---

## API Server Features

### Endpoints

```bash
# Statistics
GET http://127.0.0.1:5000/api/statistics

# Search by theme
GET http://127.0.0.1:5000/api/search/theme/grace

# Search by scripture
GET http://127.0.0.1:5000/api/search/scripture/Romans%208

# Search by book
GET http://127.0.0.1:5000/api/search/book/John

# Full-text search
GET http://127.0.0.1:5000/api/search/fulltext/faith%20prayer

# Get all themes
GET http://127.0.0.1:5000/api/themes?limit=100

# Get all scriptures
GET http://127.0.0.1:5000/api/scriptures?limit=100

# Export to JSON
GET http://127.0.0.1:5000/api/export/json

# Health check
GET http://127.0.0.1:5000/api/health
```

### Configuration

```bash
# Change database
python sermon_api_server.py --database /path/to/sermons.db

# Change port
python sermon_api_server.py --port 8080

# Allow external access
python sermon_api_server.py --host 0.0.0.0

# Debug mode
python sermon_api_server.py --debug
```

---

## Complete Workflow Example

### Starting from Scratch with SQLite

```bash
# 1. Index your sermons directly to SQLite
python sermon_indexer_sqlite.py /path/to/sermons --database sermon_index.db

# 2. Start the API server
python sermon_api_server.py --database sermon_index.db

# 3. Open web app in browser
open sermon_index_app_sqlite.html

# 4. In browser: Select "SQLite via API" and connect
```

### Converting Existing JSON to SQLite

```bash
# 1. Convert JSON to SQLite
python json_to_sqlite_converter.py sermon_index.json --output sermon_index.db

# 2. Start API server
python sermon_api_server.py --database sermon_index.db

# 3. Open web app
open sermon_index_app_sqlite.html
```

---

## Troubleshooting

### "Connection failed" in web app

**Problem:** Can't connect to API server

**Solutions:**
1. Make sure server is running: `python sermon_api_server.py`
2. Check the URL is correct: `http://127.0.0.1:5000`
3. Check firewall isn't blocking port 5000
4. Try opening http://127.0.0.1:5000/api/health in browser

### CORS errors in browser console

**Problem:** Cross-origin request blocked

**Solution:** The server already has CORS enabled via `flask-cors`. If still having issues:
```bash
pip install --upgrade flask-cors
```

### "Database not found"

**Problem:** API server can't find database file

**Solution:** Use absolute path:
```bash
python sermon_api_server.py --database /full/path/to/sermon_index.db
```

### Port already in use

**Problem:** Port 5000 is already taken

**Solution:** Use a different port:
```bash
python sermon_api_server.py --port 8080
```
Then update web app URL to: `http://127.0.0.1:8080`

---

## Performance Comparison

| Method | Speed | Setup | Best For |
|--------|-------|-------|----------|
| **JSON Export** | Fast (small files) | Easiest | < 100 sermons, occasional use |
| **API Server** | Very Fast | Medium | 100+ sermons, frequent use, web apps |

---

## Production Deployment

For production use (deploying to a server):

```bash
# Use a production WSGI server like Gunicorn
pip install gunicorn

# Run with Gunicorn
gunicorn -w 4 -b 0.0.0.0:5000 sermon_api_server:app

# Or use Docker
# (Create Dockerfile and docker-compose.yml)
```

For security:
- Add authentication
- Use HTTPS
- Limit CORS origins
- Add rate limiting
- Use environment variables for configuration

---

## Quick Reference

### Just want to browse sermons in web app?
→ Use **Option 1** (Export to JSON)

### Building a web application?
→ Use **Option 2** (API Server)

### Working with 500+ sermons?
→ Use **Option 2** (API Server with SQLite)

### Need to share with team?
→ Use **Option 2** (Deploy API server)

### Want fastest setup?
→ Use **Option 1** (Export to JSON)
