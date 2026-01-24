# PyInstaller Deployment Guide

Complete guide for packaging the Sermon Index System as standalone executables.

---

## Overview

PyInstaller converts Python applications into standalone executables that can run on systems without Python installed. This guide covers building, testing, and distributing the Sermon Index System.

---

## Prerequisites

### 1. Install PyInstaller

```bash
pip install pyinstaller
```

### 2. Install Dependencies

```bash
pip install anthropic flask flask-cors
```

### 3. System Requirements

**Required on build machine:**
- Python 3.8+
- PyInstaller
- All Python dependencies
- Pandoc (for testing)

**Required on target machines:**
- Pandoc (must be installed separately)
- No Python required!

---

## Quick Build

### Automated Build (Recommended)

**Windows:**
```bash
build_all.bat
```

**Mac/Linux:**
```bash
chmod +x build_all.sh
./build_all.sh
```

This creates `dist_sermon_system/` with all executables and files.

---

## Manual Build Steps

### Option 1: Using Spec Files (Recommended)

```bash
# Build indexer
pyinstaller sermon_indexer.spec --clean --noconfirm

# Build API server
pyinstaller sermon_api_server.spec --clean --noconfirm

# Build converters
pyinstaller --onefile --name sqlite-to-json-exporter sqlite_to_json_exporter.py
pyinstaller --onefile --name json-to-sqlite-converter json_to_sqlite_converter.py
```

### Option 2: Command Line (Simple)

```bash
# Single file executable (simpler, larger)
pyinstaller --onefile enhanced_sermon_indexer.py --name sermon-indexer

# One directory bundle (smaller, multiple files)
pyinstaller --onedir enhanced_sermon_indexer.py --name sermon-indexer
```

### Build Output

Executables are created in:
- `dist/sermon-indexer` (or `.exe` on Windows)
- `dist/sermon-api-server` (or `.exe`)
- `dist/sqlite-to-json-exporter` (or `.exe`)
- `dist/json-to-sqlite-converter` (or `.exe`)

---

## Spec File Customization

### Basic Spec File Structure

```python
# sermon_indexer.spec
a = Analysis(
    ['enhanced_sermon_indexer.py'],  # Main script
    pathex=[],                        # Additional paths
    binaries=[],                      # Binary dependencies
    datas=[],                         # Data files to include
    hiddenimports=[                   # Modules PyInstaller might miss
        'anthropic',
        'sqlite3',
    ],
    excludes=[                        # Modules to exclude
        'matplotlib',
        'pandas',
        'numpy',
    ],
)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.zipfiles,
    a.datas,
    name='sermon-indexer',           # Output name
    console=True,                     # Show console window
    icon='icon.ico',                  # Application icon (optional)
)
```

### Adding an Icon

```python
# Download or create an .ico file (Windows) or .icns (Mac)
exe = EXE(
    ...
    icon='path/to/icon.ico',
)
```

### Including Data Files

```python
datas = [
    ('templates/', 'templates/'),    # Include folder
    ('config.json', '.'),             # Include file
]
```

### Reducing Size

```python
excludes = [
    'matplotlib',
    'pandas',
    'numpy',
    'PIL',
    'tkinter',
    'PyQt5',
    'test',
    'unittest',
]
```

---

## Platform-Specific Builds

### Windows

```bash
# Build on Windows for Windows
pyinstaller sermon_indexer.spec

# Creates: dist/sermon-indexer.exe
```

**Tested on:**
- Windows 10, 11
- Windows Server 2019+

### macOS

```bash
# Build on Mac for Mac
pyinstaller sermon_indexer.spec

# Creates: dist/sermon-indexer
```

**Important:** Code signing may be required for distribution:
```bash
codesign --deep --force --verify --verbose --sign "Developer ID" dist/sermon-indexer
```

### Linux

```bash
# Build on Linux for Linux
pyinstaller sermon_indexer.spec

# Creates: dist/sermon-indexer
```

**Note:** Must build on same architecture (x86_64, ARM, etc.)

---

## Cross-Platform Considerations

### Cannot Cross-Compile

PyInstaller creates executables for the platform it runs on:
- Build on Windows → Windows `.exe`
- Build on Mac → macOS executable
- Build on Linux → Linux executable

### Multi-Platform Distribution

**Option 1: Build on Each Platform**
- Use VMs or cloud instances
- GitHub Actions for automated builds
- Separate distributables for each OS

