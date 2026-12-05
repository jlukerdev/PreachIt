# UI Refresh: Progress

Tracks [ui-refresh-plan.md](ui-refresh-plan.md). Phases 0–1 built on `feature/ui-refresh-ph0-1`, merged into `ui-refresh-plan` (fd0dd7f). Phase 2 built on `feature/ui-refresh-ph2`.
Each task: implement → code review → fixes → commit. Any task that changes what upgrading requires also updates [upgrade-guide.md](upgrade-guide.md).

## Phase 0: Quick wins and data safety

| Task | Status | Commit | Notes |
|---|---|---|---|
| 0.1 Indexer upsert keeps id/archived | Done | 915ce36 | Upsert on filepath. Claude off: analysed fields kept, hash left stale so it's analysed later. Claude error: row untouched, retried. Review fixes: non-dict JSON guard, primary flag merge |
| 0.2 `_get_default_prompt_template()` | Done | d850965 |  |
| 0.3 Open / Reveal document | Done | 992e8d0 | IPC takes a sermon id; main resolves the path from the DB |
| 0.4 Block edits while indexing | Done | d894fc6 | Main rejects edit/archive while indexing; DB reloaded in main before indexer-complete. Review fix: indexer counts as running until reload finishes |
| 0.5 Stop re-opening DB on nav | Done | ba8ab27 | Main loads DB at startup, on save-config and after indexing. Verified via CDP: clicking all 8 nav items = 1 disk load |
| 0.6 `setWindowOpenHandler` | Done | e484231 | Also blocks will-navigate away from the app |
| 0.7 `<main>` fix, failure status, Stop | Done | a6cacf2 | Start/Stop buttons, line-buffered console, failed/stopped status; indexer exits 1 on missing folder or API key. Review fixes: reload the DB that was indexed, Claude-off runs skip unchanged files by mtime |
| 0.8 Lazy `anthropic` import (added) | Done | 0f9a1bd | Fixes `No module named 'anthropic'` when Claude is off; clear message when on |

## Phase 1: Data platform

| Task | Status | Commit | Notes |
|---|---|---|---|
| 1.1 Electron upgrade + better-sqlite3 | Done | ffe9b1b | Electron 45.6.1, electron-builder 26, better-sqlite3 13.2 (prebuilt N-API). Reads identical to sql.js on real-DB copy; DMG builds (ad-hoc signed: no identity here), packaged app opens DB |
| 1.2 Migration framework | Done | 2ecb770 | Runner + m0001 baseline (legacy DBs stamped v1), --migrate-only, backups, packaging copies migrations/ + data/. App: schema status + Upgrade banner via dedicated upgrade-database IPC |
| 1.3 `sermon_overrides` + `v_sermons` | Done | 9c8cd51 | m0002; override row wins even when NULL (clear). --reindex saves/restores overrides + archived by filepath. Legacy UI: Edited tag, revert, escaping |
| 1.4 Fix `bible_books` + aliases | Done | 99cf1aa | m0003 rebuilds bible_books (66, ids canonical, Psalms merged, Song of Solomon, verse_counts) + 410 book_aliases (frozen normaliser); legacy scriptures.book canonicalised; book search resolves aliases |
| 1.5 Scripture parser (Py + TS) | Done | 342fd93 | JS (not TS) per conventions. 0/1,911 real refs fail; Py and JS agree on all. Fixture: 234 parse + 24 prefix cases |
| 1.6 `scripture_refs` + backfill | Done | e997b1c | m0004 backfill: 2,645 citations → 2,646 refs, 0 unparsed. Overlap search ranks role → overlap/union (verses) → width → date. Rom 8:30=7, Jn 3:17=6, Romans 8=52 (extra = 'Romans 1-11', correct). Listing count = click. --reparse-scripture added |
| 1.7 Body text + FTS5 | Done | 1e77601 | m0005: sermon_text + FTS5 over v_search_docs (porter, prefix 2 3); row-level FTS sync in indexer and app edits; --rebuild-search. Real library: 261 bodies, rebuild ~20 ms; 'forgivness' 41 hits, 'prodigal son' 4 |
| 1.8 Query layer + typed IPC | Done | fd43dee | `src/main/db/queries/` (JS + JSDoc contract in `types.js`); 10 channels via `IPC_HANDLERS`, `electronAPI.v2`; legacy `db-*` unchanged (legacy passage search now ranks through the moved overlap query). Real library: all Phase 1 acceptance items pass (`tests/acceptance/phase1.js`), ~3,600 count==click checks, slowest call 15 ms cold / 9 ms warm |
| 1.9 Indexer prompt / progress / run modes | Done | 53329f0 | Prompt asks for `role` (parentheticals = mention, no cross-chapter splits); `primary` fallback; heading promotion when no main. JSON-lines `progress` + `summary` events; legacy Index screen shows N / M and the summary, with a 5-way mode selector. `--reanalyze [--only scripture-roles]` (never drops a stored citation). No main.js change needed |
| 1.10 Tests | Done | 3e4fd18 | npm test (tests/run.js: node --test + pytest, prefers .venv); 428 pytest + 347 node; CLAUDE.md commands, run modes, query layer |

