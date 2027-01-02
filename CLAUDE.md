# CLAUDE.md

Preach It is an Electron desktop app for browsing, searching and managing a personal sermon library. A Python indexer scans a folder of Word documents into a SQLite database, optionally with Claude-generated summaries and topics; the app reads and edits that database directly. The two runtimes share the file, not an API.

## Workflow

Every change follows these steps:

1. **Branch.** Never work directly on `main` or `release`. Branch from `main`, or from the feature branch for one phase of a larger task.
2. **Code the change**, with tests, and run `npm test`.
3. **Review it** with the `code-review` skill.
4. **Fix the findings.** Fix clear ones directly; ask the user about any that need a decision (behavior, scope, trade-offs) or that you would leave unfixed. Run the tests again.
5. **Commit and open a PR.** It targets `main`, except in phased work: there each phase has its own branch and its PR targets the feature branch. When all phases are in, the feature branch gets a PR into `main`.

Releasing is separate: bump `version` in `src/Application/App/electron/package.json` on `main`, then merge `main` into `release`. A push to either branch that changes `src/` builds the installers: `main` publishes a prerelease, `release` a release if that version has none yet.

## Commands

From `src/Application/App/electron`:

```bash
./setup.sh              # install JS deps (setup.ps1 on Windows)
npm run dev             # Vite + Electron with DevTools
npm run typecheck       # svelte-check, warnings fail
npm test                # everything: node, vitest, svelte-check, pytest
npx vitest run          # renderer tests only
```

From the repo root:

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r src/Application/requirements.txt -r src/Application/requirements-dev.txt
.venv/bin/python -m pytest tests -q        # Python only
node --test tests/js/*.test.js             # JS only (list the files; a directory fails on Node 24)
node tests/acceptance/<name>.js <db copy>  # acceptance; usage is at the top of each script (chat.js is billed)
```

There is no linter. Packaging is covered in `src/Application/App/electron/BUILD_INSTRUCTIONS.md`.

## Testing

- **Never point tests or a dev run at the real library: copy it first.** To run the app against a copy, set `PREACHIT_CONFIG_DIR` to a folder holding a test `config.json` with `sermonFolder` (and `databaseLocation` for an older, unmanaged library).
- `tests/js` builds fixture databases with the Python migrations; `PREACHIT_PYTHON` picks the interpreter.
- Renderer tests stub `window.electronAPI`; wrap the stub in `ipcLike()` (`tests/renderer/helpers.ts`) so a `$state` proxy sent over the bridge fails as it does in the app.
- Chat tests never call Anthropic: use `tests/js/helpers/anthropic_stub.js`.

## Conventions

- **Never reference planning documents (plans, progress logs, design docs) in code comments, tests or docstrings**: they get deleted. Say what the code does and why in the comment itself. Link only to docs that stay (`README.md`, `BUILD_INSTRUCTIONS.md`, release notes).
- Most modules open with a comment on their design and rules. Read it before changing one, and keep it true.

## Where things are

- `src/Application/Indexer/`: the indexer (`sermon_indexer.py`) and schema migrations (`migrations/m000N_*.py`). The app runs it as a subprocess, passing JSON options that mirror the CLI flags (`--help` lists them).
- `src/Application/App/electron/src/main/`: the main process. `main.js` (window, IPC, spawning the indexer), `preload.js` (the `window.electronAPI` bridge), `db/queries/` (SQL, payload types in `types.js`), `library/` (file work, Inbox), `migration/` (**Reorganize library**), `chat/` (**Ask your library**).
- `src/Application/App/electron/src/utils/`: `databaseService.js` (the single SQLite connection) and `config.js`.
- `src/Application/App/electron/src/renderer/`: Svelte 5 (runes) + TypeScript. Screens in `views/`, generic components in `lib/components/` (shown at `#/kitchen-sink`), app-specific ones in `lib/domain/`, shared state in `lib/stores/`, design tokens in `styles/tokens.css`.

## Rules that span files

**Implemented twice, in Python and JS or in main and renderer.** Change both sides and the shared cases in `tests/fixtures/`:

- Library layout: `library_layout.py` and `main/library-layout.js` (`layout_cases.json`)
- Moved documents: `moved_documents.py` and `main/library/moved.js` (`moved_document_cases.json`)
- Chat availability: `main/chat/availability.js` (the authority) and `renderer/lib/chat.ts` (`chat_availability_cases.json`)
- Deriving a sermon's topics: `DERIVE_SQL` in `topics.py` and `main/db/topic-writes.js`
- Planned sermons (dated after today): `isPlanned` and `PLANNED_SQL` in `main/db/queries/common.js`. Worked out at each read, never stored.
- Schema version: a new migration also needs `REQUIRED_SCHEMA_VERSION` in `databaseService.js`

**Database**

- Read sermons through the `v_sermons` view, which applies user edits (`sermon_overrides`) and merged location names. User edits always win over file-system values, which win over Claude's, and they survive re-indexing.
- `sermons_fts` is an external-content index: a sermon's row must be removed with its old values and re-added around any change the index sees (`search_index.py`; `searchIndexRemove/Add` in the app). Search input reaches `MATCH` only through `main/db/fts.js`.
- Stored paths are relative to the sermon folder, with forward slashes. Resolve them with `resolveDocumentPath()` in the app.
- The database lives in OneDrive, which can replace the file under an open connection. Keep `journal_mode=DELETE`, and send database IPC through `handleDatabase` in `main.js`, which reconnects.
- Use the shared filter clause in `queries/common.js`, so that counts match the lists they link to.
- IPC that writes to the database goes in `WRITE_HANDLERS`, which are refused while the indexer or a file operation runs. Every channel must be in both main and the preload.

**Files**

- The app writes files only in a **managed** library (layout mode `managed`), and changes them only through `library.runOperation()`, which journals the change so it can be undone. Nothing overwrites a file. Any other library folder is the user's own and is only read.

**Secrets and the renderer**

- The Anthropic API key reaches the indexer only through the `ANTHROPIC_API_KEY` environment variable, never argv or the JSON options. The renderer never receives it (`publicConfig()`).
- No `innerHTML`/`{@html}`, no `style=` attributes (use `style:` directives), no `alert`/`prompt` (use toasts and `confirm()` from `lib/stores/dialogs.svelte`), no `unsafe-inline` in the CSP.
- Every animation not timed by a motion token needs a `prefers-reduced-motion` rule. Colors in `tokens.css` must pass AA contrast in both themes.

**Chat**

- A conversation's `messages` are kept exactly as sent and returned, thinking included, and are only ever appended to.