**Option 2: Use CI/CD**
```yaml
# .github/workflows/build.yml
name: Build Executables
on: [push]
jobs:
  build-windows:
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v2
      - run: pip install pyinstaller anthropic
      - run: pyinstaller sermon_indexer.spec
      - uses: actions/upload-artifact@v2
        with:
          name: windows-executable
          path: dist/sermon-indexer.exe
  
  build-mac:
    runs-on: macos-latest
    # Similar steps...
  
  build-linux:
    runs-on: ubuntu-latest
    # Similar steps...
```

---

## Testing the Build

### Before Distribution

1. **Test on clean system** (without Python)
2. **Verify all features work:**
   ```bash
   # Test indexer
   ./sermon-indexer --help
   ./sermon-indexer /path/to/test/sermons
   
   # Test API server
   ./sermon-api-server --help
   ./sermon-api-server --database test.db
   
   # Test converters
   ./sqlite-to-json-exporter test.db
   ./json-to-sqlite-converter test.json
   ```

3. **Check file sizes:**
   ```bash
   ls -lh dist/
   # Typical sizes:
   # sermon-indexer: 40-60 MB
   # sermon-api-server: 45-70 MB
   ```

4. **Test with real data:**
   - Index actual sermons
   - Run searches
   - Export/import data
   - Verify web interface

### Common Issues

**"Module not found" errors:**
```python
# Add to hiddenimports in spec file
hiddenimports = [
    'anthropic.types',
    'missing_module',
]
```

**Large file size:**
```python
# Exclude unnecessary modules
excludes = ['matplotlib', 'pandas', 'numpy']
```

**Slow startup:**
```python
# Use --onedir instead of --onefile
pyinstaller --onedir script.py
```

---

## Creating Installers

### Windows Installer (Inno Setup)

1. **Install Inno Setup**
   - Download from: https://jrsoftware.org/isinfo.php

2. **Create installer script:**
```iss
; sermon_installer.iss
[Setup]
AppName=Sermon Index System
AppVersion=2.0
DefaultDirName={pf}\SermonIndex
DefaultGroupName=Sermon Index
OutputDir=installers
OutputBaseFilename=sermon-index-setup

[Files]
Source: "dist_sermon_system\*"; DestDir: "{app}"; Flags: recursesubdirs

[Icons]
Name: "{group}\Sermon Indexer"; Filename: "{app}\sermon-indexer.exe"
Name: "{group}\API Server"; Filename: "{app}\sermon-api-server.exe"

[Run]
Filename: "https://pandoc.org/installing.html"; Description: "Install Pandoc (Required)"; Flags: shellexec postinstall skipifsilent
```

3. **Compile:**
   ```bash
   iscc sermon_installer.iss
   ```

### macOS DMG

```bash
# Create DMG with executable
hdiutil create -volname "SermonIndex" -srcfolder dist_sermon_system -ov -format UDZO sermon-index.dmg
```

### Linux Package

**DEB package (Debian/Ubuntu):**
```bash
# Use fpm (Effing Package Management)
gem install fpm

fpm -s dir -t deb -n sermon-index -v 2.0 \
    --prefix /opt/sermon-index \
    dist_sermon_system=/
```

**RPM package (RedHat/CentOS):**
```bash
fpm -s dir -t rpm -n sermon-index -v 2.0 \
    --prefix /opt/sermon-index \
    dist_sermon_system=/
```

---

## Distribution Package Structure

### Recommended Layout

```
sermon-index-system-v2.0/
├── sermon-indexer(.exe)
├── sermon-api-server(.exe)
├── sqlite-to-json-exporter(.exe)
├── json-to-sqlite-converter(.exe)
├── run_indexer.bat / .sh
├── run_api_server.bat / .sh
├── sermon_index_app.html
├── sermon_index_app_sqlite.html
├── sermon_system_showcase.html
├── sample_sermon_index.json
├── README.txt
├── VERSION.txt
└── docs/
    ├── ENHANCED_SYSTEM_GUIDE.md
    ├── QUICKSTART.md
    ├── SQLITE_MIGRATION_GUIDE.md
    └── SQLITE_WEB_SETUP.md
```

### Create ZIP Archive

```bash
# Windows
powershell Compress-Archive -Path dist_sermon_system -DestinationPath sermon-index-v2.0.zip

# Mac/Linux
zip -r sermon-index-v2.0.zip dist_sermon_system/
```

---

## Size Optimization

### Reduce Executable Size

1. **Use UPX compression:**
   ```bash
   # Install UPX: https://upx.github.io/
   pyinstaller --onefile --upx-dir /path/to/upx script.py
   ```

