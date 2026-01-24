#!/bin/bash
"""
Build Script for Sermon Index System

Builds all executables using PyInstaller for distribution.
"""

set -e  # Exit on error

echo "========================================="
echo "Sermon Index System - Build Script"
echo "========================================="
echo ""

# Check if PyInstaller is installed
if ! command -v pyinstaller &> /dev/null; then
    echo "Error: PyInstaller is not installed"
    echo "Install with: pip install pyinstaller"
    exit 1
fi

# Check if pandoc is installed
if ! command -v pandoc &> /dev/null; then
    echo "Warning: Pandoc is not installed"
    echo "The executables will require pandoc to be installed on target systems"
    echo "Install from: https://pandoc.org/installing.html"
fi

# Create build directory
BUILD_DIR="dist_sermon_system"
mkdir -p "$BUILD_DIR"

echo "Building components..."
echo ""

# Build 1: Enhanced Sermon Indexer
echo "1. Building Enhanced Sermon Indexer..."
pyinstaller sermon_indexer.spec --clean --noconfirm
if [ -f "dist/sermon-indexer" ]; then
    cp dist/sermon-indexer "$BUILD_DIR/"
    echo "   ✓ Built: sermon-indexer"
elif [ -f "dist/sermon-indexer.exe" ]; then
    cp dist/sermon-indexer.exe "$BUILD_DIR/"
    echo "   ✓ Built: sermon-indexer.exe"
fi

# Build 2: API Server
echo "2. Building Sermon API Server..."
pyinstaller sermon_api_server.spec --clean --noconfirm
if [ -f "dist/sermon-api-server" ]; then
    cp dist/sermon-api-server "$BUILD_DIR/"
    echo "   ✓ Built: sermon-api-server"
elif [ -f "dist/sermon-api-server.exe" ]; then
    cp dist/sermon-api-server.exe "$BUILD_DIR/"
    echo "   ✓ Built: sermon-api-server.exe"
fi

# Build 3: SQLite to JSON Exporter
echo "3. Building SQLite to JSON Exporter..."
pyinstaller --onefile --name sqlite-to-json-exporter sqlite_to_json_exporter.py --clean --noconfirm
if [ -f "dist/sqlite-to-json-exporter" ]; then
    cp dist/sqlite-to-json-exporter "$BUILD_DIR/"
    echo "   ✓ Built: sqlite-to-json-exporter"
elif [ -f "dist/sqlite-to-json-exporter.exe" ]; then
    cp dist/sqlite-to-json-exporter.exe "$BUILD_DIR/"
    echo "   ✓ Built: sqlite-to-json-exporter.exe"
fi

# Build 4: JSON to SQLite Converter
echo "4. Building JSON to SQLite Converter..."
pyinstaller --onefile --name json-to-sqlite-converter json_to_sqlite_converter.py --clean --noconfirm
if [ -f "dist/json-to-sqlite-converter" ]; then
    cp dist/json-to-sqlite-converter "$BUILD_DIR/"
    echo "   ✓ Built: json-to-sqlite-converter"
elif [ -f "dist/json-to-sqlite-converter.exe" ]; then
    cp dist/json-to-sqlite-converter.exe "$BUILD_DIR/"
    echo "   ✓ Built: json-to-sqlite-converter.exe"
fi

# Copy web files
echo ""
echo "Copying web application files..."
cp sermon_index_app.html "$BUILD_DIR/"
cp sermon_index_app_sqlite.html "$BUILD_DIR/"
cp sermon_system_showcase.html "$BUILD_DIR/"
echo "   ✓ Web files copied"

# Copy documentation
echo ""
echo "Copying documentation..."
mkdir -p "$BUILD_DIR/docs"
cp README.md "$BUILD_DIR/docs/" 2>/dev/null || true
cp QUICKSTART.md "$BUILD_DIR/docs/" 2>/dev/null || true
cp ENHANCED_SYSTEM_GUIDE.md "$BUILD_DIR/docs/" 2>/dev/null || true
cp SQLITE_MIGRATION_GUIDE.md "$BUILD_DIR/docs/" 2>/dev/null || true
cp SQLITE_WEB_SETUP.md "$BUILD_DIR/docs/" 2>/dev/null || true
echo "   ✓ Documentation copied"

# Create sample data
echo ""
echo "Copying sample data..."
cp sample_sermon_index.json "$BUILD_DIR/" 2>/dev/null || true
echo "   ✓ Sample data copied"

# Create README for distribution
cat > "$BUILD_DIR/README.txt" << 'EOF'
SERMON INDEX SYSTEM - DISTRIBUTION PACKAGE
==========================================

This package contains pre-built executables for the Sermon Index System.

CONTENTS:
---------
Executables:
  - sermon-indexer(.exe)           : Index sermon documents
  - sermon-api-server(.exe)        : Run API server for web interface
  - sqlite-to-json-exporter(.exe)  : Export SQLite database to JSON
  - json-to-sqlite-converter(.exe) : Convert JSON to SQLite database

Web Applications:
  - sermon_index_app.html          : Main web interface (JSON-based)
  - sermon_index_app_sqlite.html   : Web interface with API support
  - sermon_system_showcase.html    : System documentation/showcase

