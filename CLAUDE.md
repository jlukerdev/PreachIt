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

# Run the app in development (uses the repo's .venv Python if present, else system Python)
npm run dev         # Vite dev server (hot reload) + Electron with DevTools; extra args go to Electron
npm start           # build the renderer, then run without DevTools
npm run build:renderer  # vite build: src/renderer → renderer-dist/ (every build/pack script runs it)
npm run typecheck   # svelte-check, warnings fail

# Package/build a distributable (each builds the renderer first)
npm run build:mac   # macOS arm64 .dmg; runs setup-python-mac.sh first to bundle Python
npm run build:win   # Windows x64 installer; does NOT bundle Python: run `npm run setup-python` first
                    # (or use `npm run build`, whose prebuild runs setup-python.ps1, Windows only)
npm run pack        # package without an installer (uses python-embedded/ as it is)

# App icons: rasterise build/icon.svg (the master) into every icon asset
npm run icons       # -> build/app-icon.png (window/Linux), app-icon.ico (Windows),
                    #    app-icon-mac.png (1024, inset to 824 on Apple's grid).
                    #    Uses Electron to render, so it needs no extra tooling.
```

Python side (indexer), from the repo root:

```bash
python -m venv .venv
source .venv/bin/activate          # or .\.venv\Scripts\Activate.ps1 on Windows
pip install -r src/Application/requirements.txt
```

Tests (install `src/Application/requirements-dev.txt` into `.venv` first):

```bash
npm test                                   # from src/Application/App/electron: node, vitest, svelte-check and pytest (tests/run.js)
npx vitest run                             # from src/Application/App/electron: renderer tests only (tests/renderer, jsdom)
.venv/bin/python -m pytest tests -q        # from the repo root: Python only
node --test tests/js/*.test.js             # from the repo root: JS only (pass files; a directory fails on Node 24)
node tests/acceptance/phase1.js <db copy>  # Phase 1 acceptance against a copy of a real v5+ database
node tests/acceptance/phase4.js <db copy>  # Phase 4 acceptance against a copy with the topic proposal applied
node tests/acceptance/phase5.js <db copy>  # Phase 5 acceptance (locations, index status) against a v7+ copy
node tests/acceptance/layout.js <db copy> <sermon folder>  # library layout acceptance (markers re-index unchanged; levels on a synthetic library)
```

`tests/fixtures/layout_cases.json` holds the library layout cases both implementations must agree on (`tests/python/test_library_layout.py`, `tests/js/library_layout.test.js`); `tests/js/layout_channels.test.js` checks that `layout:diff` predicts exactly what `--reapply-layout` then does. `tests/js` builds fixture databases by running the Python migrations (`tests/fixtures/make_*_db.py`); set `PREACHIT_PYTHON` to pick the interpreter. `tests/renderer` holds the vitest suites for the Svelte renderer (logic, components against a stubbed `window.electronAPI` (wrap the stub in `ipcLike()` from `helpers.ts`: it structured-clones arguments as Electron's IPC does, so a `$state` proxy sent to the bridge fails the test as it fails in the app), the AA contrast check over `tokens.css` (heat cells included), and the security grep: no `innerHTML`/`{@html}`/`style=` attributes/`alert`/`prompt`, CSP, and a `prefers-reduced-motion` rule for every animation not timed by a motion token). Never point tests at the real library database: copy it first. To run the app against a copy, set `PREACHIT_CONFIG_DIR` to a folder holding a test `config.json`; it replaces `~/.sermon-index`.

Indexer run modes (CLI flags; the app passes the JSON equivalents):

```bash
python src/Application/Indexer/sermon_indexer.py <sermon_folder> -d <db> [--claude]   # normal run
  --migrate-only          # apply schema migrations only (JSON migrateOnly)
  --reindex               # clear and rebuild everything (user edits/archived flags are kept)
  --rebuild-search        # re-extract body text and rebuild FTS, no Claude (rebuildSearch)
  --reparse-scripture     # rebuild scripture_refs from stored raw references, no Claude (reparseScripture)
  --reanalyze [--only scripture-roles]   # one Claude call per non-archived sermon (reanalyze, reanalyzeOnly)
  --layout <file.json>    # the library layout for this run instead of the stored one, stored when it succeeds (libraryLayout);
                          # only with a normal run, --migrate-only or --reapply-layout
  --reapply-layout        # re-derive every sermon's series, order, date, location, year and title from its path and the
                          # stored Claude values: no Claude, no documents read; backs up to <db>.pre-layout-<stamp>.backup (reapplyLayout)
# JSON only (the app's Settings › Topics): proposeTopics (one Claude call, writes the proposal), applyTopics (no Claude)
# JSON only (first-run setup): createDatabase with migrateOnly creates the database file, then stores libraryLayout
```

A library with sermons refuses a different `libraryLayout` on a normal run or `--migrate-only` (`LayoutConflict`): a new layout is applied with `--reapply-layout` (or `--reindex`).

Topic consolidation from the command line (the same steps the app runs through the indexer):

```bash
python src/Application/Indexer/consolidate_topics.py propose -d <db> [--model M]   # one Claude call; writes <db stem>.topic_proposal.json
python src/Application/Indexer/consolidate_topics.py check   -d <db> [--proposal F] # what applying it would give
python src/Application/Indexer/consolidate_topics.py apply   -d <db> [--proposal F] # backs up to <db>.pre-topics-<stamp>.backup, then applies
```

Releases are automated, on two long-lived branches: `main` is the mainline and `release` carries released versions. `.github/workflows/ci.yml` tests every PR and every push to `main` or `release`; a push to `main` builds the macOS and Windows installers and publishes a prerelease `v<version>-pre.<run number>`, and a push to `release` whose `package.json` version has no `v<version>` release yet publishes that release (which creates the tag). To release, bump `version` in `src/Application/App/electron/package.json` on `main`, then merge `main` into `release`; see `BUILD_INSTRUCTIONS.md`.

There is no linter configured.

## Architecture

**The library layout** (`docs/library-layout-plan.md`) says how the sermon folder is organized, stored in the database as the `index_metadata` key `library_layout` (`--reindex` keeps it): `{version: 1, mode, levels, notSeries, seriesName, filename: {date, title}}`. Mode `markers` (the default, also when none is stored) is the original behaviour: series are folders holding a `.library` file, and the date and location come from Claude. Mode `levels` gives each folder level below the sermon folder a role (`location`, `year`, `series`, `group`), reads a date (in `filename.date` order: YMD, MDY, DMY, MD, DM) and a title from the file name, and indexes every folder that isn't hidden. The file system wins and Claude fills the gaps; user edits still beat both. The same rules are implemented twice, `src/Application/Indexer/library_layout.py` (the indexer) and `src/main/library-layout.js` (the app's folder scan, preview, suggestion and diff), kept in step by `tests/fixtures/layout_cases.json`: `validate`, `resolve`/`resolve_stored` (what one path says), `collect` (every document a run reads, in run order), `merge` (file system and document values), `date_ordered` (a `levels` series with no part numbers is in date order), `suggest` (a layout guessed from the folder tree, JS only).

**Two runtimes talk through a SQLite file, not a live API:**

1. **Indexer (Python)** — `src/Application/Indexer/sermon_indexer.py`. Recursively scans a documents directory for sermon series (folders marked with a `.library` file, or the folder levels the library layout names, below), parses Word documents to extract metadata (preached date/location from footers, scripture references, themes, categories), and writes/updates rows in a SQLite database. Uses `file_hash` to skip re-indexing unchanged files, and an `archived` flag to soft-skip removed/archived sermons. A document found under a new path with the same hash as exactly one sermon whose document is gone is treated as renamed/moved (`_adopt_moved_document`: the sermon keeps its id, edits, topics and archived flag); every normal run ends by reporting sermons whose document is missing (summary `moved`, `missing`). Optionally calls the Anthropic API (`anthropic` package) to generate sermon summaries/metadata when Claude integration is enabled. Invoked as a subprocess by the Electron main process (`start-indexer` / `stop-indexer` IPC handlers in `main.js`), streaming stdout/stderr back to the renderer as `indexer-output` / `indexer-error` events.

2. **Electron app** (`src/Application/App/electron/`):
   - `src/main/main.js` — main process. Owns the `BrowserWindow`, all filesystem dialogs, config persistence, spawning the Python indexer subprocess, and every `db-*` IPC handler that proxies to `DatabaseService`. It loads the renderer (`renderer-dist/index.html`, or the Vite server in `npm run dev`; a checkout that was never built says so and quits), applies `config.theme` (dark/light/system) through `nativeTheme`, and sends `db-changed` after writes, indexing and config changes so the views re-query. It hands the API key to the indexer only through the `ANTHROPIC_API_KEY` environment variable (never argv or the JSON options), and answers `library-changes` (what is new, changed or missing in the sermon folder since the last run: `src/main/library-scan.js`, which finds documents and detects changes the way the indexer does: `.docx` in the root and in `.library` folders, mtime then MD5), `inspect-sermon-folder`, `inspect-database` (`DatabaseService.inspect`, read-only) and `choose-new-database` for first-run setup and the database picker.
   - `src/utils/databaseService.js` — the main process's connection to the SQLite database, using `better-sqlite3` (native module; no server, no ORM): the driver (`statement`/`queryAll`/`queryOne`/`run`/`transaction`), the schema check (`REQUIRED_SCHEMA_VERSION`, `inspect` for a file not yet open), the scripture parser built from the database, a sermon's document path, and the sermon edits that keep the full-text index in step (`updateSermon`, `revertSermonField`, `deleteSermon`, `searchIndexRemove/Add`). One live connection (`journal_mode=DELETE` because the DB lives in OneDrive, `busy_timeout=5000`), opened at startup, on config save and after indexing; writes are row-level transactions. OneDrive can replace the database file with a new one (after syncing a change), which leaves a connection reading the old file and failing every write with `SQLITE_READONLY_DBMOVED` ("attempt to write a readonly database"): `refreshIfReplaced()` reconnects when the path's device/inode changed. `main.js` calls it at the start of every database IPC call (`handleDatabase`) and every 15 s (then `db-changed`), and writes reconnect and retry once on that error. Sermon reads go through the `v_sermons` view, which applies user edits from `sermon_overrides`. The queries themselves are in the query layer below.
   - `src/main/db/queries/` — the query layer, as hand-written SQL over `DatabaseService` (search with "did you mean" suggestions in `suggest.js`, scripture passage/book/chapter/verse stats, sermon list/detail, series, locations, overview, topics in `topics.js`: the vocabulary with counts, the Topics view's all/any selection, the review queue, the consolidation proposal preview; location names in `locations.js`: each location with its written variants, aliases and counts, and suggested merges). Plain JS with the payload contract in `types.js`; channels (`search:query`, `scripture:*`, `sermons:*`, …) are registered from `IPC_HANDLERS` and exposed as `window.electronAPI.v2` (a test checks that every channel main handles is in the preload and the reverse). Writes (`sermons:update`, `sermons:revert`, `sermons:setArchived`, `sermons:setTopics`, `sermons:revertTopics`, which return the fresh sermon detail, `sermons:delete` (removes the sermon and its rows, not its document; the detail's `documentExists` flags a missing document), the topic admin `topics:*`, `groups:*`, `suggestions:*` in `src/main/db/topic-writes.js`, and `locations:merge` (also renames), `locations:separate`, `locations:dismiss` in `src/main/db/location-writes.js`) are in `WRITE_HANDLERS` and refused while the indexer runs. `topic-writes.js` derives a sermon's topics with the same `DERIVE_SQL` as the indexer's `topics.py` (a test compares them). One shared filter clause keeps archived handling and every count consistent with what clicking it returns.
   - The library layout in the app: `src/main/db/layout-store.js` reads and writes the stored layout; `src/main/db/queries/layout.js` answers `layout:get`, `layout:suggest` (a folder → a suggested layout, the uncertain choices and example paths), `layout:preview` (a folder and a layout → sample rows and what each field matched), `layout:diff` (what `--reapply-layout` would change in the open database, read-only) and the write `layout:save` (refused for a library with sermons under another layout). `store-library-layout` (first-run setup) saves into an open, current database, or else runs the indexer with `migrateOnly` + `createDatabase` + `libraryLayout`. `library-scan.js` reads documents through the stored layout.
   - `src/utils/config.js` — persists app config (API key, sermon folder, DB location, custom prompt template, `theme`, `setupComplete`) to `~/.sermon-index/config.json` (or `$PREACHIT_CONFIG_DIR`), separate from the project repo. The API key is stored encrypted with Electron `safeStorage` (`apiKeyEncrypted`, base64; plain text only where no keychain is available; a plain key from before 2.2 is encrypted at startup by `secureStoredKey()`). The renderer never receives the key: `get-config`/`update-config` return `publicConfig()` (`hasApiKey`, `apiKeyHint` = last four characters, `apiKeyStorage`, `apiKeyUnreadable`); it can only set or clear it (`update({apiKey})`). `update(changes)` merges a validated partial change (`update-config`). The classic interface's `uiVersion`/`uiVersionChosen` are dropped when a config is read.
   - `src/main/preload.js` exposes a narrow `window.electronAPI` surface (contextIsolation and sandbox on, `nodeIntegration` off): file dialogs, config, indexer control, the database status (`database.*`) and the `v2` query channels; `src/renderer/lib/api.ts` is its typed view. `on*` listeners return an unsubscribe function.
   - `src/renderer/` — the interface: Svelte 5 (runes) + TypeScript, built by Vite (`vite.config.mjs`, root `src/renderer`, output `renderer-dist/`, which is git-ignored and packaged). `App.svelte` is the shell (sidebar, hash router with real history in `lib/router.svelte.ts`, keep-alive views, global shortcuts, the ⌘K palette in `lib/shell/CommandPalette.svelte`); `views/` holds the screens (Search, Scriptures with its `#/scriptures/<book>/<chapter>` and `#/scriptures/passage?q=` pages, Topics with `#/topics?t=A|B&match=any&q=` (links via `lib/topic-links.ts`), Sermons, Series, Overview (the dashboard), Indexing, Settings with `#/settings/topics` in `TopicSettings.svelte`, `#/settings/locations` in `LocationSettings.svelte` and `#/settings/layout` in `LayoutSettings.svelte` (change the library layout: review `layout:diff`, then apply with the indexer's `reapplyLayout`), and `#/welcome`, the first-run setup in `Welcome.svelte` (step 2 chooses the library layout with `lib/domain/LayoutEditor.svelte` and `LayoutPreview.svelte`; `lib/layout.ts` holds the presets and wording), shown full-window instead of the shell; `lib/first-run.ts` decides at startup whether to open it (only when no sermon folder is set) or mark an existing library as set up), `lib/components/` the component library (shown at `#/kitchen-sink`; `LoadError` is the error state every view uses: a full state with **Try again**, or a banner over stale content), `lib/domain/` app-specific pieces, `lib/stores/` shared state (app/config, indexer, toasts, confirm dialogs), `lib/api.ts` the typed bridge (types come from `queries/types.js` via `allowJs`), `styles/tokens.css` the design tokens for both themes. The production CSP (injected by a Vite plugin) has no `unsafe-inline`, so no `style=` attributes: use `style:` directives. No `innerHTML`/`{@html}`, `alert` or `prompt` (toasts and `confirm()` from `lib/stores/dialogs.svelte`).

**Packaged vs. dev Python resolution:** in development the app shells out to the system `python3`/`python` and the indexer script at `src/Application/Indexer/sermon_indexer.py`. In a packaged build it instead uses a bundled Python runtime and a copy of the indexer script under `process.resourcesPath` (see `npm run setup-python(-mac)` and `BUILD_INSTRUCTIONS.md`); this bundled runtime is rebuilt on every build and is git-ignored.

**Database schema** (created and upgraded by numbered migrations in `src/Application/Indexer/migrations/`, which the indexer runs on startup and alone with `--migrate-only`, backing the database up to `<db>.pre-v<N>.backup` first; the version is recorded in `schema_version`; read and written by the app through `databaseService.js` and the query layer, which require the current version and offer **Upgrade database** for an older one): `sermons`, `series`; the topic model (m0006, `topics.py`): `topic_groups`, `topics` (curated vocabulary, `parent_id` → group), `topic_aliases` (old or alternative names → topic), `sermon_raw_themes` (what Claude returned per sermon: topic/theme/category/suggestion, kept so the vocabulary can be re-applied without Claude; once a sermon has 'topic' rows only those and its suggestions count, `EFFECTIVE_KIND` in `topics.py` and `queries/common.js`), `sermon_topics` (`source` ai|user, `rank`; user rows survive re-indexing), `topic_suggestions` (names waiting for review, per sermon), `topic_rejections` (rejected names, not tied to sermons so a full re-index keeps them); the vocabulary is "raw" (every new name becomes a topic) until a consolidation proposal is applied, which stamps `index_metadata` `topics_applied` and from then on new names are queued instead; the prompt's `{topics}` placeholder carries the vocabulary (`topics.render_prompt`); the older `themes`, `categories`, `sermon_themes`, `sermon_categories` were dropped in v8 (m0008, which reports any sermon whose data only they held); `scripture_refs` (one row per parsed scripture reference a sermon cites: book/chapter/verse range with `start_idx`/`end_idx` = book·10⁶ + chapter·10³ + verse for overlap queries, `role` main|reading|supporting|mention, `display`, `raw`, `context`, `ordinal`; the source of truth for scripture search and listing, written by the indexer via `scripture_refs.py`, re-derivable from its own `raw` column with `sermon_indexer.py -d <db> --reparse-scripture`; real roles come from Claude, and existing sermons can be re-classified with `--reanalyze --only scripture-roles`, one API call per non-archived sermon, while plain `--reanalyze` re-runs the full analysis ignoring file hashes); the older `scriptures` + `sermon_scriptures` tables, dropped in v8 too; `sermon_text` (each document's body text: paragraphs and tables, footer stripped); `sermons_fts`, an FTS5 index that is external content over the `v_search_docs` view (title/summary as edited, topics from `sermon_topics`, scriptures, application points, series, body), so a row must be 'delete'd with its old values and re-inserted around any change the view sees (`search_index.py`; `searchIndexRemove/Add` in the app), every indexer run ends with a `rebuild`, and `--rebuild-search` re-extracts body text without Claude; search input reaches MATCH only through `src/main/db/fts.js`; `index_metadata` (e.g. last-indexed timestamp), `locations` and `location_aliases` (m0007: merged location names; `v_sermons.preached_location` is the canonical name, via an alias or a location of the same name ignoring case and outer spaces, else the name as written, which stays in `preached_location_written`; nothing in `sermons` or the overrides changes, and `--reindex` keeps them and the dismissed suggestions, `index_metadata` `location_merges_dismissed`), `sermons.preached_year` (m0009: the year of the date when there is one, else the year folder's, else the year of Claude's date; a sermon with a year but no exact date counts in year filters and sorts after its year's dated sermons; `v_sermons` gives `preached_year` and `indexed_preached_year`), `sermons.additional_metadata` `preached_document` (Claude's own date and location) and `preached_source` (where each indexed date, location, year and title came from: `filename`, `folder`, `document` or null), which let `--reapply-layout` merge again without Claude, `bible_books` (the 66 books, ids 1..66 in canonical order, with chapter and verse counts) and `book_aliases` (normalised alias → book id), both seeded from `src/Application/Indexer/data/bible_books.json`; they sort scripture references canonically and feed the scripture parsers (`scripture_parser.py`, `src/main/db/scripture.js`).

**Document paths are stored relative to the sermon folder.** `sermons.filepath` and `series.folder_path` hold paths relative to the configured sermon folder (`sermonFolder` in the config), always with forward slashes, so an index built on one machine or OS stays valid on another. The indexer converts with `_to_relative_path()` and keeps absolute `Path` objects for all filesystem work; only what goes into the database is relative. On the Electron side `databaseService.resolveDocumentPath()` joins the stored path back onto the sermon folder (and passes still-absolute values through unchanged, for databases predating this change), exposed by the query layer as `absolutePath` beside the raw `filepath` (and used by `documentPath()` for Open/Reveal). `main.js` supplies the root via `setRootFolder()` when it opens the configured database (`openConfiguredDatabase()`, at startup and after a settings change) and after an indexing run.

`src/Application/Indexer/path_migration.py` converts a database that still holds absolute paths. The indexer runs it automatically on startup (also before `--reindex` clears the data, so the edits and archived flags it saves are keyed by relative path; skipped with `--migrate-only`, which only upgrades the schema), and it can be run standalone:

```bash
python src/Application/Indexer/path_migration.py <sermon_folder> -d <sermon_index.db> [--dry-run]
```

It is idempotent, backs the database up first, and identifies the old root by locating the sermon folder's own name in the stored path -- which is what lets a Windows-indexed database migrate on macOS. Rows whose old root can't be identified, or that would collide with an existing row, are left untouched and reported (exit code 2) rather than guessed at.

`src/ClaudeSource/` contains earlier, superseded prototypes of this system (a Flask API server variant, MCP server, standalone HTML browser, etc.) and is obsolete — not wired into the current Electron app. See its `CLAUDE.md`.
