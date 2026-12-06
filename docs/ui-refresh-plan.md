# Preach It: UI Refresh & Findability Plan

**Branch:** `ui-refresh-plan` · **Date:** 2026-12-05 · **Status:** Done: Phases 0–6 are built (2.3.0, schema v8) and go to `main` in PR #7; progress, decisions and acceptance results are in [ui-refresh-progress.md](ui-refresh-progress.md). The task checkboxes below were left as planned. Section 10 (backlog) is still open

This plan covers three things: what needs improving, a modern dark-first retheme, and a rebuild of Search, Scriptures and Categories/Themes so they can actually be used to find existing sermons. It is split into phases. Each phase leaves the app in a working state that could ship.

## Decisions already made

| Topic | Decision |
|---|---|
| Theme | Dark by default, with a light theme. Settings offers **Dark / Light / System**. |
| Database | Schema and indexer changes are allowed, including a re-index. A re-index must **not** require re-calling Claude for every sermon unless that is what we want. |
| Search priorities | **1. By scripture passage. 2. By topic or keyword in the text.** Date/location/series and facets come after. |
| Frontend stack | Left to the audit to decide. Decision: **Svelte 5 + Vite, renderer only** (rationale in §3.1). |

How the plan was built: five read-only audits ran in parallel, covering visual design and architecture, Search, Scriptures, Categories/Themes, and the remaining UX flows. Everything that measures data was measured against a copy of the real library: 264 sermons (11 archived), 578 themes, 46 categories, 1,911 scripture rows and 2,645 scripture links.

---

## 1. What's wrong today (the audit)

### 1.1 Four things that are broken, not just ugly

1. **Full-text search fails on every query.** The indexer creates `sermons_fts` as an **FTS5** table (`sermon_indexer.py:247-250`). The app's sql.js 1.13 build includes only FTS3/4, so every Full Text search throws `no such module: fts5`. The index is also **never populated**: there are no triggers or `rebuild`, so `sermons_fts_docsize` has 0 rows. And even when it works, it would index only `filename` and `summary`. No sermon body text is stored anywhere.
2. **Scripture lookup is a substring `LIKE` on a display string.** It fails in four ways:
   - Abbreviations return nothing: "Rom 8", "Eph 2:8", "1 Cor 13" and "Ps 23" all return 0.
   - Overlapping passages are missed: Romans 8:30 finds 1 sermon, but 6 actually cover that verse. John 3:17 finds 0 against 6 real overlaps.
   - Unrelated passages match: "John 3:1" also matches 1 John 3:1.
   - Results come back duplicated: "Romans 8" returns 69 rows for 51 sermons.
3. **Themes are unusable as a navigation tool.**
   - **476 of 578 themes (82%) are used by exactly one sermon.** Examples of the fragmentation: the idea of transformation is spread across 8 names, trust across 15, obedience across 14, and kingdom across 14.
   - The Themes view is a wall of about 577 chips with no filter box.
   - The count on a chip doesn't match what clicking it returns, because the click does a substring match. "Love" shows 3 and returns 15; "Grace" shows 1 and returns 12.
   - Categories have the same problem: 46 of them, with 26 used only once. Discipleship (78 sermons) is a catch-all.
4. **Data-safety bugs.**
   - Every time a document changes, the indexer's `INSERT OR REPLACE` (`sermon_indexer.py:717-735`) **wipes manual edits and archive state and assigns the sermon a new id**.
   - The app holds the whole database in memory and writes the whole file back on any edit. Editing while the indexer runs **overwrites the indexer's work**.
   - Archived sermons can't be found from the UI, so archiving is effectively one-way.

### 1.2 Navigation and UX
- **No "Open document" or "Reveal in Finder".** The app computes `absolute_path` (`databaseService.js:809`) but never uses it, and `shell` isn't imported in `main.js`. Opening the Word file is the most important action a pastor needs.
- **Every sidebar click re-reads the whole database from disk**, without awaiting and while racing the view's queries (`app.js:595`, `sermon-browser.js:1453`). Each view also fully resets: scroll position, search results and expanded state are lost. There is no back/forward history.
- **Sermons list:**
  - Date and location are hidden behind "More Info".
  - About 3 sermons fit on screen, because each card shows its full summary.
  - No sorting, filtering or total count.
  - Each page runs N+1 queries.
  - Sermons with a date but no location show "@ null".
- **Detail modal:**
  - No Esc, no prev/next, no back after jumping to another sermon in the series.
  - Edit closes the modal.
  - Edit can't change the title or tags, and can't clear the date.
  - Values aren't escaped in the edit fields.
- **Series** is buried behind a toggle; every group starts collapsed; counts include archived sermons.
- **Overview** shows static counts and top-5 lists that can't be clicked. It shows nothing time-based, such as recently preached.
- **Indexing:**
  - No Stop button, and Start isn't disabled while running.
  - No progress count.
  - A failed run still says "complete".
  - The console's JSON parser breaks when output arrives split across chunks.
- **Settings:**
  - Two save buttons that do different things.
  - Feedback uses `alert()`.
  - The DB picker can only choose a folder, not an existing DB file.
  - Placeholders show Windows paths on macOS.
  - There is no first-run flow.
- **No keyboard shortcuts at all.**

### 1.3 Visual design and code health
- **There is no design-token layer.** The renderer has 59 unique hex colours, 122 inline `style=""` attributes, 56 `.style.*` writes from JS, 17 font sizes, 13 shadows and about 16 different greys. `sermon-browser.css` uses no CSS variables.
- **Why it looks dated:**
  - Navy, tan and orange gradients.
  - Elements lift on hover with `translateY(-2px)`.
  - Subtitles in uppercase with wide letter-spacing.
  - About 55 emoji used as icons.
  - Material Design 1 alert colours.
- **Duplicated components:** three button systems, three input systems, five chip variants, about 25 dead CSS classes, and 15 `alert()`/`confirm()` calls.
- **Accessibility failures:**
  - Sidebar links can't be reached by keyboard (no `href`).
  - Clickable `div`/`span`/`tr` elements have no role or tabindex.
  - Focus outlines have been removed.
  - Contrast fails AA: #999 on white is 2.85:1, gold on white is 2.2:1, theme tags are 2.0:1.
