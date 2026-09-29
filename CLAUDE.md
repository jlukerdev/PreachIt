# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Preach It is a desktop app (Electron) for browsing, searching, and managing a personal sermon library. A Python indexer scans a folder of sermon Word documents on disk and builds a SQLite database (extracting preached date, location, series, scripture references, and optionally AI-generated summaries via the Claude/Anthropic API). The Electron app reads that SQLite database directly to power browsing and search.

## Commands

All commands below run from `src/Application/App/electron` unless noted.

```bash
# Install JS deps (also verifies Node/Python prerequisites)
./setup.sh        # macOS/Linux
./setup.ps1        # Windows (PowerShell)

# Run the app in development (uses system Python, not bundled)
npm run dev         # with DevTools
npm start           # without DevTools

# Package/build a distributable
npm run build:win   # Windows installer (runs setup-python.ps1 first to bundle Python)
npm run build:mac   # macOS arm64 .dmg (runs setup-python-mac.sh first to bundle Python)
npm run pack         # package without creating an installer
```

Python side (indexer), from the repo root:

```bash
python -m venv .venv
source .venv/bin/activate          # or .\.venv\Scripts\Activate.ps1 on Windows
pip install -r src/Application/requirements.txt
```

There is no automated test suite or linter configured in this repo.

## Architecture

**Two runtimes talk through a SQLite file, not a live API:**

1. **Indexer (Python)** — `src/Application/Indexer/sermon_indexer.py`. Recursively scans a documents directory for sermon series (folders marked with a `.library` file), parses Word documents to extract metadata (preached date/location from footers, scripture references, themes, categories), and writes/updates rows in a SQLite database. Uses `file_hash` to skip re-indexing unchanged files, and an `archived` flag to soft-skip removed/archived sermons. Optionally calls the Anthropic API (`anthropic` package) to generate sermon summaries/metadata when Claude integration is enabled. Invoked as a subprocess by the Electron main process (`start-indexer` / `stop-indexer` IPC handlers in `main.js`), streaming stdout/stderr back to the renderer as `indexer-output` / `indexer-error` events.

2. **Electron app** (`src/Application/App/electron/`):
   - `src/main/main.js` — main process. Owns the `BrowserWindow`, all filesystem dialogs, config persistence, spawning the Python indexer subprocess, and every `db-*` IPC handler that proxies to `DatabaseService`.
   - `src/utils/databaseService.js` — reads/writes the SQLite database directly from Node using `sql.js` (no server, no ORM). Loads the whole DB file into memory on `open()`, and re-serializes/writes the whole file back to disk on any mutation (`updateSermon`, `toggleArchive`). All search/browse queries (by category, theme, scripture, book, full-text via an FTS table, paginated "all sermons", series) live here as hand-written SQL.
   - `src/utils/config.js` — persists app config (API key, sermon folder, DB location, custom prompt template) to `~/.sermon-index/config.json`, separate from the project repo.
   - `src/utils/processManager.js` — generic reusable spawn/track/kill wrapper for Python subprocesses (currently only the indexer uses it via the inline logic in `main.js`).
   - `src/renderer/` — the UI (plain HTML/CSS/JS, no framework). `preload.js` exposes a narrow `window.electronAPI` surface (contextIsolation is on, `nodeIntegration` is off) that the renderer scripts (`app.js`, `sermon-browser.js`) call into for everything: file dialogs, config, indexer control, and all `db-*` operations.

**Packaged vs. dev Python resolution:** in development the app shells out to the system `python3`/`python` and the indexer script at `src/Application/Indexer/sermon_indexer.py`. In a packaged build it instead uses a bundled Python runtime and a copy of the indexer script under `process.resourcesPath` (see `npm run setup-python(-mac)` and `BUILD_INSTRUCTIONS.md`); this bundled runtime is rebuilt on every build and is git-ignored.

**Database schema** (created by the indexer, consumed read/write by `databaseService.js`): `sermons`, `series`, `themes`, `categories`, `scriptures`, plus join tables `sermon_themes`, `sermon_categories`, `sermon_scriptures`, an `sermons_fts` full-text index, `index_metadata` (e.g. last-indexed timestamp), and a `bible_books` lookup used to sort scripture references in canonical (testament/book) order.

`src/ClaudeSource/` contains earlier, superseded prototypes of this system (a Flask API server variant, MCP server, standalone HTML browser, etc.) and is obsolete — not wired into the current Electron app. See its `CLAUDE.md`.
