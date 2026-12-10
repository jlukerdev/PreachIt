# Building Preach It

How to package the desktop app with an embedded Python, so the people who install it don't need Python themselves. The indexer (`src/Application/Indexer`) runs on that bundled Python in a packaged build. In development it runs on the repo's `.venv`, or on the system Python when there is no `.venv`.

All commands run from `src/Application/App/electron`.

## What the scripts do

| Script | Bundles Python? | Builds the interface? | Produces |
|---|---|---|---|
| `npm run build:mac` | Yes (`setup-python-mac.sh`) | Yes | `dist/Preach It-<version>-arm64.dmg` |
| `npm run build:win` | **No**: uses `python-embedded/` as it is | Yes | `dist/Preach It Setup <version>.exe` |
| `npm run build` | Yes: npm runs `prebuild` first (`setup-python.ps1`, Windows only) | Yes (in `prebuild`) | the installer for this platform |
| `npm run pack` | No | Yes | an unpacked app in `dist/`, no installer |
| `npm run setup-python` | Windows: downloads Python into `python-embedded/` | No | |
| `npm run setup-python:mac` | macOS: downloads Python into `python-embedded/` | No | |

"Builds the interface" means `npm run build:renderer`: Vite compiles `src/renderer` into `renderer-dist/`, which is git-ignored and packaged.

The Python setup scripts also copy the indexer into `python-embedded/scripts/`: every `*.py`, plus the `migrations/` and `data/` folders. Re-run them whenever the indexer changes, or a Windows build ships the old indexer. `build:mac` and `build` re-run them every time; `build:win` and `pack` don't.

## Building for Windows (x64)

Build the Windows installer on Windows (x64). The bundled-Python setup is Windows-only, and native modules should be prepared on the platform they ship for.

### Prerequisites

- Node.js and npm
- PowerShell
- An internet connection (to download Python)
- Windows 11 **Developer Mode** turned on, which avoids symbolic-link errors from electron-builder

### Build

```powershell
cd src\Application\App\electron
npm install
npm run setup-python
npm run build:win
```

Or run `npm run build`, which does the Python setup and the interface itself (`prebuild`), then builds the installer.

`npm run setup-python` (`setup-python.ps1`):
- downloads the Python 3.13 embeddable distribution (about 25 MB) into `python-embedded/`, replacing any earlier one;
- enables `site-packages` and installs pip;
- installs `../../requirements.txt` (anthropic, python-docx, and a few packages left from older prototypes);
- copies the indexer into `python-embedded/scripts/`.

The installer is written to `dist/Preach It Setup <version>.exe`, about 180–220 MB with Python and its packages.

If a build fails with cache errors, clear the electron-builder cache and build again:
```powershell
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\electron-builder\Cache"
```

## Building for macOS (Apple Silicon)

The macOS installer must be built on an Apple Silicon Mac. It produces an arm64 `.dmg`.

### Prerequisites

