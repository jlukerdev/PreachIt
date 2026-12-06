# Preach It

Preach It is a desktop app for browsing, searching and managing a personal sermon library. A Python indexer reads the sermon Word documents in a folder and builds a SQLite database. It records each document, its series and its body text for full-text search. With Claude integration on (the Anthropic API), it also gets the title, summary, preached date and location (from the footer), the scripture references with their roles, and the topics. The Electron app reads that database directly. It can search by passage or by words, browse by book, topic, series and location, and edit what the indexer found.

## Repo layout

```
src/
  Application/
    Indexer/                   # Python: scans the sermon folder and builds the SQLite index
      sermon_indexer.py         # the indexer (CLI and the app's JSON mode)
      migrations/               # numbered schema migrations (m0001 … m0008)
      scripture_parser.py, scripture_refs.py, search_index.py, topics.py, consolidate_topics.py
      data/bible_books.json     # the 66 books and their aliases
    App/
      electron/                 # the desktop app
        src/
          main/                 # main process, preload, query layer (db/queries)
          renderer/             # the interface: Svelte 5 + TypeScript, built by Vite into renderer-dist/
          utils/                # config, database connection, logging
        scripts/dev.mjs         # npm run dev: Vite dev server + Electron
        build/                  # icons, entitlements, packaging assets
        setup.ps1 / setup.sh    # install npm dependencies, check prerequisites
        setup-python.ps1 / setup-python-mac.sh  # bundle a portable Python for packaged builds
    requirements.txt            # the indexer's Python dependencies
    requirements-dev.txt        # test dependencies (pytest)
  ClaudeSource/                 # obsolete prototypes, not used by the app (see its CLAUDE.md)
tests/                          # pytest, node --test, vitest (renderer) and acceptance scripts
docs/                           # the 2.x refresh: plan, progress log, upgrade guide, release notes
```

## Getting started

See [`Env Setup Readme.md`](Env%20Setup%20Readme.md) for the full steps. In short:

1. Create a Python virtualenv at the repo root (`.venv`) and install `src/Application/requirements.txt`. Add `requirements-dev.txt` to run the tests.
2. In `src/Application/App/electron`, run `./setup.sh` (or `./setup.ps1` on Windows) to install the npm dependencies.
3. From the same folder:
   - `npm run dev` runs the app from the Vite dev server, with hot reload and DevTools.
   - `npm start` builds the interface and runs the app without DevTools.
   - `npm test` runs every test suite.

On first launch without a sermon folder, the app opens its setup: choose the sermon folder, where the database goes, and the series folders, then run the first index.

## Building

See [`src/Application/App/electron/BUILD_INSTRUCTIONS.md`](src/Application/App/electron/BUILD_INSTRUCTIONS.md). It covers packaging for macOS (`npm run build:mac`) and Windows (`npm run setup-python`, then `npm run build:win`), and how the embedded Python runtime is bundled so that people using the app don't need to install Python.

## Upgrading from 1.x

[`docs/upgrade-guide.md`](docs/upgrade-guide.md) walks through moving an existing library to 2.x. [`docs/release-notes-2.md`](docs/release-notes-2.md) describes what changes in the data, where the backups go, and the optional Claude passes.

## Notes

- `src/ClaudeSource/` contains earlier, superseded prototypes of the indexing and browsing system. It is not part of the current application; see [`src/ClaudeSource/CLAUDE.md`](src/ClaudeSource/CLAUDE.md).
- Claude integration is optional, but without it a sermon has no title, date, location, scripture references or topics until it is analysed. Documents indexed with it off are analysed on the first run with it on.
