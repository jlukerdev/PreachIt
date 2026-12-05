# Preach It

Preach It is a desktop app for browsing, searching, and managing a personal sermon library. It indexes sermon documents (Word docs) from a folder on disk into a SQLite database — extracting metadata like preached date, location, series, scripture references, and (optionally) AI-generated summaries via Claude — and presents them in an Electron-based browsing UI.

## Repo Layout

```
src/
  Application/
    Indexer/
      sermon_indexer.py       # Scans a documents folder and builds the SQLite index
    App/
      electron/                # The Electron desktop application
        src/
          main/                # Electron main process, preload, query layer
          renderer/             # New UI: Svelte 5 + TypeScript, built by Vite into renderer-dist/
          renderer-legacy/      # Original UI (HTML/CSS/JS), the default until the new one is complete
          utils/                # Config, logging, process management, DB access
        build/                  # Icons, entitlements, packaging assets
        setup.ps1 / setup.sh    # Installs npm deps, verifies prerequisites
        setup-python.ps1 / setup-python-mac.sh  # Bundles a portable Python + deps for packaged builds
    requirements.txt           # Python deps for the indexer (anthropic, python-docx, Flask, etc.)
  ClaudeSource/                # Obsolete/legacy prototype scripts — not used by the app (see its CLAUDE.md)
Env Setup Readme.md            # Dev environment setup instructions
Todo.md                        # Feature backlog / known issues
```

## Getting Started

See [`Env Setup Readme.md`](Env%20Setup%20Readme.md) for full setup steps. In short:

1. Create a Python virtualenv and install `src/Application/requirements.txt` (used by the indexer).
2. `cd src/Application/App/electron && ./setup.ps1` (or the equivalent) to install npm dependencies.
3. Run `npm run dev` (new UI with hot reload and DevTools), `npm run dev:legacy` (original UI) or `npm start` from `src/Application/App/electron`. The installed app shows the original UI until you choose **Use the new interface** in Settings.

## Building

See [`src/Application/App/electron/BUILD_INSTRUCTIONS.md`](src/Application/App/electron/BUILD_INSTRUCTIONS.md) for packaging the app for Windows (`npm run build:win`) or macOS (`npm run build:mac`), including how the embedded Python runtime is bundled so end users don't need Python installed.

## Notes

- `src/ClaudeSource/` contains earlier, superseded prototypes of the indexing/browsing system and is not part of the current application — see [`src/ClaudeSource/CLAUDE.md`](src/ClaudeSource/CLAUDE.md).
- Claude (Anthropic API) integration is optional and used to enrich sermon metadata during indexing.