2. **Exclude test/debug modules:**
   ```python
   excludes = ['test', 'unittest', 'pdb', 'doctest']
   ```

3. **Use --onedir for smaller individual files:**
   ```bash
   pyinstaller --onedir script.py
   # Creates folder with many small files vs one large file
   ```

4. **Strip binaries (Linux/Mac):**
   ```bash
   strip dist/sermon-indexer
   ```

### Typical Sizes

| Component | --onefile | --onedir |
|-----------|-----------|----------|
| sermon-indexer | 50 MB | 35 MB + libs |
| sermon-api-server | 60 MB | 40 MB + libs |
| Converters | 40 MB each | 30 MB + libs |

---

## Deployment Checklist

- [ ] Build on target platforms (Windows, Mac, Linux)
- [ ] Test on clean systems (no Python)
- [ ] Verify Pandoc requirement is documented
- [ ] Create helper scripts (run_indexer, run_api_server)
- [ ] Include all documentation
- [ ] Add sample data
- [ ] Create README with setup instructions
- [ ] Package into ZIP or installer
- [ ] Test installation process
- [ ] Write release notes
- [ ] Upload to distribution platform

---

## Distribution Platforms

### GitHub Releases

```bash
# Create release with executables as assets
gh release create v2.0 \
  dist_sermon_system/sermon-indexer.exe \
  dist_sermon_system/sermon-api-server.exe \
  --title "Sermon Index System v2.0" \
  --notes "See CHANGELOG.md"
```

### Cloud Storage

- Google Drive
- Dropbox
- OneDrive
- Amazon S3

### Self-Hosted

```bash
# Serve via simple HTTP server
cd dist_sermon_system
python -m http.server 8000
# Download from: http://yourserver:8000/
```

---

## Updates & Versioning

### Version Info in Executable

```python
# Add to spec file
version_info = {
    'version': (2, 0, 0, 0),
    'company_name': 'Your Ministry',
    'file_description': 'Sermon Index System',
    'internal_name': 'sermon-indexer',
    'product_name': 'Sermon Index',
}

exe = EXE(
    ...
    version='version_info.txt',  # File created from above
)
```

### Auto-Update Mechanism

Consider implementing:
1. Version check on startup
2. Download notification
3. Automatic or manual update download

---

## Security Considerations

### Code Signing

**Windows:**
```bash
signtool sign /f certificate.pfx /p password /t http://timestamp.digicert.com dist/sermon-indexer.exe
```

**macOS:**
```bash
codesign --deep --force --verify --verbose \
  --sign "Developer ID Application: Your Name" \
  dist/sermon-indexer
```

### Antivirus False Positives

- Submit to antivirus vendors for whitelisting
- Use code signing to improve trust
- Document known false positives

---

## Troubleshooting

### Build Failures

**Missing modules:**
```bash
# Add to spec hiddenimports
hiddenimports = ['module_name']
```

**Import errors at runtime:**
```python
# Use --debug flag to see what's missing
pyinstaller --debug all script.py
```

**DLL not found (Windows):**
```bash
# Include DLL in binaries
binaries = [('path/to/lib.dll', '.')]
```

### Runtime Issues

**Slow startup:**
- Use `--onedir` instead of `--onefile`
- Exclude unnecessary modules

**Large memory usage:**
- Profile with `--debug imports`
- Exclude heavy libraries

**File not found errors:**
```python
# Use correct path for bundled files
import sys
if getattr(sys, 'frozen', False):
    base_path = sys._MEIPASS
else:
    base_path = os.path.dirname(__file__)

file_path = os.path.join(base_path, 'data', 'file.txt')
```

---

## Support & Maintenance

### User Support

Document:
1. System requirements (Pandoc!)
2. Installation steps
3. Common issues
4. How to get help

### Maintaining Builds

```bash
# Regular rebuild schedule
# - After Python dependency updates
# - After bug fixes
# - For new features
# - Security patches
```

---

## Summary

**Quick deployment:**
```bash
# 1. Build
./build_all.sh  # or build_all.bat

# 2. Test
cd dist_sermon_system
./sermon-indexer --help

# 3. Package
zip -r sermon-index-v2.0.zip dist_sermon_system/

# 4. Distribute
# Upload to GitHub Releases, website, etc.
```

**Key points:**
- ✅ One executable per platform (no cross-compilation)
- ✅ Pandoc must be installed separately
- ✅ Test thoroughly on clean systems
- ✅ Include comprehensive documentation
- ✅ Consider code signing for trust
- ✅ Provide helper scripts for ease of use