## Phase 2: New renderer foundation and retheme

Phase 2 landed as one implementation commit (the tasks share the shell, stores and main-process changes, so splitting them left commits that didn't build), with the code-review fixes folded in. Commit d9fad6a.

| Task | Status | Commit | Notes |
|---|---|---|---|
| 2.1 Scaffold | Done | d9fad6a | Svelte 5 (runes) + Vite 8 + TS 6 at `src/renderer` → `renderer-dist/`; old UI moved to `src/renderer-legacy`, preload to `src/main/preload.js` (shared, sandbox on). `uiVersion` config (default `legacy` until 3.5) + `--legacy-ui`/`--new-ui`; switch buttons in both Settings (`switch-ui` reloads; refuses if the new UI isn't built). `npm run dev` = Vite + Electron on the new UI; every build script runs `vite build`. Packaging fix: the per-platform `files` lists began with an exclusion, which made electron-builder prepend `**/*` and pack the whole app folder (setup scripts, configs, now the Svelte sources); each now starts with `package.json`, so only the listed files ship |
| 2.2 Strict CSP | Done | d9fad6a | Injected by a Vite plugin: production `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'`; dev adds inline styles + the Vite websocket. No `style=` attributes (dynamic styles via `style:` = CSSOM) |
| 2.3 Theming | Done | d9fad6a | `styles/tokens.css` (dark + light, `color-scheme`); `theme` config (default dark); main sets `nativeTheme.themeSource` + matching `backgroundColor` before every load and on OS theme change. The legacy UI keeps `themeSource = 'system'` as before |
| 2.4 Component library | Done | d9fad6a | 32 components in `lib/components` (Combobox, DataTable grid, native `<dialog>`, toasts, …); `#/kitchen-sink` shows them with a theme toggle |
| 2.5 Shell and routing | Done | d9fad6a | Hash router with real history (⌘[ ⌘], mouse buttons, swipes, Alt+←/→); keep-alive views; collapsible sidebar; sidebar links and ⌘1–6 return to where a view was left. Navigation guard: any route change that would drop unsaved edits asks first (links, Back/Forward, switching UI) |
| 2.6 Ported views | Done | d9fad6a | Overview, Sermons (filters, sortable table, detail pane: Open/Reveal, edit via overrides with Revert, archive with Undo), Series (grouped list + series page), Indexing (5 modes, progress, log, summary, Stop, upgrade), Settings (folders + series markers read from disk, database, Claude, prompt, appearance, interface). New write channels `sermons:update/revert/setArchived` (refused while indexing). Search, Scriptures, Topics are placeholders pointing to the classic UI (Phase 3–4) |
| 2.7 Cleanup and shortcuts | Done | d9fad6a | `chart.js`/`axios` were already gone; no `alert`/`confirm`/`prompt` in the new UI (toasts + `confirm()` dialog). Shortcuts: ⌘1–6, ⌘K, ⌘F, ⌘O, ⌘↵, Esc, ⌘[ ⌘], ⌘,, ⌘/ (list) |

**Code review** (three reviewers: main/build, renderer lib, views), all fixed:
- Theme no longer forced on the legacy UI.
- `switch-ui` refuses when the new UI isn't built.
- Background colour set on every load.
- `update-config` rejects `uiVersion` and relative paths.
- Write handlers reject malformed changes and missing sermons.
- Confirm and toast buttons hand focus back.
- Pane Esc wins over the view's Esc (shortcut priority).
- Sortable headers are tabbable.
- Combobox scrolls the active option into view.
- Mouse back/forward is not doubled on Windows.
- Dialog backdrop drag no longer closes it.
- Sidebar links no longer reset views (or drop drafts).
- The navigation guard covers links and Back.
- `dirty` resets when the pane closes.
- A draft is dropped if a re-index gives its id to another document.
- Revert, ⌘↵ and Undo are blocked while indexing.
- Focus returns to Edit after save or cancel.
- A half-typed date is refused.
- The log keeps following at 5,000 lines.
- The summary keeps its warning level.
- The series page shows its own load errors.
- The folder tree reloads after a failed Apply.
- The Claude switch reverts on a failed save.

## Phase 2 conventions (decided during implementation)

- **Renderer stack:** Svelte 5 runes only; TS strict; types for IPC payloads come from `src/main/db/queries/types.js` (JSDoc) via `allowJs`, re-exported in `lib/types.ts`. `lib/api.ts` is the only place that touches `window.electronAPI`; `db.*` unwraps `{success, data}`. Icons: `@lucide/svelte/icons/<name>` per icon.
- **State:** `lib/stores/*.svelte.ts` hold shared state (`app`, `indexer`, toasts, confirm). `app.dataVersion` bumps on `db-changed` (main sends it after writes, indexing, upgrades, config changes): views re-query on it. Views are mounted once visited and hidden otherwise, so they keep their state.
- **Routing:** `#/view/params?query`. Push for navigation, `replace` for list selection (↑/↓). A view with unsaved edits registers `addNavigationGuard`; `navigate()` and `hashchange` both consult it. `viewHref()` returns where a view was left.
- **Settings writes:** the new UI uses `update-config` (validated partial merge in main: `config.update`); `uiVersion` only via `switch-ui`. The legacy UI still uses `save-config`.
- **Security:** no `innerHTML`, `{@html}`, `eval`, `style=` attributes, `alert`, `prompt` in `src/renderer` (tests/renderer/security.test.ts greps for them). Snippet HTML from FTS is parsed into text segments (`lib/highlight.ts`), never injected.
- **Tests:** `tests/renderer` (vitest + jsdom + @testing-library/svelte, stubbed `window.electronAPI`); `npm test` also runs svelte-check with warnings as errors.

**Phase 2 acceptance** (v1.2.0):
- **AA contrast:** `tests/renderer/contrast.test.ts` checks every text/background token pair in both themes, plus focus ring and borders against their non-text minimum.
- **Keyboard only:** checked in the running app over CDP on DB copies. Steps covered:
  - Sidebar and ⌘1–6.
  - Table ↑/↓ and Enter.
  - Header sort.
  - Edit, save (⌘↵) and cancel (Esc).
  - Revert.
  - Archive, then Undo from the toast.
  - The discard prompt from a link, from Back and from switching UI.
  - Combobox filters.
  - Indexing start and stop.
  - Settings controls.
  - Dialogs (focus in, Esc, focus back).
- **No innerHTML with interpolated data:** `tests/renderer/security.test.ts` greps for it.
- **Working DMG:** `npm run build:mac` built `Preach It-1.2.0-arm64.dmg`. The packaged app opens the new UI under the production CSP, lists the library, and shows no console errors.
- **Legacy UI reachable:** through Settings, `--legacy-ui` and the default config.
- **Not verified here:** Developer ID signing and the Windows build.

**Phase 0 acceptance** (v1.0.5): re-index keeps id + archived (scripted test against a temp library); clicking all 8 nav items loads the DB once (CDP check, `[db]` log); Open/Reveal wired with error path checked. Open-in-Word was not launched in automated checks. Note for release: a summary edited in the app is still overwritten when Claude re-analyses a changed document, until overrides land in 1.3.

## Phase 1 conventions (decided during implementation)

- **Migrations:** `src/Application/Indexer/migrations/` package; one module per version (`m0001_baseline.py` …) with `VERSION` and `up(conn)`. `schema_version(version PK, name, applied_at)`; current = `MAX(version)`. Backup `<db>.pre-v<N>.backup` before applying. Indexer runs them on startup; `--migrate-only` / JSON `migrateOnly` runs only them. `up(conn, report)` may take a report callback for warnings/counts. The app never migrates; it compares against `REQUIRED_SCHEMA_VERSION` and offers "Upgrade database".
- **Shared data:** `src/Application/Indexer/data/bible_books.json` (66 books, testament, chapter_count, aliases) seeds `bible_books`/`book_aliases`. Packaging scripts copy the `migrations/` and `data/` folders, not just `*.py`.
- **Scripture refs:** `scripture_refs` is the source of truth; one citation (raw string, role, context, `ordinal`) → one row per parsed ref, or one row with NULL indexes if unparseable (never dropped). Re-parse with `--reparse-scripture` / JSON `reparseScripture` (no Claude, no documents); don't edit m0004 for parser changes. Old `scriptures`/`sermon_scriptures` still written for one release; the app no longer reads them. `start_ord`/`end_ord` (canon verse numbers from the parser) measure lengths; `_idx` is for range matching only. Passage ranking: role, then relevance = overlap ÷ union (verses), then width, then date; `coverage` = overlap ÷ query is returned.
- **Book aliases:** `book_aliases.alias` is stored as `normalize_alias`/`normalizeAlias` output ("1 Cor." → "1cor"); normalise input the same way before an SQL lookup. `scriptures.book` holds canonical `bible_books.book_name` values from v3 on.
- **Scripture parser in JS, not TS:** main stays CommonJS with no build step, so the port is plain JS + JSDoc in `src/main/db/` and reaches the renderer via IPC. `createParser({books, aliases})` is fed from the DB at runtime and from the JSON in tests.
- **Full-text index:** `sermons_fts` is FTS5 external content over `v_search_docs`. Anything that changes what the view returns for a sermon must, in the same transaction, `'delete'` the row with its old values first and re-insert it after (`search_index.fts_remove/fts_add` in Python, `searchIndexRemove/Add` in the app); clear with `'delete-all'`, never `DELETE`. FTS5 reads the view with virtual tables disallowed, so the view can't use `json_each`/`json_tree`. Body text = paragraphs + table cells, no headers/footers; the Claude prompt is unchanged (paragraphs + FOOTER section). User input reaches MATCH only through `src/main/db/fts.js`; snippets come back as escaped HTML with `<mark>` as the only tag.
- **Scripture roles:** Claude's `role` wins; else `primary: true` → main, else supporting (customised templates from before roles). If no citation is main, the first one overlapping a reference written in the body's first 3 non-empty lines (title/heading) is promoted (`scripture_refs.promote_heading_reference`). The roles pass (`--reanalyze --only scripture-roles`) keeps every stored citation and its text/context, updates roles by matching reference text, appends missed references (default mention), skipping exact duplicates of a stored range.
- **Indexer events:** app mode prints one JSON object per line: `log` (`level`, `payload`), `progress` (`done`, `total`, `file`; total counted up front, one event per document plus `done: 0` first), `summary` (`payload`, `data`: new/updated/skipped/errors/empty/bodies_filled/body_errors/total/mode, or for re-analysis updated/skipped/errors/calls/roles_changed/refs_added). CLI mode prints only the text.
- **Query layer (new UI):** `src/main/db/queries/` functions take the DatabaseService and return plain camelCase objects; `types.js` is the renderer contract. One filter clause (`common.FILTER_SQL`, NULL-able named params, lists as JSON via `json_each`) is used by every list, search and count, so archived handling (excluded unless `includeArchived`) and every count agree with their click; `tests/js/helpers/invariants.js` checks that and is run on fixtures and the real DB. Tags come from grouped queries (no per-row statements). Only parsed refs take part in passage search and book/chapter counts (unparsed ones still show in detail citations). Add a channel in `queries/index.js` `IPC_HANDLERS` and `preload.js` `v2` together (a test compares them).
- **Tests:** `tests/` at repo root (pytest; `node --test` for JS). Each task adds its own; 1.10 wires `npm test` and fills gaps.

**Phase 1 acceptance** (v1.1.0): `tests/acceptance/phase1.js` passes on a v5 copy of the real library: Rom 8:30 → 7 (plan said 6; the 7th cites Romans 1-11), Jn 3:17 → 6, John 3:1 excludes 1 John, Romans 8 → 52 main-first, "forgivness" 41 / "prodigal son" 4 / "faith works" 95 hits with snippets, 66 books with Psalms merged, 0 count≠click mismatches, every call < 25 ms. End-to-end in the app on a v0 copy: Upgrade banner → v5 → legacy views work. Body text fills on the first normal index run after upgrading (no Claude). Not verified here: Developer ID signing/notarization (no identity on this Mac) and the Windows build.
