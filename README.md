# Preach It

Preach It is a desktop app (Electron) for browsing, searching and managing a personal library of sermon Word documents. A Python indexer reads a folder of `.docx` files and builds a SQLite database; the app reads that database directly. Current version: 3.0.2.

## What it does

- **Indexes your sermon folder.** The indexer records each document, its series and its body text. With Claude integration on (the Anthropic API), it also extracts the title, summary, preached date and location, scripture references with their roles (main text, reading, supporting, mention) and topics. Unchanged documents are skipped, and moved or renamed documents keep their edits.
- **Files your sermons.** The library is one folder that the app looks after: `<year>/<sermon>` or `<year>/Series/<series>/<sermon>`. New documents go in its `Inbox`; the app suggests their details and files them when you say so, with Undo. **New Sermon** makes one there from your Word template. What shouldn't be indexed, such as scans of handwritten notes, goes in `Set Aside`. Extra files (slides, handouts) stay with their sermon, and sermons and series can be moved and renamed in the app.
- **Takes in an existing library.** Setup copies a folder of sermons into that structure: it reads how the folder is organized now, shows where everything will go, and changes nothing in the old folder. A library from 2.x keeps working as it is until then.
- **Searches.** Full-text search over titles, summaries, topics, scriptures, application points, series and body text, with "did you mean" suggestions; passage search by overlap (a search for Rom 8:30 finds a sermon on Romans 8:28-30).
- **Browses.** By scripture (book, chapter, verse), topic (grouped, with all/any selection), series, location and sermon, plus an Overview dashboard.
- **Manages the library.** Edit a sermon's title, summary, date, location and topics (edits survive re-indexing and can be reverted), archive or delete sermons, consolidate the topic vocabulary with Claude's help, and merge location names. Sermons dated in the future are shown as planned and not counted as preached.
- **Ask your library** (optional, off by default). A chat where Claude answers questions about your sermons by searching and reading the library, citing each sermon as a link, with tokens and estimated cost shown per answer.
- **Keeps your data safe.** The database is backed up before upgrades, topic consolidation and every indexing run, and a library the app manages keeps its last 10 backups to restore from. File moves are journalled, never overwrite, and are reversed if interrupted. The API key is stored encrypted by the operating system's keychain, and never reaches the interface.

Claude integration is optional, but without it a sermon has no title, date, location, scripture references or topics until it is analysed. Documents indexed with it off are analysed on the first run with it on.

## Repo layout

```
src/Application/
  Indexer/                    # Python: scans the sermon folder and builds the SQLite index
    sermon_indexer.py         # the indexer (CLI, and the JSON mode the app uses)
    migrations/               # numbered schema migrations (m0001 … m0009)
    library_layout.py         # how the folder maps to series, dates, locations
    scripture_parser.py, scripture_refs.py, search_index.py, topics.py, consolidate_topics.py, path_migration.py
    data/bible_books.json     # the 66 books and their aliases
  App/electron/               # the desktop app
    src/main/                 # main process, preload, chat, query layer (db), file work (library), copying an older library (migration)
    src/renderer/             # the interface: Svelte 5 + TypeScript, built by Vite into renderer-dist/
    src/utils/                # config, database connection, logging
    scripts/dev.mjs           # npm run dev: Vite dev server + Electron
    build/                    # icons, entitlements, packaging assets
    setup.sh / setup.ps1      # install npm dependencies, check prerequisites
    setup-python-mac.sh / setup-python.ps1   # bundle a portable Python for packaged builds
  requirements.txt            # the indexer's Python dependencies
  requirements-dev.txt        # test dependencies (pytest)
tests/                        # pytest, node --test, vitest (renderer) and acceptance scripts
docs/                         # release notes, roadmap, onboarding design
.github/workflows/ci.yml      # tests, and installer builds and releases
```

## Getting started

You need Node.js and Python 3 (CI and the bundled runtime use Node 24 and Python 3.13).

1. From the repo root, create a Python virtualenv and install the indexer's dependencies. Add `requirements-dev.txt` to run the tests.

   ```bash
   python -m venv .venv
   source .venv/bin/activate          # Windows: .\.venv\Scripts\Activate.ps1
   pip install -r src/Application/requirements.txt -r src/Application/requirements-dev.txt
   ```

   In development the app runs the indexer on this venv's Python (or the system Python if there is no `.venv`).

2. In `src/Application/App/electron`, run `./setup.sh` (`./setup.ps1` on Windows). It runs `npm install` and checks that Node and Python are available.

3. From the same folder:
   - `npm run dev` runs the app from the Vite dev server, with hot reload and DevTools.
   - `npm start` builds the interface and runs the app without DevTools.
   - `npm test` runs every test suite (node, vitest, svelte-check and pytest).

On first launch without a sermon folder, the app opens its setup: choose an empty folder for a new library, open an existing one, or pick a folder of sermons to copy into a new library.

## Building and releasing

See [`BUILD_INSTRUCTIONS.md`](src/Application/App/electron/BUILD_INSTRUCTIONS.md). It covers packaging for macOS (`npm run build:mac`) and Windows (`npm run setup-python`, then `npm run build:win`), and how the embedded Python runtime is bundled so that people using the app don't need to install Python.

Releases are automated. `main` is the mainline branch and `release` carries released versions. CI tests every pull request and push. A push that changes anything under `src/` also builds the macOS and Windows installers: from `main` they are published as a prerelease (`v<version>-pre.<run number>`), and from `release` as the release `v<version>` when that version has no release yet. To release, bump `version` in `src/Application/App/electron/package.json` on `main`, then merge `main` into `release`.

## Upgrading

[`docs/release-notes-3.md`](docs/release-notes-3.md) says what 3.0 changes for an existing library, and what to do.

[`docs/release-notes-2.md`](docs/release-notes-2.md) covers moving a 1.x library to 2.x: what changes in the data, where the backups go, and the optional Claude passes.

## More

- [`docs/roadmap.md`](docs/roadmap.md): what is planned next.
- [`docs/onboarding-design.md`](docs/onboarding-design.md): the design for new-user onboarding, partly delivered by the library layout.
- [`CLAUDE.md`](CLAUDE.md): the workflow, commands and rules for working in the code (written for Claude Code, useful to anyone).
