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
1. Build the renderer (`npm run build:renderer`: Vite compiles `src/renderer` into `renderer-dist/`)
2. Build the Electron app
3. Package everything into an installer

Run `npm run setup-python` first if `python-embedded/` doesn't exist yet (see above).

The installer will be created in the `dist/` directory.

## Output

- **Installer Location:** `dist/Sermon Index System Setup X.X.X.exe`
- **Size:** Approximately 180-220 MB (includes bundled Python + dependencies)
- **Installation:** Users can install without having Python on their system

## Building for macOS (Apple Silicon)

The macOS installer must be built on a Mac (Apple Silicon). It produces an arm64 `.dmg`.

### Prerequisites

- Node.js and npm (e.g. from https://nodejs.org/)
- Xcode Command Line Tools: `xcode-select --install` (provides `codesign`)
- Internet connection (for downloading Python)

### Build

```bash
cd src/Application/App/electron
npm install
npm run build:mac
```

This will:
1. Run `setup-python-mac.sh`, which downloads a standalone CPython 3.13 build for arm64
   ([python-build-standalone](https://github.com/astral-sh/python-build-standalone)) into
   `python-embedded/` and installs `../../requirements.txt` into it
2. Build the renderer (`npm run build:renderer`: Vite compiles `src/renderer` into `renderer-dist/`)
3. Build the Electron app for arm64
4. Sign the app (see below) and package it into a DMG

**Installer Location:** `dist/Preach It-X.X.X-arm64.dmg`

To update the bundled Python version, change `PYTHON_VERSION` and `PBS_RELEASE` in
`setup-python-mac.sh` to match a release asset named
`cpython-<version>+<release>-aarch64-apple-darwin-install_only_stripped.tar.gz`.

### Code Signing

- **Without an Apple Developer ID** (default): `build/afterSign-mac.js` ad-hoc signs the app,
  which Apple Silicon requires for the app to launch. The app runs fine on the Mac that built it.
  On other Macs, Gatekeeper will block it the first time. To open it, go to **System Settings →
  Privacy & Security → Open Anyway**. If macOS says the app "is damaged", run:
  ```bash
  xattr -cr "/Applications/Preach It.app"
  ```
- **With an Apple Developer ID**: if a "Developer ID Application" certificate is in your keychain
  (or `CSC_LINK`/`CSC_KEY_PASSWORD` are set), electron-builder signs the app with it using hardened
  runtime and `build/entitlements.mac.plist`. For distribution without Gatekeeper warnings, the app
  also needs notarization. Add `"notarize": true` under `build.mac` in `package.json` and set the
  `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` environment variables before building.

## Native module: better-sqlite3

The app reads the database with [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3), a
native Node module (`better_sqlite3.node`). Version 13 is a Node-API module that ships prebuilt
binaries for Windows, macOS and Linux (x64 and arm64) inside the npm package, so normally nothing is
compiled and the same binary works with any Electron version.

- `npm install` runs `electron-builder install-app-deps` (the `postinstall` script), which rebuilds
  native modules for the installed Electron when needed. With a prebuilt binary available this is
  a no-op that takes a couple of seconds.
- `electron-builder` repeats that step when packaging (`npmRebuild`) and unpacks the `.node` file
  out of the asar archive (`asarUnpack`) into `resources/app.asar.unpacked/`, because native modules
  can't be loaded from inside an asar.
- Each installer only carries its own platform's binary (`files` filters in `package.json`).

### Windows build

- Build the Windows x64 installer **on Windows** (x64). The bundled-Python setup is Windows-only, and
  native modules should be prepared on the platform they ship for.
- Run `npm install` in `src\Application\App\electron` first; it triggers the native-module step above.
- A compiler is needed only if no prebuilt binary matches (an unusual architecture, or after
  upgrading `better-sqlite3` to a version without one). Then install
  [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with the
  "Desktop development with C++" workload, plus Python 3, and run `npm install` again.
- To check the result, confirm `resources\app.asar.unpacked\node_modules\better-sqlite3\prebuilds\win32-x64.node`
  (or `...\build\Release\better_sqlite3.node` if it was compiled) exists in the installed app.

## Development Mode

For development without bundled Python:

```powershell
npm run dev          # new UI from the Vite dev server (hot reload), with DevTools
npm run dev:legacy   # the original UI, with DevTools
npm start            # builds the renderer, then runs without DevTools
```

Development mode uses your system Python installation and doesn't require the bundled Python.
`renderer-dist/` is generated and git-ignored; every build script rebuilds it. Electron's
`--new-ui` / `--legacy-ui` arguments override the interface saved in Settings.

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
