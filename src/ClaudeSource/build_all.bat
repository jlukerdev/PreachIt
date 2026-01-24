@echo off
REM Build Script for Sermon Index System (Windows)

echo =========================================
echo Sermon Index System - Build Script
echo =========================================
echo.

REM Check if PyInstaller is installed
pyinstaller --version >nul 2>&1
if errorlevel 1 (
    echo Error: PyInstaller is not installed
    echo Install with: pip install pyinstaller
    pause
    exit /b 1
)

REM Check if pandoc is installed
pandoc --version >nul 2>&1
if errorlevel 1 (
    echo Warning: Pandoc is not installed
    echo The executables will require pandoc on target systems
    echo Download from: https://pandoc.org/installing.html
    echo.
)

REM Create build directory
set BUILD_DIR=dist_sermon_system
if not exist "%BUILD_DIR%" mkdir "%BUILD_DIR%"

echo Building components...
echo.

REM Build 1: Enhanced Sermon Indexer
echo 1. Building Enhanced Sermon Indexer...
pyinstaller sermon_indexer.spec --clean --noconfirm
if exist "dist\sermon-indexer.exe" (
    copy "dist\sermon-indexer.exe" "%BUILD_DIR%\"
    echo    Done: sermon-indexer.exe
)

REM Build 2: API Server
echo 2. Building Sermon API Server...
pyinstaller sermon_api_server.spec --clean --noconfirm
if exist "dist\sermon-api-server.exe" (
    copy "dist\sermon-api-server.exe" "%BUILD_DIR%\"
    echo    Done: sermon-api-server.exe
)

REM Build 3: SQLite to JSON Exporter
echo 3. Building SQLite to JSON Exporter...
pyinstaller --onefile --name sqlite-to-json-exporter sqlite_to_json_exporter.py --clean --noconfirm
if exist "dist\sqlite-to-json-exporter.exe" (
    copy "dist\sqlite-to-json-exporter.exe" "%BUILD_DIR%\"
    echo    Done: sqlite-to-json-exporter.exe
)

REM Build 4: JSON to SQLite Converter
echo 4. Building JSON to SQLite Converter...
pyinstaller --onefile --name json-to-sqlite-converter json_to_sqlite_converter.py --clean --noconfirm
if exist "dist\json-to-sqlite-converter.exe" (
    copy "dist\json-to-sqlite-converter.exe" "%BUILD_DIR%\"
    echo    Done: json-to-sqlite-converter.exe
)

REM Copy web files
echo.
echo Copying web application files...
copy sermon_index_app.html "%BUILD_DIR%\"
copy sermon_index_app_sqlite.html "%BUILD_DIR%\"
copy sermon_system_showcase.html "%BUILD_DIR%\"
echo    Web files copied

REM Copy documentation
echo.
echo Copying documentation...
if not exist "%BUILD_DIR%\docs" mkdir "%BUILD_DIR%\docs"
copy README.md "%BUILD_DIR%\docs\" 2>nul
copy QUICKSTART.md "%BUILD_DIR%\docs\" 2>nul
copy ENHANCED_SYSTEM_GUIDE.md "%BUILD_DIR%\docs\" 2>nul
copy SQLITE_MIGRATION_GUIDE.md "%BUILD_DIR%\docs\" 2>nul
copy SQLITE_WEB_SETUP.md "%BUILD_DIR%\docs\" 2>nul
echo    Documentation copied

REM Copy sample data
echo.
echo Copying sample data...
copy sample_sermon_index.json "%BUILD_DIR%\" 2>nul
echo    Sample data copied

REM Create README
echo.
echo Creating distribution README...
(
echo SERMON INDEX SYSTEM - DISTRIBUTION PACKAGE
echo ==========================================
echo.
echo This package contains pre-built executables for the Sermon Index System.
echo.
echo CONTENTS:
echo ---------
echo Executables:
echo   - sermon-indexer.exe           : Index sermon documents
echo   - sermon-api-server.exe        : Run API server for web interface
echo   - sqlite-to-json-exporter.exe  : Export SQLite database to JSON
echo   - json-to-sqlite-converter.exe : Convert JSON to SQLite database
echo.
echo Web Applications:
echo   - sermon_index_app.html          : Main web interface
echo   - sermon_index_app_sqlite.html   : Web interface with API support
echo   - sermon_system_showcase.html    : System documentation
echo.
echo Documentation:
echo   - docs\                          : All guides and documentation
echo.
echo REQUIREMENTS:
echo -------------
echo 1. Pandoc must be installed
echo    Download from: https://pandoc.org/installing.html
echo.
echo 2. Set ANTHROPIC_API_KEY environment variable
echo    set ANTHROPIC_API_KEY=your_key_here
echo.
echo QUICK START:
echo -----------
echo 1. Install Pandoc
echo 2. Set API key: set ANTHROPIC_API_KEY=your_key_here
echo 3. Run: sermon-indexer.exe C:\path\to\sermons
echo 4. Open: sermon_index_app.html
echo.
echo See docs\ENHANCED_SYSTEM_GUIDE.md for detailed instructions.
) > "%BUILD_DIR%\README.txt"

echo    README created

REM Create helper scripts
echo.
echo Creating helper scripts...
(
echo @echo off
echo echo Sermon Index System - Indexer
echo echo ==============================
echo echo.
echo.
echo if "%%ANTHROPIC_API_KEY%%"=="" ^(
echo     echo ERROR: ANTHROPIC_API_KEY not set
echo     echo Set with: set ANTHROPIC_API_KEY=your_key_here
echo     pause
echo     exit /b 1
echo ^)
echo.
echo if "%%1"=="" ^(
echo     echo Usage: run_indexer.bat "C:\path\to\sermons"
echo     pause
echo     exit /b 1
echo ^)
echo.
echo sermon-indexer.exe "%%1"
echo pause
) > "%BUILD_DIR%\run_indexer.bat"

(
echo @echo off
echo echo Sermon API Server
echo echo ==================
echo echo.
echo echo Starting server at http://127.0.0.1:5000
echo echo Press Ctrl+C to stop
echo echo.
echo.
echo sermon-api-server.exe --database sermon_index.db
echo pause
) > "%BUILD_DIR%\run_api_server.bat"

echo    Helper scripts created

REM Clean up
echo.
echo Cleaning up build artifacts...
if exist build rmdir /s /q build
if exist __pycache__ rmdir /s /q __pycache__
del *.pyc 2>nul

echo.
echo =========================================
echo BUILD COMPLETE!
echo =========================================
echo.
echo Distribution package created in: %BUILD_DIR%\
echo.
dir /b "%BUILD_DIR%"
echo.
echo Next steps:
echo 1. Test the executables
echo 2. Create ZIP or installer for distribution
echo 3. Share with Pandoc installation instructions
echo.
pause