- **Security:**
  - Titles, summaries and AI output go into the page through `innerHTML` without escaping.
  - There is no CSP.
  - No `setWindowOpenHandler`, so `target=_blank` opens a new Electron window.
- **Architecture:**
  - State is stored in the DOM, e.g. `overlay.dataset.sermonData`.
  - `app.js` and `sermon-browser.js` are coupled through `window.*` globals.
  - There are 32 inline `onclick=` strings.
- **Other bugs:**
  - Missing `>` on `<main>` (`sermon-browser.js:46`).
  - The nav highlight jumps to Overview after indexing (`app.js:626`).
  - `exportReport` and `openBrowserExternal` call methods that don't exist.
  - `_get_default_prompt_template()` isn't defined (`sermon_indexer.py:102`).
  - `bible_books` is missing Song of Solomon, has separate Psalm and Psalms rows, and its NT `sort_order` restarts at 1.
  - Startup flashes a dark window before the light UI paints.
- **Unused dependencies:** `chart.js`, `axios`.

### 1.4 Data facts that shape the design
- `summary` is filled for 100% of sermons (about 490 characters). `additional_metadata` holds `tone` and `application_points`. The quality of each scripture reference's `context` sentence is good and worth showing in results.
- Scripture reference strings are clean, because Claude normalises them. There are no abbreviations or unknown books. Problems:
  - 16 rows have chapter NULL, from cross-chapter ranges and bare book names.
  - Psalm and Psalms are split into two books.
  - 79% of `scriptures` rows are used by just one sermon, so a table keyed on reference text adds nothing.
- Most-cited chapters: Romans 8 (51 sermons), Hebrews 4 (32), Romans 5 (30), Ephesians 2 (30). Ten books have no references at all.
- The primary-passage flag is unreliable: 23 sermons have none and 4 have two.
- **A sermon preached twice appears as two documents.** The schema stores one date and one location per document, and archiving is mostly used to hide these duplicates. See the backlog item on preachings (§10).
- Location is dominated by "OGBC" (224), which also appears under variants such as "Oak Grove Baptist Church" and "OGBC (online service)".

---

## 2. Target experience (summary)

- **One global search, opened with ⌘K from anywhere**, searching as you type.
  - It recognises scripture references in the query ("Rom 8", "Jn 3:16-21") and shows **sermons that preach from that passage** first.
  - Below that come ranked full-text matches with highlighted snippets.
  - Filters: date, location, series, book. Results stay put when you navigate away and come back.
- **A Scriptures view built for a pastor:**
  - A 66-book grid shaded by how often each book has been preached.
  - Click a book to get its chapters with counts, then a chapter to get its sermons.
  - A passage box that finds **overlapping** passages, ranked main text → reading → supporting → mention, with the context sentence shown on each result.
- **Topics** replaces Categories and Themes:
  - Built on a consolidated vocabulary of about 60–120 topics with aliases.
  - Topics can be combined: filter as you type, multi-select AND/OR, and related topics.
  - Every tag anywhere in the app is clickable.
- **Sermons as a dense, sortable table**, with a **detail pane on the right**:
  - Main actions: **Open document** and **Reveal in Finder**.
  - Arrow keys move through the list. Edits are made in place and **survive re-indexing**.
- **A modern, dark-first look:** one token-based theme, an SVG icon set, consistent components, keyboard-friendly, AA contrast.

---

## 3. Architecture decisions

### 3.1 Renderer: Svelte 5 + Vite (TypeScript), renderer only
- **Rewriting is unavoidable anyway.** The retheme means touching every template, because 122 inline styles and the colours are baked into HTML strings.
- **Svelte fixes the top problems by how it works:**
  - `{}` interpolation escapes by default, which fixes the innerHTML injection.
  - Component-scoped styles sit on top of global tokens, which fixes the duplicated CSS systems.
  - Stores replace state held in the DOM and the `window.*` coupling.
  - Its compiled output is small vanilla JS with no virtual-DOM runtime.
- **What stays the same:** `main.js` and the narrow `preload.js` contract. In `main.js` only the window loading changes (`loadURL` of the dev server vs `loadFile` of the built output), plus the additions below: `setWindowOpenHandler`, theme and open-document IPC.
- **Fallback if a build step is unwanted:** vanilla ES modules plus a vendored copy of **lit-html**, which also escapes by default. Plain `innerHTML` strings are not an option.
- **TypeScript** in the renderer, with shared types for IPC payloads in `src/shared/ipc-types.ts`, so the agent doing the work catches IPC shape mismatches at build time.
- **Icons:** `lucide-svelte` (MIT). **Fonts:** the system UI stack (SF Pro / Segoe UI). Reading text such as summaries and context sentences optionally uses a serif stack (`"Iowan Old Style", Georgia, serif`). No web fonts, which keeps the CSP simple.

### 3.2 Database access: `better-sqlite3` in the main process (replacing sql.js)
**Why switch.** One change fixes three separate problems:
1. **FTS5** with `bm25()`, `snippet()` and `highlight()`, matching the Python indexer. Python's bundled SQLite 3.54 already supports FTS5, and an FTS version mismatch between the two is the root cause of search failing today.
2. **Row-level writes** instead of re-serialising the whole file on every edit.
3. **Safe concurrent use with the indexer.** Use `busy_timeout` and short transactions, and stop overwriting the indexer's writes with a stale in-memory copy.

**Cost.**
- It's a native module that has to be rebuilt per Electron version and platform. electron-builder's `npmRebuild` handles this. Windows x64 builds on Windows; mac builds arm64.
- Needs `asarUnpack` for the `.node` file. electron-builder normally detects this.

