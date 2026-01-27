# Building Sermon Index System with Bundled Python

This guide explains how to build the Sermon Index System desktop application with an embedded Python distribution.

## Prerequisites

- Node.js and npm installed
- PowerShell (Windows)
- Internet connection (for downloading Python)

## Build Steps

### 1. Navigate to the Electron Directory

```powershell
cd src\Application\App\electron
```

### 2. Install Node Dependencies

```powershell
npm install
```

### 3. Set Up Bundled Python (Automatic)

The Python setup will run automatically when you build, but you can also run it manually:

```powershell
npm run setup-python
```

This script will:
- Download Python embedded distribution (~25 MB)
- Extract it to `python-embedded/` directory
- Install pip
- Install required packages from `../../requirements.txt`:
  - anthropic
  - python-docx
  - Flask
  - flask-cors
  - dotenv
- Copy Python scripts to the embedded directory

**Note:** The `python-embedded/` directory is ignored by git and will be recreated on each build.

### 4. Build the Application

#### <span style="color:tomato">*** To eliminate symbolic-linking errors, enable the Windows 11 Developer Mode! ***</span>

Clear the Electron build cache if needed
```powershell
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\electron-builder\Cache"
```

```powershell
npm run build:win
```

This will:
1. Run the Python setup (prebuild step)
2. Build the Electron app
3. Package everything into an installer

The installer will be created in the `dist/` directory.

## Output

- **Installer Location:** `dist/Sermon Index System Setup X.X.X.exe`
- **Size:** Approximately 180-220 MB (includes bundled Python + dependencies)
- **Installation:** Users can install without having Python on their system

## Development Mode

For development without bundled Python:

```powershell
npm start
# or with dev tools
npm run dev
```

Development mode uses your system Python installation and doesn't require the bundled Python.

## Troubleshooting

### Build Fails - Python Setup Error

If the Python setup fails:

1. Check internet connection
2. Manually run: `npm run setup-python`
3. Check the `python-embedded/` directory was created
4. Verify Python executable exists at `python-embedded/python.exe`

### App Crashes - Missing Python

If the app crashes looking for Python:

1. Verify `python-embedded/` exists in the electron directory
2. Rebuild: `npm run build:win`
3. Check that `extraResources` in package.json includes `python-embedded`

### Missing Python Packages

If the app reports missing packages:

1. Check `../../requirements.txt` exists
2. Manually install packages:
   ```powershell
   .\python-embedded\python.exe -m pip install <package-name>
   ```
3. Rebuild the app


### Other build errors


## File Structure After Setup

```
electron/
├── python-embedded/           # Bundled Python (ignored by git)
│   ├── python.exe
│   ├── python311.dll
│   ├── Lib/
│   ├── Scripts/
│   │   └── pip.exe
│   └── scripts/               # Your Python scripts
│       ├── sermon_indexer.py
├── src/
├── package.json
├── setup-python.ps1
└── BUILD_INSTRUCTIONS.md
```

## Distribution Notes

- The built installer is **fully standalone**
- Users **do not need** Python installed
- All dependencies are bundled
- Installer size: ~200 MB
- Installed size: ~250-300 MB

## Cleanup

To clean up build artifacts:

```powershell
# Remove build outputs
Remove-Item -Recurse -Force dist, python-embedded

# Clean and rebuild
npm run setup-python
npm run build:win
```