Documentation:
  - docs/                          : All guides and documentation

Sample Data:
  - sample_sermon_index.json       : Sample data for testing

REQUIREMENTS:
-------------
1. Pandoc must be installed on the system
   Download from: https://pandoc.org/installing.html

2. For indexing: Set ANTHROPIC_API_KEY environment variable
   Get your API key from: https://console.anthropic.com/

QUICK START:
-----------
1. Set your API key:
   
   Windows:
     set ANTHROPIC_API_KEY=your_key_here
   
   Mac/Linux:
     export ANTHROPIC_API_KEY=your_key_here

2. Index your sermons:
   ./sermon-indexer /path/to/sermons

3. Start API server (optional):
   ./sermon-api-server --database sermon_index.db

4. Open web interface:
   Open sermon_index_app.html in your browser

DIRECTORY STRUCTURE:
-------------------
For sermon series support:
  Sermons/
    └── Romans - The Gospel/
        ├── .scan
        ├── Part 1 - Introduction.docx
        └── Part 2 - Sin and Judgment.docx

Add preached info to document footers:
  Preached: 1/15/2024 at First Baptist Church

For detailed instructions, see docs/ENHANCED_SYSTEM_GUIDE.md

SUPPORT:
--------
For issues or questions, refer to the documentation in the docs/ folder.
EOF

echo "   ✓ Distribution README created"

# Create version info
echo ""
echo "Creating version info..."
cat > "$BUILD_DIR/VERSION.txt" << EOF
Sermon Index System
Version: 2.0.0
Build Date: $(date +"%Y-%m-%d %H:%M:%S")
Python Version: $(python --version)
PyInstaller Version: $(pyinstaller --version)

Features:
- Enhanced sermon indexing with series support
- Preached metadata extraction (date/location)
- SQLite and JSON backend support
- Web-based search interface
- REST API server
- Full-text search capabilities

Components:
- Enhanced Sermon Indexer
- API Server (Flask)
- SQLite/JSON Converters
- Web Applications
- MCP Integration (requires separate setup)
EOF

echo "   ✓ Version info created"

# Create run scripts
echo ""
echo "Creating helper scripts..."

# Windows batch file
cat > "$BUILD_DIR/run_indexer.bat" << 'EOF'
@echo off
echo Sermon Index System - Indexer
echo ==============================
echo.

if "%ANTHROPIC_API_KEY%"=="" (
    echo ERROR: ANTHROPIC_API_KEY environment variable not set
    echo Please set your API key: set ANTHROPIC_API_KEY=your_key_here
    pause
    exit /b 1
)

if "%1"=="" (
    echo Usage: run_indexer.bat "C:\path\to\sermons"
    echo.
    echo Example: run_indexer.bat "C:\Users\Pastor\Documents\Sermons"
    pause
    exit /b 1
)

sermon-indexer.exe "%1"
pause
EOF

# Unix shell script
cat > "$BUILD_DIR/run_indexer.sh" << 'EOF'
#!/bin/bash

echo "Sermon Index System - Indexer"
echo "=============================="
echo ""

if [ -z "$ANTHROPIC_API_KEY" ]; then
    echo "ERROR: ANTHROPIC_API_KEY environment variable not set"
    echo "Please set your API key: export ANTHROPIC_API_KEY=your_key_here"
    exit 1
fi

if [ -z "$1" ]; then
    echo "Usage: ./run_indexer.sh /path/to/sermons"
    echo ""
    echo "Example: ./run_indexer.sh ~/Documents/Sermons"
    exit 1
fi

./sermon-indexer "$1"
EOF
chmod +x "$BUILD_DIR/run_indexer.sh"

# API server scripts
cat > "$BUILD_DIR/run_api_server.bat" << 'EOF'
@echo off
echo Sermon API Server
echo ==================
echo.
echo Starting server at http://127.0.0.1:5000
echo Press Ctrl+C to stop
echo.

sermon-api-server.exe --database sermon_index.db
pause
EOF

cat > "$BUILD_DIR/run_api_server.sh" << 'EOF'
#!/bin/bash

echo "Sermon API Server"
echo "=================="
echo ""
echo "Starting server at http://127.0.0.1:5000"
echo "Press Ctrl+C to stop"
echo ""

./sermon-api-server --database sermon_index.db
EOF
chmod +x "$BUILD_DIR/run_api_server.sh"

echo "   ✓ Helper scripts created"

# Clean up build artifacts
echo ""
echo "Cleaning up build artifacts..."
rm -rf build/
rm -rf __pycache__/
rm -f *.pyc

# Summary
echo ""
echo "========================================="
echo "BUILD COMPLETE!"
echo "========================================="
echo ""
echo "Distribution package created in: $BUILD_DIR/"
echo ""
echo "Contents:"
ls -lh "$BUILD_DIR/" | grep -v "^total" | awk '{print "  " $9 " (" $5 ")"}'
echo ""
echo "Next steps:"
echo "1. Test the executables in $BUILD_DIR/"
echo "2. Create installer or ZIP for distribution"
echo "3. Share with users along with Pandoc installation instructions"
echo ""
echo "To create a ZIP archive:"
echo "  zip -r sermon-index-system.zip $BUILD_DIR/"
echo ""