- Node.js and npm (e.g. from https://nodejs.org/)
- Xcode Command Line Tools: `xcode-select --install` (provides `codesign`)
- An internet connection (to download Python)

### Build

```bash
cd src/Application/App/electron
npm install
npm run build:mac
```

This will:
1. Run `setup-python-mac.sh`. It downloads a standalone CPython 3.13 build for arm64
   ([python-build-standalone](https://github.com/astral-sh/python-build-standalone)) into
   `python-embedded/`, installs `../../requirements.txt` into it and copies the indexer.
2. Build the interface into `renderer-dist/`.
3. Build the Electron app for arm64.
4. Sign the app (see below) and package it into a DMG.

**Installer location:** `dist/Preach It-<version>-arm64.dmg`

To update the bundled Python version, change `PYTHON_VERSION` and `PBS_RELEASE` in
`setup-python-mac.sh` to match a release asset named
`cpython-<version>+<release>-aarch64-apple-darwin-install_only_stripped.tar.gz`.

### Code signing

- **Without an Apple Developer ID** (the default): `build/afterSign-mac.js` ad-hoc signs the app,
  which Apple Silicon requires before an app will launch. The app runs fine on the Mac that built it.
  On other Macs, Gatekeeper blocks it the first time. To open it, go to **System Settings →
  Privacy & Security → Open Anyway**. If macOS says the app "is damaged", run:
  ```bash
  xattr -cr "/Applications/Preach It.app"
  ```
  macOS may also ask again for access to the "Safe Storage" Keychain item (where the API key is
  encrypted) after you install a new build, because the signature changes each time.
- **With an Apple Developer ID**: if a "Developer ID Application" certificate is in your keychain
  (or `CSC_LINK`/`CSC_KEY_PASSWORD` are set), electron-builder signs the app with it, using the
  hardened runtime and `build/entitlements.mac.plist`. To distribute without Gatekeeper warnings,
  the app also needs notarization: add `"notarize": true` under `build.mac` in `package.json` and
  set the `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` environment variables before building.

## Releases (GitHub Actions)

Two long-lived branches: `main` is the mainline development branch and `release` carries released versions. `.github/workflows/ci.yml` runs the whole test suite (`npm test`, on Ubuntu) on every pull request and every push to `main` or `release`. A push to either branch that changes something under `src/` then builds the macOS arm64 `.dmg` and the Windows x64 installer (on GitHub's macOS and Windows runners, each with its bundled Python) and publishes them as a GitHub release. A push that touches nothing under `src/` (docs, tests, the workflow itself) only runs the tests. Creating the release creates the tag on that commit.

- **`main` publishes prereleases.** Every push that changes `src/` builds `v<version>-pre.<run number>` (for example `v2.6.0-pre.42`), marked as a prerelease on GitHub, where `<version>` is the `version` in `package.json`. The installers carry that version too. Nothing needs bumping: use these to try what is on `main`. Only the newest five prereleases are kept: each one published deletes the older ones and their tags.
- **`release` publishes releases.** A push whose `package.json` `version` has no `v<version>` release yet builds and publishes release `v<version>`. A push that leaves the version unchanged only runs the tests. The notes are generated from the pull requests merged since the last full release (prereleases don't count).

To release: bump `version` in `package.json` on `main` (in a pull request or a commit), then merge `main` into `release` (a pull request from `main` to `release`, or `git push origin main:release` when `release` is an ancestor of `main`). A failing test or build publishes nothing; fix it and push again (or re-run the workflow from the Actions tab).

Both branches are protected by repository rulesets (`protect-main`, `protect-release`): neither can be deleted or force-pushed. Fast-forward pushes, such as `git push origin main:release`, are allowed.

The builds are not signed with a certificate: the macOS app is ad-hoc signed (`build/afterSign-mac.js`), so a downloaded `.dmg` still needs the Gatekeeper workaround, and Windows SmartScreen warns about the installer.

## Native module: better-sqlite3

The app reads the database with [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3), a
native Node module (`better_sqlite3.node`). Version 13 is a Node-API module. The npm package ships
prebuilt binaries for Windows, macOS and Linux (x64 and arm64), so normally nothing is compiled and
the same binary works with any Electron version.

- `npm install` runs `electron-builder install-app-deps` (the `postinstall` script), which rebuilds
  native modules for the installed Electron when needed. With a prebuilt binary available, this does
  nothing and takes a couple of seconds.
- `electron-builder` repeats that step when packaging (`npmRebuild`). It also unpacks the `.node` file
  from the asar archive (`asarUnpack`) into `resources/app.asar.unpacked/`, because native modules
  can't be loaded from inside an asar.
- Each installer carries only its own platform's binary (the `files` filters in `package.json`).
- On Windows, a compiler is needed only when no prebuilt binary matches, for example on an unusual
  architecture or after upgrading `better-sqlite3` to a version without one. Then install
  [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with the
  "Desktop development with C++" workload, plus Python 3, and run `npm install` again. To check the
  result, confirm that the installed app has
  `resources\app.asar.unpacked\node_modules\better-sqlite3\prebuilds\win32-x64.node` (or
  `...\build\Release\better_sqlite3.node` if it was compiled).

## Development

Development needs no bundled Python:

```bash
npm run dev          # the interface from the Vite dev server (hot reload), with DevTools
npm start            # builds the interface, then runs without DevTools
npm test             # node, vitest, svelte-check and pytest
```

The indexer runs on the repo's `.venv` Python if there is one, else on the system `python3`/`python`.
`renderer-dist/` is generated; every build script rebuilds it. A checkout where it was never built
can't start with `electron .`: run `npm run build:renderer` or `npm run dev`.

To run against a copy of a library instead of your own, point `PREACHIT_CONFIG_DIR` at a folder
holding a test `config.json`; it replaces `~/.sermon-index`.

## Troubleshooting

### The Python setup fails

1. Check the internet connection.
2. Run `npm run setup-python` (or `npm run setup-python:mac`) on its own to see the error.
3. Check that `python-embedded/` was created, with `python.exe` (Windows) or `bin/python3` (macOS).

### The packaged app can't run the indexer

1. Check that `python-embedded/` exists in the electron folder and has `scripts/sermon_indexer.py`
   with its `migrations/` and `data/` folders.
2. On Windows, run `npm run setup-python` and then `npm run build:win` again (`build:win` alone
   never bundles Python).
3. Check that `extraResources` in `package.json` still includes `python-embedded`.

### Missing Python packages

1. Check that `../../requirements.txt` exists.
2. Install the package into the bundled Python, then rebuild:
   ```powershell
   .\python-embedded\python.exe -m pip install <package-name>
   ```

## Layout after the Python setup (Windows)

```
electron/
├── python-embedded/           # bundled Python (git-ignored)
│   ├── python.exe
│   ├── python313.dll
│   ├── Lib/
│   ├── Scripts/
│   │   └── pip.exe
│   └── scripts/               # the indexer
│       ├── sermon_indexer.py  # and the other *.py modules
│       ├── migrations/
│       └── data/
├── renderer-dist/             # the built interface (git-ignored)
├── src/
├── package.json
├── setup-python.ps1
└── BUILD_INSTRUCTIONS.md
```

On macOS the same folder holds a standalone CPython (`bin/python3`, `lib/`) and the same `scripts/`.

## Cleanup

```powershell
# Remove build outputs
Remove-Item -Recurse -Force dist, python-embedded, renderer-dist

# Rebuild
npm run setup-python
npm run build:win
```