**Required settings.**
- Keep **`journal_mode=DELETE`**, not WAL. The database lives in OneDrive, and WAL's `-wal`/`-shm` sidecar files sync badly.
- Set `busy_timeout=5000`.
- Open the connection once at startup and again on config change. After the indexer exits, emit a `db-changed` event so views refresh.

**Fallback if native modules prove painful:** use FTS4 with the porter tokenizer in both Python and sql.js, and compute BM25 in JS from `matchinfo('pcnalx')`. The Search audit prototyped this: about 30 ms to build and about 1 ms per query. Keep the query layer behind one interface so either backend works.

**Do this together with the switch:** upgrade Electron from 27, which is long out of support, to the current stable release. The native-module ABI makes them one change.

### 3.3 Schema migrations
- Add a `schema_version` table and ordered migration functions in Python (`src/Application/Indexer/migrations/`), following the pattern of `path_migration.py`: idempotent, with a backup first.
- The indexer runs migrations on startup.
- The app checks `schema_version`. If it is older than the app requires, it offers to run "Upgrade database", which spawns the indexer with `--migrate-only`. The app never writes migrations itself.

### 3.4 Indexer run modes (to avoid re-calling Claude)
Add these flags:
- `--migrate-only`
- `--rebuild-search`: re-extract body text from the .docx files and rebuild FTS. No Claude.
- `--reparse-scripture`: rebuild `scripture_refs` from stored raw references. No Claude.
- `--reanalyze [--only scripture-roles|topics]`: an optional pass that does call Claude.

Keep `--reindex` as the "everything" option.

### 3.5 Edits must survive re-indexing
- Replace `INSERT OR REPLACE` with `INSERT … ON CONFLICT(filepath) DO UPDATE`. This keeps `id`, `archived` and the join rows stable.
- Store user edits in **`sermon_overrides(sermon_id, field, value, updated_at)`**. The indexer never writes this table. Reads go through a view `v_sermons` that uses `COALESCE(override, indexed)` for title, summary, preached_date and preached_location.
- User-assigned topics live in `sermon_topics` rows with `source='user'`. The indexer deletes and re-inserts only `source='ai'` rows.

---

## 4. Visual design system

### 4.1 Tokens
All tokens live in `src/renderer/styles/tokens.css`. Primitive values come first, then semantic aliases under `[data-theme="dark"]` and `[data-theme="light"]`. "System" resolves through `prefers-color-scheme` and `nativeTheme.themeSource`. Set `color-scheme` so scrollbars and native controls match. Don't use `light-dark()`; it isn't needed and isn't available until the Electron upgrade.

| Group | Tokens |
|---|---|
| Surface | `bg-app`, `bg-surface`, `bg-raised`, `bg-sunken`, `bg-hover`, `bg-selected`, `scrim` |
| Border | `border-subtle`, `border-default`, `border-strong` |
| Text | `text-primary`, `text-secondary`, `text-tertiary`, `text-disabled`, `text-on-accent` |
| Accent | `accent`, `accent-hover`, `accent-subtle`, `accent-fg`, `focus-ring` |
| Status | `success`, `warning`, `danger` and `info`, each with `-fg`, `-bg` and `-border` |
| Entity hues | `scripture`, `topic`, `series`, `location` (chip colours, consistent across the app) |
| Type | `font-sans`, `font-serif`, `font-mono`. Scale: 11/12/13/14/16/18/22/28. Weights 400/500/600. Line-heights. |
| Space | 4px grid: 0, 2, 4, 8, 12, 16, 20, 24, 32, 40, 48 |
| Radius | `sm 4`, `md 6`, `lg 10`, `full` |
| Elevation | Dark mode uses lighter surfaces plus a 1px border. Shadows only in light mode. |
| Motion | `fast 120ms`, `base 180ms`, standard easing. `prefers-reduced-motion` sets these to 0. |
| Layout | `sidebar-w 232`, `sidebar-w-collapsed 56`, `header-h 52`, `detail-pane-w 440`, `content-max 1200` |

**Starting palette** (contrast must be verified at ≥ 4.5:1 for body text in the implementation):

| Token | Dark | Light |
|---|---|---|
| bg-app | `#0F1115` | `#F6F5F2` |
| bg-surface | `#161A20` | `#FFFFFF` |
| bg-raised | `#1D222A` | `#FFFFFF` |
| border-default | `#2A313B` | `#E2DED6` |
| text-primary | `#E7E9EC` | `#1B1F24` |
| text-secondary | `#A7AFBA` | `#4E5662` |
| accent | `#D9A86C`: brand gold, kept for continuity and now used as an accent, not a gradient | `#8F5F24` |
| scripture hue | `#7FA7F5` | `#2F5FB8` |
| topic hue | `#5FC4B0` | `#1F7A6B` |
| series hue | `#B49AF0` | `#6A4BB5` |

**Look and feel:**
- Flat surfaces, 1px borders, no gradients, no hover lift.
- Use emphasis sparingly: only the primary action and the selection use the accent colour.
- Generous line-height for reading summaries.
- Tabular numerals for dates and counts.
- Sentence-case headings (no uppercase tracking).

### 4.2 Component inventory
These are built once, in `src/renderer/lib/components/`:

- **Shell:** `AppShell`, `Sidebar` (collapsible, keyboard-reachable, with a status footer showing last indexed / DB status), `TopBar` (global search trigger, page title, page actions), `SplitView` (list plus a resizable detail pane that becomes a drawer below 1100px).
- **Inputs:** `Button` (primary, secondary, ghost, danger, icon with a required `aria-label`), `TextField`, `SearchField`, `Select`, `Textarea`, `Checkbox`, `Radio`, `Switch`, `SegmentedControl` (theme setting, sort), `DateRangePicker` (years and ranges), `Combobox` (multi-select with type-ahead, used for topic, location and series filters).
- **Display:** `Chip`/`Tag` (entity hue, optional count, clickable, removable), `Badge`, `StatTile`, `Card`, `ListRow`, `DataTable` (sortable headers, keyboard row navigation, sticky header), `Disclosure`, `Tabs`, `Breadcrumbs`, `Kbd`, `Highlight` (renders snippet marks safely), `HeatCell`.
- **Feedback:** `Toast` (replaces every `alert()`), `ConfirmDialog` (replaces every `confirm()`), `Dialog` (focus trap, Esc, `role="dialog"`), `InlineAlert`, `EmptyState`, `Skeleton`, `ProgressBar`, `Spinner`.
- **Domain:** `SermonRow`, `SermonCard` (compact, used in search results), `SermonDetail`, `PassageMatch` (reference, role badge, context), `BookGrid`, `ChapterStrip`, `TopicList`, `FacetPanel`, `LogConsole`, `FolderTreeChecklist`.

