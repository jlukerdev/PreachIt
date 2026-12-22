# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

Preach It is an Electron desktop app for browsing, searching and managing a personal sermon library. A Python indexer scans a folder of sermon Word documents and builds a SQLite database (preached date, location, series, scripture references, body text, and optionally Claude-generated summaries, topics and scripture roles via the Anthropic API). The app reads that database directly.

## Commands

App commands run from `src/Application/App/electron`:

```bash
./setup.sh              # install JS deps and check Node/Python (setup.ps1 on Windows)
npm run dev             # Vite dev server + Electron with DevTools; extra args go to Electron
npm start               # build the renderer, run without DevTools
npm run typecheck       # svelte-check, warnings fail
npm run build:renderer  # vite build: src/renderer -> renderer-dist/ (every build/pack script runs it)
npm run build:mac       # macOS arm64 .dmg; runs setup-python-mac.sh first to bundle Python
npm run build:win       # Windows installer; does NOT bundle Python: run `npm run setup-python` first
npm run pack            # package without an installer (uses python-embedded/ as it is)
npm run icons           # rasterise build/icon.svg into every icon asset (uses Electron)
```

Python setup, from the repo root:

```bash
python -m venv .venv && source .venv/bin/activate   # .\.venv\Scripts\Activate.ps1 on Windows
pip install -r src/Application/requirements.txt -r src/Application/requirements-dev.txt
```

Dev runs use the repo's `.venv` Python if present, else the system Python.

Tests:

```bash
npm test                                   # from the electron folder: node, vitest, svelte-check and pytest (tests/run.js)
npx vitest run                             # electron folder: renderer tests only (tests/renderer, jsdom)
.venv/bin/python -m pytest tests -q        # repo root: Python only
node --test tests/js/*.test.js             # repo root: JS only (list the files; a directory fails on Node 24)
node tests/acceptance/<phase1|phase4|phase5>.js <db copy>        # acceptance against a copy of a real database
node tests/acceptance/layout.js <db copy> <sermon folder>        # library layout acceptance
node tests/acceptance/migration.js <db copy> <sermon folder> [--keep <empty folder>]   # reorganizing an older library
node tests/acceptance/managed.js <db copy> <sermon folder> [--keep <empty folder>]     # the same, then filing, moving, indexing and what can go wrong
ANTHROPIC_API_KEY=… node tests/acceptance/chat.js <db copy> [--model M] [question …]   # the chat on a copy (billed)
```

- **Never point tests at the real library database: copy it first.** To run the app against a copy, set `PREACHIT_CONFIG_DIR` to a folder holding a test `config.json` (it replaces `~/.sermon-index`): `sermonFolder` alone for a managed library, with `databaseLocation` too for an older one.
- `tests/js` builds fixture databases by running the Python migrations (`tests/fixtures/make_*_db.py`); set `PREACHIT_PYTHON` to pick the interpreter.
- `tests/fixtures/layout_cases.json` holds the library layout cases that both implementations (Python and JS) must agree on; `tests/fixtures/chat_availability_cases.json` does the same for chat availability.
- Renderer tests stub `window.electronAPI`; wrap the stub in `ipcLike()` from `tests/renderer/helpers.ts`, which structured-clones arguments as Electron's IPC does (a `$state` proxy sent to the bridge fails the test, as it fails in the app).
- Chat tests never call Anthropic: `tests/js/helpers/anthropic_stub.js` is a real SDK client whose `fetch` answers from a script of streamed replies.
- Renderer security grep test: no `innerHTML`/`{@html}`, no `style=` attributes, no `alert`/`prompt`, CSP intact, and a `prefers-reduced-motion` rule for every animation not timed by a motion token. A contrast test checks `tokens.css` against AA.

There is no linter.

## Conventions

- **Never reference planning documents (plans, progress logs, design docs) in code comments, tests or docstrings.** They are not long-lived and get deleted, which leaves dangling pointers. Say what the code does and why in the comment itself. Link only to docs that stay (`README.md`, `BUILD_INSTRUCTIONS.md`, release notes).

### Indexer run modes

```bash
python src/Application/Indexer/sermon_indexer.py <sermon_folder> -d <db> [--claude]   # normal run
  --migrate-only          # apply schema migrations only (JSON migrateOnly)
  --reindex               # clear and rebuild everything (user edits and archived flags are kept)
  --rebuild-search        # re-extract body text and rebuild FTS, no Claude
  --reparse-scripture     # rebuild scripture_refs from stored raw references, no Claude
  --reanalyze [--only scripture-roles]   # one Claude call per non-archived sermon; ignores file hashes
  (JSON only: onlyDocuments, a list of paths: reads just those, the ones filed from the Inbox)
  --layout <file.json>    # library layout for this run, stored when it succeeds (normal run, --migrate-only or --reapply-layout)
  --reapply-layout        # re-derive series, order, date, location, year and title from paths and stored Claude values;
                          # no Claude, no documents read; backs up to <db>.pre-layout-<stamp>.backup
```

The app passes the JSON equivalents (camelCase: `migrateOnly`, `reanalyzeOnly`, `libraryLayout`, `reapplyLayout`, …). JSON-only options: `proposeTopics` (one Claude call, writes the proposal), `applyTopics` (no Claude), `createDatabase` (with `migrateOnly`, a new library). A library with sermons refuses a different `libraryLayout` on a normal run or `--migrate-only` (`LayoutConflict`); apply a new one with `--reapply-layout` or `--reindex`. The app never changes a library's layout: it offers **Re-apply the library layout** for an older library only, and refuses it for a managed one.

Topic consolidation from the command line (the same steps the app runs):

```bash
python src/Application/Indexer/consolidate_topics.py propose -d <db> [--model M]    # writes <db stem>.topic_proposal.json
python src/Application/Indexer/consolidate_topics.py check   -d <db> [--proposal F]
python src/Application/Indexer/consolidate_topics.py apply   -d <db> [--proposal F]  # backs up to <db>.pre-topics-<stamp>.backup first
```

### Releases

Two long-lived branches: `main` (mainline) and `release`. `.github/workflows/ci.yml` tests every PR and push on Linux, macOS and Windows; a push to `main` that changes `src/` builds the macOS and Windows installers and publishes a prerelease `v<version>-pre.<run number>`; a push to `release` that changes `src/` and whose `package.json` version has no `v<version>` release yet publishes that release. To release: bump `version` in `src/Application/App/electron/package.json` on `main`, then merge `main` into `release`. See `BUILD_INSTRUCTIONS.md`.

## Architecture

Two runtimes talk through a SQLite file, not a live API.

### Indexer (Python): `src/Application/Indexer/`

`sermon_indexer.py` scans the sermon folder, parses Word documents and writes the database. The Electron main process runs it as a subprocess (`start-indexer` / `stop-indexer` IPC), streaming output back as `indexer-output` / `indexer-error`.