### 4.3 Accessibility baseline
- Every interactive element is a real `button` or `a href`, or carries a role and tabindex.
- Visible `:focus-visible` rings.
- AA contrast in both themes.
- `aria-expanded` on disclosures.
- Live region for search result counts.
- Full keyboard paths for search → result → detail → open document.

---

## 5. Redesigned feature specs

### 5.1 Global search (priority 1 and 2)

```
┌──────────────────────────────────────────────────────────────────────────┐
│ 🔍  rom 8 suffering                                     ⌘K  [Filters ▾]  │
├──────────────────────────────────────────────────────────────────────────┤
│ PASSAGE  Romans 8 · 51 sermons                       [Open in Scriptures]│
│  ● Main text   Hope in Suffering            Mar 12 2023 · OGBC · Romans  │
│     Romans 8:18-30 — "Paul contrasts present suffering with future…"     │
│  ● Supporting  The Spirit Who Helps         Jun 02 2024 · OGBC           │
│     Romans 8:26 — "Used to show the Spirit intercedes…"                  │
│  … show all 12 passage matches that also mention "suffering"             │
├──────────────────────────────────────────────────────────────────────────┤
│ TOPICS  [Suffering 9] [Hope 14]    SERIES  [Victory: In Battles]         │
├──────────────────────────────────────────────────────────────────────────┤
│ TEXT MATCHES · 23                               Sort: Relevance ▾        │
│  When God Seems Silent        Oct 2021 · OGBC · Psalm 13                 │
│   …the «suffering» of the righteous is not the end of the story…         │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Entry points:**
  - ⌘K / Ctrl+K opens a command-palette overlay from anywhere. ↑/↓ moves through results, ↵ opens the detail, ⌘↵ opens the .docx.
  - A full Search page has the same query plus a filter rail and paged results.
- **Search as you type** with a 150ms debounce. The query, filters and scroll position persist in a store.
- **Parsing the query:**
  1. Try the scripture parser (shared with the indexer, §5.2) on the start of the query. A match produces a **Passage** section using the overlap query; any remaining words further filter those passage results.
  2. The rest of the query goes to FTS5:
     - Words are ANDed.
     - The last word gets prefix matching (`term*`).
     - `"quoted phrases"`, `-exclude` and `OR` are supported.
     - All other input is sanitised into quoted tokens, so stray punctuation can't cause a syntax error.
  3. If there are no results, retry with OR and show "Did you mean" suggestions from the FTS vocabulary (`fts5vocab`).
- **Ranking:** `bm25(sermons_fts, title 10, scriptures 6, topics 5, summary 3, application_points 2, series 2, body 1)`, with a small boost for recency.
- **Each result shows:** title, date, location, series, primary passage, a `snippet()` with highlighted matches, and a "matched in: body / summary / topic" hint.
- **Filters:**
  - Year or date range, location (normalised), series, testament or book, topic.
  - Include archived: off by default, shown with an archived badge when on.
  - Sort: Relevance, Newest, Oldest.
- **Entity chips** show topic and series names that match the query. Clicking one opens Topics or Series with it pre-selected.
- **Backend:** one IPC call, `search:query({q, filters, sort, limit, offset})`, returns `{passage: {ref, hits[]}, text: {hits[], total}, entities: {topics[], series[]}, facets}`. Tags and passages are fetched with one grouped query (`GROUP_CONCAT`), so there is no N+1.

### 5.2 Scriptures (priority 1)

```
┌ Scriptures ───────────────────────────────── [ Find passage: Jn 3:1-21 ]┐
│ OLD TESTAMENT                       NEW TESTAMENT                       │
│ ▢Gen 12 ▢Exod 4 ▢Lev 1 ▢Num 2 …     ▣Matt 41 ▣Mark 18 ▣Luke 29 ▣John 52…│
│ (shaded by sermon count; empty books dimmed; main-text count as number) │
├─────────────────────────────────────────────────────────────────────────┤
│ Romans › Chapter 8                                                      │
│ Chapters  1 2 3 4 [5] 6 7 [8] 9 10 11 12 13 14 15 16   (heat strip)     │
│ Verse coverage ▁▃▅█▇▅▃▁…   (optional)                                   │
│ PREACHED FROM THIS PASSAGE (main text) · 6                              │
│ ALSO CITED IN · 45     [role badges, matched refs, context sentence]    │
└─────────────────────────────────────────────────────────────────────────┘
```

- **Book grid:** all 66 books in canonical order. Each cell shows the number of distinct sermons and the number of main-text sermons. Books with no sermons are dimmed, which also shows coverage gaps.
- **Book page:** a chapter heat strip, then "sermons preaching from this book" (main texts first).
- **Chapter and passage page:** the overlap query (below), with two groups: **Preached from this passage** (role main or reading) and **Also cited in**.
- **Each result shows:**
  - the matched reference(s) and a role badge: Main text, Reading, Supporting or Mention;
  - the `context` sentence;
  - date, series and the sermon's other main texts.
- **Breadcrumbs** (Scriptures › Romans › 8) and history-aware Back.
- **All counts exclude archived sermons**, so a count always matches what you get when you click it.

**Schema** (migration plus re-parse, no Claude):
```sql
-- bible_books fixed: id 1..66 canonical, testament 'OT'|'NT', chapter_count; add Song of Solomon; one Psalms row
CREATE TABLE book_aliases(alias TEXT PRIMARY KEY COLLATE NOCASE, book_id INTEGER NOT NULL REFERENCES bible_books(id));
CREATE TABLE scripture_refs(
  id INTEGER PRIMARY KEY, sermon_id INTEGER NOT NULL REFERENCES sermons(id) ON DELETE CASCADE,
  book_id INTEGER, chapter_start INTEGER, verse_start INTEGER, chapter_end INTEGER, verse_end INTEGER,
  start_idx INTEGER, end_idx INTEGER,           -- book*1e6 + chapter*1e3 + verse; chapter-only → 000..999
  role TEXT CHECK(role IN ('main','reading','supporting','mention')),
  display TEXT, raw TEXT, context TEXT, ordinal INTEGER);
CREATE INDEX ix_ref_range  ON scripture_refs(start_idx, end_idx);
CREATE INDEX ix_ref_bookch ON scripture_refs(book_id, chapter_start, chapter_end);
```

**Overlap query** (`:qs`/`:qe` come from the parsed input):
```sql
SELECT s.id, s.title, s.preached_date,
       MAX(CASE r.role WHEN 'main' THEN 3 WHEN 'reading' THEN 2 WHEN 'supporting' THEN 1 ELSE 0 END) AS role_w,
       MAX(MIN(r.end_idx,:qe) - MAX(r.start_idx,:qs) + 1) * 1.0 / (:qe - :qs + 1) AS coverage,
       json_group_array(json_object('ref',r.display,'role',r.role,'context',r.context)) AS matches
FROM scripture_refs r JOIN v_sermons s ON s.id = r.sermon_id AND s.archived = 0
WHERE r.start_idx <= :qe AND r.end_idx >= :qs
GROUP BY s.id ORDER BY role_w DESC, coverage DESC, s.preached_date DESC;
```

**Parser** (Python at `Indexer/scripture_parser.py`, ported to TypeScript at `renderer/lib/scripture.ts`).
- Both read their aliases from `book_aliases` and share one fixtures file, `tests/fixtures/scripture_cases.json`.
- **Formats:**
  - `B C`, `B C:V`, `B C:V-V`, `B C:V-C:V`, `B C-C`
  - comma lists (`51:2,7`), stored as multiple rows
  - en-dashes, `a`/`b` suffixes, `ff`
- **Book names:**
  - Psalm/Psalms map to one book.
  - Single-chapter books: "Jude 3" means verse 3.
  - Roman numerals and ordinals: "I Cor", "First John".
  - Abbreviations: Rom, Ro, Jn, Jhn, Gen, Ps, Psa, 1Co, 1 Cor, SoS…
- If a reference can't be parsed, keep it in `raw` with NULL indexes and log it. Never drop it silently.

**Prompt changes:**
- Return `role` instead of `primary`.
- Keep parenthetical references as `mention` instead of dropping them.
- Stop splitting cross-chapter ranges.
- If no `main` comes back, promote the first title or heading reference.

**Existing data:** existing data migrates with no Claude calls. `primary` becomes `main`; everything else becomes `supporting`. Real roles need the optional `--reanalyze --only scripture-roles` pass, which costs one Claude call per sermon; the user decides when to run it.

### 5.3 Topics (replaces Categories and Themes)

```
┌ Topics ──────────────────────────┬──────────────────────────────────────┐
│ [ filter topics…          ]      │ Selected: [Trust ×] [Suffering ×]    │
│ Group by: Category ▾  A–Z  Count │ Match: (•) All  ( ) Any   + text …   │
│ ▾ God's Character                │ 7 sermons                            │
│    Sovereignty ········· 14      │  Hope in Suffering    Mar 2023 · OGBC│
│    Faithfulness ········ 19      │  …                                   │
│ ▾ Suffering & Trust              │ Related: [Perseverance 5] [Prayer 3] │
│    Trust ··············· 24 ✓    │                                      │
│    Suffering ··········· 9  ✓    │                                      │
└──────────────────────────────────┴──────────────────────────────────────┘
```

- **Left pane:**
  - Filter-as-you-type list of canonical topics with live counts. Group by category, or switch to A–Z or by-count.
  - Topics with zero matches under the current selection are hidden.
- **Right pane:**
  - Results update in place.
  - Multi-select: AND by default, with an OR toggle. Selected topics show as removable pills.
  - An optional text query, plus book and date facets.
  - "Related topics", ranked by co-occurrence.
- **Every topic, category, series and location chip in the app is clickable** and opens the relevant view pre-filtered.

**Schema:**
- `topics(id, name, slug, parent_id, description)`. Parents are a fixed taxonomy of about 12–15 categories, for example:
  - Gospel & Salvation
  - God's Character
  - Christ
  - Holy Spirit
  - Discipleship & Obedience
  - Prayer & Worship
  - Suffering & Trust
  - Church & Community
  - Family & Relationships
  - Spiritual Warfare
  - Kingdom
  - Last Things
  - Identity in Christ
- `topic_aliases(alias PK COLLATE NOCASE, topic_id)`.
- `sermon_topics(sermon_id, topic_id, rank, source 'ai'|'user')`.
- `sermon_raw_themes(sermon_id, raw)` keeps the original AI output, so terms can be re-mapped without calling Claude again.

**Consolidation** (one-off, reviewed by you):
1. `Indexer/tools/consolidate_topics.py` sends all 578 themes and 46 categories, with their counts, to Claude in a single call. It writes a **proposal file**, `topic_proposal.json`, containing the vocabulary, the parent for each topic, and old term → 1–2 canonical topics.
2. **You review and edit the proposal** in a simple review screen (merge, rename, re-parent), or edit the JSON directly.
3. Applying it populates `topics`, `topic_aliases` and `sermon_topics` (`source='ai'`) from `sermon_raw_themes`. No document re-analysis is needed.

**Keeping new data clean:**
- The prompt receives a `{topics}` placeholder listing the vocabulary. It must pick 2–4 topics and 1 parent category from that list, with no "X and Y" compound topics.
- It may return at most one `new_topic_suggestions` entry. That entry goes into a review queue (`topic_suggestions` table, shown as a badge in Settings › Topics) and is not created automatically.
- The indexer maps names through `topic_aliases`. Names it doesn't recognise are queued, not inserted.

**Topic admin** (Settings › Topics):
- Rename, merge (records an alias), re-parent, delete.
- Approve or reject queued suggestions.

### 5.4 Sermons, Detail, Series, Overview
- **Sermons:**
  - A dense `DataTable` with columns Date · Title · Main text · Series · Location · Topics. Headers sort.
  - A filter bar for year, location, series, book, topic and include archived, plus a total count.
  - All 264 rows load into memory and filter on the client. Virtualise only if the library grows past about 2k rows.
- **Detail pane** (on the right of a `SplitView`):
  - Header: title, date, location and series with part number.
  - **Primary actions:** Open document (⌘O) and Reveal in Finder/Explorer.
  - Sections: summary, main texts (expanded), sermon points (expanded), all scriptures with roles and context, topics, other sermons in the series (prev/next within the series).
  - ↑/↓ moves through the list; Esc closes the pane.
  - **Inline edit:** title, date (clearable), location (combobox of known locations), summary and topics. Saves to `sermon_overrides` / `sermon_topics(source='user')` and shows an "Edited" indicator. The pane stays open after saving.
  - Archive/Unarchive shows a toast with an Undo button.
- **Series:**
  - A top-level nav item. Series cards are grouped by prefix ("Through Books", "Topics", "Holidays") and show the date range, sermon count and books covered.
  - The series page shows an ordered list, with ordering by `series_order` and then date.
- **Overview:**
  - Quick search, plus recently preached (last 8).
  - "This week in past years".
  - Sermons per year (a small bar chart).
  - A Bible coverage mini-grid that links to Scriptures.
  - Index status: last indexed, and N new or changed files since then (if detectable).
  - A proper first-run empty state.

### 5.5 Indexing, Settings and onboarding
- **Indexing:**
  - Start and Stop buttons, with Start disabled while a run is active.
  - Progress shown as N/M from structured JSON-lines events emitted by the indexer: `{"event":"progress","done":n,"total":m,"file":…}`.
  - The run is a failure if the exit code is non-zero.
  - An end-of-run summary: new, updated, skipped and errored files.
  - A collapsible log console that parses output line by line, not chunk by chunk.
  - Mode selector: Normal / Rebuild search / Re-parse scripture / Full re-index.
- **Settings:** a single page with sections and auto-save, with a toast as feedback:
  - Appearance (theme)
  - Library (folder, series folders)
  - Database (pick an existing DB file or create a new one)
  - AI (key, model, prompt)
  - Topics (admin)
  - About
- **Platform-correct placeholders.**
- **API key:** stored with Electron `safeStorage` instead of plain text, if available.
- **First run:** a three-step flow: choose sermon folder → mark series folders → index → land in Overview.
- **Keyboard shortcuts:**
  - ⌘K search, ⌘F focus page filter
  - ⌘1–⌘6 switch views, ⌘[ / ⌘] back and forward
  - ⌘O open document, Esc close
  - Mouse back and forward buttons are wired to history.

---

## 6. Phased implementation plan

Each phase ends with acceptance checks. Wherever possible, run them against a **copy** of the real DB in the scratchpad, never the OneDrive original. Bump the app version at each phase.

### Phase 0: Quick wins and data safety (existing renderer, about 1 day)
Small fixes to the current app that remove data-loss risk now and deliver the single most-wanted action.
- [ ] **0.1** Fix the indexer: `INSERT OR REPLACE` → `INSERT … ON CONFLICT(filepath) DO UPDATE`. Keep `id` and `archived`, and stop deleting join rows unless they are being re-analysed (`sermon_indexer.py:717-760`).
- [ ] **0.2** Define the missing `_get_default_prompt_template()` (`sermon_indexer.py:102`).
- [ ] **0.3** Add `shell` IPC: `open-document(absolute_path)` → `shell.openPath`, and `reveal-document` → `shell.showItemInFolder`. Expose both in `preload.js` and add the two buttons to the current detail overlay.
- [ ] **0.4** Block sermon edits and archiving while the indexer is running; disable the buttons and add a tooltip. Reload the DB after the indexer exits.
- [ ] **0.5** Stop re-opening the DB on every nav click (`app.js:595`, `sermon-browser.js:1453`); open it at startup and on config save only.
- [ ] **0.6** Add `setWindowOpenHandler` that sends links to `shell.openExternal`.
- [ ] **0.7** Fix the `<main` missing `>` and the indexer "complete on failure" status. Add a Stop button.

**Acceptance:**
- Editing a summary and touching the .docx, then re-indexing, keeps the sermon's id and archived state. (The summary edit itself is fully protected in Phase 1 via overrides; note this in the release notes.)
- Open document launches Word.
- Clicking through all nav items does not re-read the DB file (check by logging).

### Phase 1: Data platform (backend only, no new UI; about 3–5 days)
- [ ] **1.1 Electron upgrade and better-sqlite3 spike.** Upgrade Electron to current stable, then swap sql.js for `better-sqlite3` behind the existing `DatabaseService` method signatures.
  - Verify `npm run dev` and `npm run build:mac` (signed, hardened runtime) work.
  - Record the Windows build steps in `BUILD_INSTRUCTIONS.md`.
  - **Decision gate:** if packaging the native module becomes a sink of more than about one day, switch to the FTS4 fallback (§3.2) and continue.
- [ ] **1.2 Migration framework.**
  - `schema_version`, `Indexer/migrations/`, and an `--migrate-only` flag.
  - Back up the DB before migrating.
  - The app shows an "upgrade database" prompt when the schema is older than it requires.
- [ ] **1.3 `sermon_overrides` table and `v_sermons` view.** All app reads go through the view. `updateSermon` writes overrides.
- [ ] **1.4 Fix `bible_books`.**
  - 66 canonical rows with `chapter_count`; add Song of Solomon; merge Psalm into Psalms; IDs in canonical order.
  - Seed `book_aliases` with about 400 aliases.
- [ ] **1.5 Scripture parser.** Python module plus a TypeScript port, with a shared `scripture_cases.json` fixture of at least 120 cases, covering every format in §5.2 and every distinct shape found in the real DB.
- [ ] **1.6 `scripture_refs` table and backfill migration.** Map the 1,911 existing strings into it with no Claude calls; `primary` becomes `main`.
  - Report rows that couldn't be parsed (expected: about 0–5).
  - Replace the `scriptures` and `sermon_scriptures` tables as the source of truth. Keep the old tables for one release, then drop them.
- [ ] **1.7 Body text and FTS5.**
  - Add `sermon_text(sermon_id, body)`, with the footer stripped.
  - Rebuild `sermons_fts` as FTS5 with `tokenize='porter unicode61'` and `prefix='2 3'`. Columns: title, summary, topics, scriptures, application_points, series, body. External content comes from a `v_search_docs` view.
  - Run `rebuild` at the end of every indexer run.
  - `--rebuild-search` re-extracts body text without calling Claude.
- [ ] **1.8 Query layer** (`src/main/db/queries/*.ts|js`):
  - `searchUnified`
  - `scripturePassage(qs, qe)`
  - `bookStats()` / `chapterStats(book)`
  - `listSermons({filters, sort})`, returning all rows with grouped tags
  - `getSermonDetail(id)`
  - `listSeries()`, `listLocations()`
  - stats for the Overview
  - All of these filter archived sermons consistently and avoid N+1 queries.
  - Exposed as typed IPC (`search:*`, `scripture:*`, `sermons:*`, `series:*`, `stats:*`).
- [ ] **1.9 Indexer prompt and structure updates.**
  - Scripture `role` with mentions kept and no range splitting.
  - JSON-lines progress events.
  - Run modes from §3.4.
- [ ] **1.10 Tests** (this introduces the repo's first tests, on purpose and kept small):
  - `pytest` for the parser, the migrations (against a fixture DB built from a schema dump plus about 20 synthetic sermons), and upsert/overrides.
  - `node --test` for the TS parser (shared fixtures) and the query layer against the same fixture DB.
  - Add `npm test` and document it in CLAUDE.md.

**Acceptance**, run against the DB copy with a node script:
- "Rom 8:30" finds the 6 overlapping sermons.
- "Jn 3:17" finds 6.
- "John 3:1" does not match 1 John.
- "Romans 8" returns 51 distinct sermons, sorted main-first.
- FTS queries "forgivness" (a misspelling), "prodigal son" and "faith works" return ranked hits with snippets.
- Book stats total 66 books with Psalms merged.
- Every count equals the number of results its click would return.

### Phase 2: New renderer foundation and retheme (about 5–7 days)
- [ ] **2.1 Scaffold** Svelte 5 + Vite + TS at `src/renderer/`, moving the old renderer to `src/renderer-legacy/`.
  - Vite `base: './'`, `outDir: 'renderer-dist'`.
  - `main.js`: dev uses `loadURL(VITE_DEV_SERVER_URL)`, production uses `loadFile('renderer-dist/index.html')`.
  - Update `files` in the electron-builder config and add `vite build` to `build:mac` and `build:win` (`prebuild` does not run for those).
  - **Feature flag:** a `uiVersion` config / `--legacy-ui` keeps the old UI reachable until Phase 3 ships.
- [ ] **2.2 Strict CSP meta tag:**
  - Production: `default-src 'self'; style-src 'self'; img-src 'self' data:`.
  - Dev: allow inline styles and the Vite websocket.
- [ ] **2.3 Theming.**
  - `tokens.css` (§4.1); a `theme` value in config (`dark` | `light` | `system`, default `dark`).
  - `main.js` sets `nativeTheme.themeSource` and a `BrowserWindow.backgroundColor` that matches the theme before first paint (fixes the flash).
  - `color-scheme` is set.
- [ ] **2.4 Component library** (§4.2). Build a hidden `/#/kitchen-sink` dev route that renders every component in both themes, used for visual QA.
- [ ] **2.5 App shell and routing.**
  - A hash router store with history (Back/Forward, mouse buttons).
  - Sidebar items: Overview, Search, Scriptures, Topics, Sermons, Series, plus Indexing and Settings at the bottom. Collapsible to icons.
  - Lucide icons; "Preach It" branding.
  - Per-route state is kept in stores, so views don't reset.
- [ ] **2.6 Port, using the new data layer:** Sermons table with detail pane (§5.4, including Open and Reveal, inline edit through overrides, archive with Undo), Series, Indexing (§5.5) and Settings (§5.5, including Appearance).
- [ ] **2.7** Remove `chart.js` and `axios`. Replace all `alert`/`confirm` calls with toasts and dialogs. Add the keyboard shortcuts.

**Acceptance:**
- Both themes pass an AA contrast check on tokens (automated script over the token pairs).
- All flows can be done by keyboard only.
- No `innerHTML` with interpolated data anywhere in `src/renderer/` (grep check).
- `npm run build:mac` produces a working DMG.
- The legacy UI is still reachable with the flag.

### Phase 3: Search and Scriptures UI, the priority features (about 4–5 days)
- [ ] **3.1** ⌘K palette and the full Search page (§5.1): passage section, text results with highlighted snippets, entity chips, filters, sort, a "did you mean" retry, and persisted state.
- [ ] **3.2** Scriptures view (§5.2): book grid, book page with chapter heat strip, chapter/passage page with role-grouped results, breadcrumbs, and a passage box using the TS parser.
- [ ] **3.3** Optional verse-coverage ribbon on the chapter page.
- [ ] **3.4** Make every scripture reference anywhere in the app (detail pane, results) clickable, opening the Scriptures passage page.
- [ ] **3.5** **Switch the default to the new UI.** Keep `--legacy-ui` for one release. Bump the version to **2.0.0**.

**Acceptance:**
- The acceptance queries from Phase 1, typed into ⌘K, return correct results in under 100ms.
- "Rom 8 suffering" shows passage matches narrowed by text.
- Typing "forgiv" shows results within one debounce.
- Leaving Search and coming back restores the query, results and scroll position.

### Phase 4: Topics consolidation and Topics UI (about 3–4 days, including your review time)
- [ ] **4.1** Migration: `topics`, `topic_aliases`, `sermon_topics`, `sermon_raw_themes` (backfilled from the current themes and categories), `topic_suggestions`.
- [ ] **4.2** `consolidate_topics.py` produces `topic_proposal.json`. **⏸ Pause for your review**; this is the one point that needs your input.
- [ ] **4.3** Apply the approved proposal. Re-point everything. Retire the `themes` and `categories` tables after one release.
- [ ] **4.4** Topics view (§5.3): filterable grouped list, multi-select AND/OR, in-place results, related topics, text and facet combination.
- [ ] **4.5** Settings › Topics admin (rename, merge, re-parent, suggestion queue). Topic editing in the detail pane (`source='user'`).
- [ ] **4.6** Indexer prompt `{topics}` injection and alias mapping; unknown names go to the queue.
- [ ] **4.7** Add topics to the FTS `topics` column and the Search entity chips.

**Acceptance:**
- No topic is used by only one sermon unless you deliberately kept it.
- The vocabulary is ≤ 150 topics.
- Selecting Trust + Suffering returns the AND set, and its count matches the list.
- Re-indexing a changed document keeps `source='user'` topics.

### Phase 5: Library UX polish (about 3 days)
- [ ] **5.1** Overview dashboard (§5.4).
- [ ] **5.2** Location normalisation: a `locations` alias table (merging "OGBC", "Oak Grove Baptist Church" and the online variant), with a combobox in edit.
- [ ] **5.3** First-run onboarding flow; database file picker (open existing / create new); API key through `safeStorage`.
- [ ] **5.4** An empty, loading and error state for every view, reviewed one by one.
- [ ] **5.5** `prefers-reduced-motion`; a final AA audit; a screen-reader pass on the main flows.

### Phase 6: Cleanup and docs (about 1 day)
- [ ] **6.1** Delete `src/renderer-legacy/`, the old tables (`scriptures`, `sermon_scriptures`, `themes`, `categories` and their joins), `processManager.js` if still unused, and dead preload APIs.
- [ ] **6.2** Update `CLAUDE.md`, `README.md` and `BUILD_INSTRUCTIONS.md`:
  - new stack, commands (`npm test`, the Vite dev flow), schema and migrations, indexer modes;
  - correct the `build:win` / `prebuild` description, which is out of date today.
- [ ] **6.3** Release notes for the version 1 → 2 data migration, including the backup location and the optional `--reanalyze` passes.

---

## 7. Sequencing notes
- **Order:** Phase 0 → 1 → 2 → 3 is the critical path to the top priority, scripture and text search. Phase 4 can begin its data part (4.1–4.3) any time after 1.2, which gives time for your review.
- **Parallel work:** Phases 1 and 2.1–2.5 are independent; the shell and components don't need the new data layer. They can run in parallel if two agents or worktrees are used.
- **Keeping the app usable:** the legacy UI stays usable through Phase 2 via the feature flag, so the app is never broken mid-refresh.
- **Re-indexing calls Claude only in two optional places:** `--reanalyze --only scripture-roles` (for true main/reading/supporting/mention roles) and future new documents. Everything else re-uses stored data.

## 8. Risks and mitigations

| Risk | Mitigation |
|---|---|
| better-sqlite3 native packaging (signing, notarization, Windows) | Spike first in Phase 1.1, with a one-day decision gate and the FTS4/sql.js fallback behind the same query interface |
| DB on OneDrive: sync conflicts and a lock while syncing | `journal_mode=DELETE`, `busy_timeout`, short transactions, backups before each migration, and no WAL |
| Topic consolidation loses nuance | Raw AI themes are kept in `sermon_raw_themes`; the mapping is reviewable and re-runnable; up to 2 topics per old term |
| Svelte rewrite takes longer than planned | Feature-flagged legacy UI; port views one at a time; Search and Scriptures (the user's priorities) come right after the shell |
| Scripture parser edge cases | Shared fixture file covering every real-DB shape; anything unparseable is logged and kept in `raw`, never dropped |
| Migrating the real library | Every migration backs up the DB, is idempotent, and is first tested against a copy |

## 9. Points needing your input during implementation
1. **Topic vocabulary review** (Phase 4.2). Everything else can run without you.
2. Whether and when to run the optional Claude pass `--reanalyze --only scripture-roles`. It costs one API call per sermon, 264 in total.
3. If the better-sqlite3 decision gate trips, the fallback is taken automatically and noted in the PR. No input is needed unless you want to override it.

## 10. Backlog (out of scope for this plan, recorded for later)
- **Preachings model:** `preachings(sermon_id, date, location, notes)`, so one document can record several deliveries. This replaces the current "duplicate doc plus archive" workaround and answers "have I preached this here before?"
- **Semantic search / "Ask my library":** embeddings, or Claude re-ranking FTS candidates, for questions like "sermons about doubt in the wilderness". Do this only after FTS plus topics proves insufficient.
- Export a sermon list or report (CSV/PDF); sermon-planning gaps such as "books not preached in 3 years".
- Theme accent customisation.
- **Indexer: reconnect when OneDrive replaces the database file.** The app reconnects since 2.2 (`DatabaseService.refreshIfReplaced`), but the Python indexer opens the database with SQLite the same way: if OneDrive swaps `sermon_index.db` for a new file mid-run (after syncing what the run has written so far), every later write fails with "attempt to write a readonly database" (`SQLITE_READONLY_DBMOVED`), and a long Claude run would stop partway. Possible fix: in the indexer's write paths, compare the path's device/inode with the open file's before each document (or catch that error), reconnect and retry the document. Not seen in a run yet; found when the app hit it after the v7 upgrade.