- Skips unchanged files by `file_hash`; `archived` soft-skips removed sermons. A document found at a new path with the same hash as exactly one sermon whose document is gone is treated as moved (`_adopt_moved_document`: id, edits, topics and archived flag kept). In a managed library `_follow_moves` does the same for one moved to where no run reads it (Inbox, a folder that needs a choice, outside the structure), and before a `--reindex`; in the Inbox also for one that was edited, by its text. `moved_documents.py` and `src/main/library/moved.js` hold the rules, kept in step by `moved_document_cases.json`. Every normal run ends by reporting sermons whose document is missing.
- Runs the schema migrations on startup (`migrations/m000N_*.py`, backing up to `<db>.pre-v<N>.backup` first; version in `schema_version`).
- **Library layout** (stored as `index_metadata` key `library_layout`; `--reindex` keeps it): `{version: 1, mode, levels, notSeries, seriesName, filename: {date, title}}`. Mode `markers` (default): series are folders holding a `.library` file; date and location come from Claude. Mode `levels`: each folder level below the sermon folder has a role (`location`, `year`, `series`, `group`), the date and title are read from the file name, and every non-hidden folder is indexed. The file system wins, Claude fills the gaps, user edits beat both. **The rules are implemented twice**, in `library_layout.py` (indexer) and `src/main/library-layout.js` (the app's scan, preview and suggestion), kept in step by `layout_cases.json`. Functions: `validate`, `resolve`/`resolve_stored`, `collect`, `merge`, `date_ordered`, `suggest` (JS only).
- **Paths in the database are relative to the sermon folder**, with forward slashes (`sermons.filepath`, `series.folder_path`), so an index built on one machine or OS works on another. The indexer converts with `_to_relative_path()` and uses absolute `Path` objects for filesystem work. `databaseService.resolveDocumentPath()` joins them back (and passes absolute legacy values through); the query layer exposes `absolutePath` for Open/Reveal. `main.js` supplies the root through `setRootFolder()`. `path_migration.py` converts an old absolute-path database (run automatically on startup, skipped by `--migrate-only`; idempotent, backs up first, exit code 2 for rows it can't convert).
- `topics.py` is the topic model; `scripture_parser.py` / `scripture_refs.py` the scripture side; `search_index.py` keeps FTS in step.

### Electron main process: `src/Application/App/electron/src/main/`

- `main.js`: owns the `BrowserWindow`, file dialogs, config, spawning the indexer, and every `db-*` IPC handler. Loads `renderer-dist/index.html` (or the Vite server in `npm run dev`), applies `config.theme` through `nativeTheme`, and sends `db-changed` after writes, indexing and config changes so views re-query. The API key reaches the indexer **only** through the `ANTHROPIC_API_KEY` environment variable, never argv or the JSON options. Also answers `library-changes` (`library-scan.js`: new/changed/missing documents, found the way the indexer does: mtime, then MD5), `library-status`, and `inspect-library-folder` / `open-library` / `create-library`. Runs always index the library in the settings, and are refused when its database isn't there (it may not have synced yet; the indexer would make a second one).
- `src/utils/databaseService.js`: the single `better-sqlite3` connection (`journal_mode=DELETE` and `busy_timeout=5000` because the database lives in OneDrive). It holds the schema check (`REQUIRED_SCHEMA_VERSION`; an older database offers **Upgrade database**), the scripture parser built from the database, and the sermon edits that keep the full-text index in step. **OneDrive can replace the database file**, leaving the connection reading the old one and failing writes with `SQLITE_READONLY_DBMOVED`; `refreshIfReplaced()` reconnects when the path's device/inode changed. `main.js` calls it at the start of every database IPC call (`handleDatabase`) and every 15 s, and writes reconnect and retry once on that error. Sermon reads go through the `v_sermons` view, which applies user edits from `sermon_overrides`.
- `src/main/db/queries/`: the query layer, hand-written SQL over `DatabaseService`, with the payload contract in `types.js`. Channels (`search:query`, `scripture:*`, `sermons:*`, `topics:*`, `layout:*`, …) are registered from `IPC_HANDLERS` and exposed as `window.electronAPI.v2`; a test checks every channel main handles is in the preload and vice versa. Writes are in `WRITE_HANDLERS` and refused while the indexer runs: `sermons:*` edits, `topic-writes.js` (topics, groups, suggestions) and `location-writes.js` (merge, separate, dismiss). One shared filter clause keeps archived handling and counts consistent with what clicking them returns. `topic-writes.js` derives a sermon's topics with the same `DERIVE_SQL` as the indexer's `topics.py` (a test compares them). Search input reaches FTS MATCH only through `src/main/db/fts.js`.
- **Planned sermons**: one dated after today (with only a year: after this year). Never stored: `isPlanned` / `PLANNED_SQL` in `queries/common.js` work it out at each read (a test keeps the two in step), so it becomes preached at midnight (`main.js` then sends `db-changed`). Rows carry `planned`; lists and searches include planned sermons unless `filters.planned` is false; the Overview, the Scriptures counts and the chat's coverage and totals count preached sermons only, and link to lists filtered the same way.
- `src/main/library/`: file work in a **managed** library (layout mode `managed`), and only there: a library in another layout is never written to. `paths.js` plans where a sermon goes (pure), `file-ops.js` makes, moves and copies inside the library folder and never overwrites, `journal.js` ties file changes to the database change (`.preachit/journal`, committed when `index_metadata` `file_operation:<computer>` holds the operation's id, else reversed at the next start), `backups.js` keeps the last 10 database backups in `.preachit/backups`, `folder.js` says what a chosen folder is and makes a new library in an empty one, `lock.js` allows one writer at a time (indexer, file operation, restore or new library; `WRITE_HANDLERS` are refused meanwhile). Change files only through `library.runOperation()`. `inbox.js` is the Inbox (`inbox:*` channels): it lists what waits, suggests the details without Claude (`suggestions.js`, `document-text.js`), and files a sermon or takes that back as one operation; `inbox:aside` moves an entry, as it is, to the root's `Set Aside` folder (`ASIDE_FOLDER`), which is never read, indexed or reported. `refile.js` works on filed sermons (`sermons:files`, `sermons:move`, `series:rename`, …): lists extra files from disk (never stored), adds files, moves a sermon, renames a series; `placing.js` is what it and the Inbox share. The sermon's row is written without a `file_hash` (“Not analyzed yet”) until an indexer run reads the document.
- `src/main/migration/`: **Reorganize library** (`migration:*` channels, `migration-changed`): copies an older library, or a folder of sermons, into a new managed one. The old folder and its database are only read. `index.js` is the service, with the steps `layout → prepare → review → copy → done` kept in `<config folder>/migration/` next to a working copy of the database, which is what the indexer runs on; `scan.js` lists the old library, `plan.js` says where everything goes (pure; the user's decisions are by old path), `copy.js` copies and verifies, and can stop, go on or be undone, `database.js` rewrites the working copy in one transaction (a date, place or title that came from the old path becomes an override) and checks it before it is put in the new library. Claude reads no more documents than the user was shown.
- `src/utils/config.js`: persists config to `~/.sermon-index/config.json` (or `$PREACHIT_CONFIG_DIR`). **The library is one folder** (`sermonFolder`) with `sermon_index.db` in it (`databasePath()`); only an unmigrated library has a saved `databaseLocation`, which `openLibrary()` drops. The API key is encrypted with Electron `safeStorage` (`apiKeyEncrypted`); `setSecretStore()` decrypts it once at startup into a cache, so `load()`/`save()` stay synchronous and `update()` is async. **The renderer never receives the key**: `get-config`/`update-config` return `publicConfig()` (`hasApiKey`, `apiKeyHint`, …); it can only set or clear it.
- `src/main/preload.js`: the narrow `window.electronAPI` surface (contextIsolation and sandbox on, `nodeIntegration` off). `on*` listeners return an unsubscribe function. `src/renderer/lib/api.ts` is its typed view.
- **Ask your library** (`src/main/chat/`): Claude answers questions by searching the library through read-only tools. Off by default. *Available* only when `enableChat`, `enableClaudeIntegration` and a readable API key are all true (`availability.js` in main is the authority; `lib/chat.ts` mirrors it; both run against `chat_availability_cases.json`). `service.js` is behind the `chat:*` channels and pushes `chat-event`; one answer at a time, stopped when chat stops being available or the app quits. `agent.js` runs a question on the SDK's tool runner (streaming, cached system prompt and conversation with a 1-hour TTL, at most 25 steps). `tools.js` wraps the query layer: `runTool()` validates input, shapes results (no paths, hashes or config; lists capped with `total`/`truncated`) and returns errors as `is_error` results. `examine.js` checks up to 50 sermons against a question on the cheaper `examineModel`. Chats are one JSON file each in `<config folder>/chats/` (never in the library database); a conversation's `messages` are kept exactly as sent and returned, thinking included, and only appended, and a chat keeps the model it started with. The system prompt has Claude end answers with `[[followup: …]]` lines and cite sermons as `[[sermon:ID]]`; `lib/chat.ts` parses both. Costs are priced in `lib/chat.ts`.

### Renderer: `src/Application/App/electron/src/renderer/`

Svelte 5 (runes) + TypeScript, built by Vite (root `src/renderer`, output git-ignored `renderer-dist/`).

- `App.svelte` is the shell: sidebar, hash router with real history (`lib/router.svelte.ts`), keep-alive views, global shortcuts, the ⌘K palette. Screens are in `views/`; `lib/components/` is the component library (shown at `#/kitchen-sink`; `LoadError` is the error state every view uses); `lib/domain/` holds app-specific pieces; `lib/stores/` shared state; `styles/tokens.css` the design tokens for both themes.
- First-run setup is `#/welcome` (`Welcome.svelte`), shown full-window; `lib/first-run.ts` opens it only when no library folder is set. It and Settings choose the folder through `lib/library-folder.ts`. `app.library` says whether the library is managed or old, and what of it is missing (`LibraryState`, `LibraryBanner`).
- Reorganizing an older library is `#/organize` (`Organize.svelte`), also full-window, started from setup, Library settings or `LibraryBanner` through `lib/stores/migration.svelte.ts`. `LayoutEditor` is used only there, to say how the old folder is organized: nothing is written into that folder.
- The Inbox (`#/inbox`, `views/Inbox.svelte`) is there only for a managed library, first in the sidebar. The ⌘ digits follow the sidebar's order (`mainNav()` in `lib/nav.ts`). `lib/stores/inbox.svelte.ts` holds the entries (counted in the sidebar) and, 10 s after the last filing so Undo comes first, starts an `onlyDocuments` run on what was filed.
- Settings has three tabs in the address (`#/settings/general`, `/library`, `/ai`), with the Library tab's own pages `#/settings/topics` and `/locations`.
- Per-computer state that isn't config (recent searches, hidden search examples, collapsed topic groups, pane widths) lives in `localStorage` under `preachit.*` keys.
- The production CSP has no `unsafe-inline`: use `style:` directives, never `style=` attributes. No `innerHTML`/`{@html}`, `alert` or `prompt` (use toasts and `confirm()` from `lib/stores/dialogs.svelte`).

### Packaged vs. dev Python

In development the app shells out to the system `python3`/`python` and the indexer at `src/Application/Indexer/sermon_indexer.py`. A packaged build uses a bundled Python runtime and a copy of the indexer under `process.resourcesPath` (`npm run setup-python(-mac)`, `BUILD_INSTRUCTIONS.md`); the bundle is rebuilt on every build and is git-ignored.

## Database

Created and upgraded by the numbered migrations; read and written by the app through `databaseService.js` and the query layer. Tables worth knowing:

- `sermons`, `series`; `sermon_overrides` (user edits, applied by `v_sermons`); `sermons.preached_year` (year of the date, else the year folder's, else Claude's; a sermon with a year but no date counts in year filters and sorts after that year's dated sermons); `sermons.additional_metadata` holds `preached_document` (Claude's own date and location) and `preached_source` (where each value came from: `filename`, `folder`, `document` or null), which let `--reapply-layout` merge again without Claude, and `document_hash` (the document's contents when last seen, also without an analysis, to know it again when it is moved).
- Topics (`topics.py`): `topic_groups`, `topics`, `topic_aliases`, `sermon_raw_themes` (what Claude returned per sermon, kept so the vocabulary can be re-applied without Claude; once a sermon has `topic` rows only those and its suggestions count, `EFFECTIVE_KIND`), `sermon_topics` (`source` ai|user; user rows survive re-indexing), `topic_suggestions`, `topic_rejections`. The vocabulary is "raw" (every new name becomes a topic) until a consolidation proposal is applied, which stamps `index_metadata` `topics_applied`; from then on new names are queued for review. The prompt's `{topics}` placeholder carries the vocabulary.
- `scripture_refs`: one row per parsed reference (book/chapter/verse range, `start_idx`/`end_idx` = book·10⁶ + chapter·10³ + verse for overlap queries, `role` main|reading|supporting|mention, `display`, `raw`, `context`). The source of truth for scripture search; re-derivable from `raw` with `--reparse-scripture`. `bible_books` and `book_aliases` are seeded from `Indexer/data/bible_books.json`.
- `sermon_text` (body text) and `sermons_fts`, an FTS5 external-content index over the `v_search_docs` view. **A row must be `'delete'`d with its old values and re-inserted around any change the view sees** (`search_index.py` in the indexer, `searchIndexRemove/Add` in the app). Every indexer run ends with a `rebuild`.
- `locations` and `location_aliases`: merged location names. `v_sermons.preached_location` is the canonical name (via an alias, or a location of the same name ignoring case and outer spaces, else as written, which stays in `preached_location_written`). Nothing in `sermons` or the overrides changes; `--reindex` keeps them and the dismissed suggestions.
- `index_metadata`: key/value (last-indexed time, `library_layout`, `topics_applied`, …).
