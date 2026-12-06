# UI Refresh: Progress

Tracks [ui-refresh-plan.md](ui-refresh-plan.md). Phases 0–1 built on `feature/ui-refresh-ph0-1`, merged into `ui-refresh-plan` (fd0dd7f). Phase 2 built on `feature/ui-refresh-ph2`, merged into `ui-refresh-plan` (PR #2, f7e709b). Phase 3 built on `feature/ui-refresh-ph3`, merged into `ui-refresh-plan` (PR #3, 2367c82). Phase 4 built on `feature/ui-refresh-ph4`, merged into `ui-refresh-plan` (PR #4, dd8727e). Phase 5 built on `feature/ui-refresh-ph5`, merged into `ui-refresh-plan` (PR #5, 0fd9d97). Phase 6 built on `feature/ui-refresh-ph6`, merged into `ui-refresh-plan` (PR #6, 9f449e9). `ui-refresh-plan` merged into `main` as 2.3.0 (PR #7).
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

## Phase 3: Search and Scriptures UI

Like Phase 2, one implementation commit (the views share the result lists, stores and the new query), with the review fixes folded in. Commit 3dab457.

| Task | Status | Commit | Notes |
|---|---|---|---|
| 3.1 Search and ⌘K palette | Done | 3dab457 | ⌘K opens a palette from anywhere (on the Search page it focuses the page's box): passage hits, then text hits, series/topic names, "See all"; ↑/↓, ↵ opens the sermon on the Search page, ⌘↵ the document. Search page: one box (150 ms debounce, query mirrored into `#/search?q=` with replace), passage section narrowed by the words after the reference, topic/series chips, ranked text hits with snippets and "Found in", show more, filters (year, location, series, book, testament, archived; options from the result's facets) and sort; detail pane via `?sermon=`. Query, filters, sort and scroll position live in `stores/search`; recent searches in localStorage. "Did you mean": new `queries/suggest.js` (vocabulary of the searchable text, built once per connection, edit distance with transpositions), offered when no sermon has every word |
| 3.2 Scriptures view | Done | 3dab457 | `#/scriptures` book grid (66 books shaded by sermons, main-text count, uncited dimmed); `#/scriptures/<book>` chapter heat strip + sermons; `#/scriptures/<book>/<chapter>` strip, verse ribbon, sermons; `#/scriptures/passage?q=` any passage. Results grouped "Preached from" (main/reading) and "Also cited in", with matched references, context sentences and other main texts; breadcrumbs; sort; detail pane via `?sermon=`. Passage box previews how the input reads (the indexer's parser, over `scripture:parse`) and opens a whole book or chapter on its own page |
| 3.3 Verse coverage ribbon | Done | 3dab457 | New `scripture:verses` (`verseStats`): per verse, sermons citing it (= that verse's passage page), main-text sermons, and sermons citing it more narrowly than the whole chapter (the bar height; whole-chapter citations would lift every bar). Bars open the verse's passage page; the passage page marks its verses |
| 3.4 Clickable references | Done | 3dab457 | `ScriptureRef` everywhere a reference is shown in results and the detail pane (parsed citations only); from the pane the sermon stays open in Scriptures (`&sermon=`). Table cells (Sermons, Series) stay plain text: a click there selects the row |
| 3.5 New UI by default, 2.0.0 | Done | 3dab457 | `uiVersion` defaults to `v2`; a saved value counts only with `uiVersionChosen` (set by `switch-ui`), so a 1.x config that merely saved the old default moves to the new UI once. Classic UI kept for this release (Settings, `--legacy-ui`). Version 2.0.0. Topics, still a placeholder in Phase 2, is now an interim list of theme/category names (→ Sermons filtered), so nothing the classic UI offered is missing |

**Deferred:**
- The Search page's topic filter and date-range filter. Topic facets arrive with the Topics model in Phase 4. Until then the year filter covers dates.
- Hit lists still link a sermon's other main texts when the parser could not read them. No sermon in the library has one today.

**Code review**, all fixed:
- Palette options carry their own hit, so a sermon found as a passage hit no longer shows a text snippet.
- The palette's open effect tracks only `palette.open`, and Esc goes through `oncancel`, so it doesn't reopen when the query changes.
- Palette messages sit in a live region outside the listbox. Options keep focus in the box on mousedown.
- ↵ before the results for the current text arrive goes to the Search page instead of opening a stale hit.
- Stale palette requests are dropped, and the error clears with the box.
- "Did you mean" is also offered when the search fell back to any-word mode, and only when the correction finds something new.
- The suggestion vocabulary keeps contractions whole and the correction keeps the typed case.
- Phrases, exclusions and the leading reference stay as typed in the suggestion.
- Closing the Search pane returns focus to the result it came from.
- "Show all" moves focus to the first revealed hit, and the expanded state resets with new results.
- Scriptures keeps the old page while the next loads (`aria-busy`), moves focus to the heading when a page change drops it, and shows "Which passage?" for an empty passage.
- The Scriptures navigation guard compares the whole page, not just the view.
- Book grid cells have a full accessible name, and verse bars no longer repeat it in both a title and a label.

## Phase 3 conventions (decided during implementation)

- **Result lists:** every sermon result is a `SermonHit` (title button with `data-hit`, the row click selects too); `use:resultKeys` on the list container gives ↑/↓/Home/End (move and select), ⌘↵ (open document), ↑ from the first result back to the field. Long runs of links (chapter strip, verse bars) use `use:roving` (one Tab stop, arrows move).
- **Scripture links:** build them with `lib/scripture-links.ts` (`passageHref`, `bookHref`, `chapterHref`, `pageForRefs`); a reference rendered anywhere is a `ScriptureRef`.
- **Palette vs page:** the palette has no filters and starts from the page's query; opening a sermon from it goes to `#/search?q=…&sermon=…`, so Back returns to where you were.
- **Verse counts:** `VerseStat.sermonCount`/`mainCount` follow count = click (the verse's passage page); `specificCount` is display only (the ribbon height). `tests/js/helpers/invariants.js` now checks every verse of every cited chapter.

**Phase 3 acceptance** (v2.0.0), on a copy of the real library upgraded to v5:
- **Phase 1 queries through search, under 100 ms:** `Rom 8:30` 7, `Jn 3:17` 6, `John 3:1` 2 (no 1 John), `Romans 8` 52, `forgivness` 41, `prodigal son` 4, `faith works` 95; each `search:query` round trip from the renderer 3–17 ms. `tests/acceptance/phase1.js` passes, now with ~16,400 count = click checks (verses included).
- **"Rom 8 suffering":** passage Romans 8 narrowed to 12 of 52 sermons that also match "suffering", plus 41 text matches.
- **"forgiv" within one debounce:** 41 results; the query takes 17 ms after the 150 ms debounce.
- **Leaving Search and coming back** (⌘1 then ⌘2) restores the query, results and scroll position (checked over CDP).
- **Keyboard:** ⌘K → type → ↓ → ↵ opens the sermon on the Search page; ↓ from the box into results, ↑/↓ select, Esc closes the pane and returns focus to the result; ⌘K on Search focuses its box; Esc in the palette returns focus; ⌘F in Scriptures focuses the passage box; ←/→ along the verse bars, ↵ opens the verse.
- **Working DMG:** `npm run build:mac` built `Preach It-2.0.0-arm64.dmg`. The packaged app opens the new UI under the production CSP, the palette finds `rom 8 suffering`, and Romans 8 shows its strip, 39 verse bars and sermons, with no console errors.
- **Default UI:** a config without `uiVersionChosen` opens the new UI (test config and `tests/js/config.test.js`); `--legacy-ui` and Settings still reach the classic one.
- **Not verified here:** Developer ID signing and the Windows build.

## Phase 4: Topics consolidation and Topics UI

One implementation commit again (the migration, indexer, query layer and views share the topic model), with the review fixes folded in.

| Task | Status | Commit | Notes |
|---|---|---|---|
| 4.1 Migration | Done | c3c91f9 | m0006: `topic_groups`, `topics`, `topic_aliases`, `sermon_raw_themes`, `sermon_topics` (`source` ai\|user, `rank`), `topic_suggestions`, `topic_rejections` (apart from sermons, so `--reindex` keeps them). Backfill: raw terms from the old themes (in order) and categories, names cleaned as `clean_name` (spaces, `\|`→`/`, 60 characters); one topic per distinct name (case-insensitive as NOCASE, ASCII only; first spelling); sermons tagged by first mention. `v_search_docs.topics` now reads `sermon_topics`; FTS rebuilt. Real library copy: 599 topics |
| 4.2 Consolidation proposal | **Waiting for review** | c3c91f9 | `topics.py` + `consolidate_topics.py propose/check/apply`; the app runs the same through the indexer (JSON `proposeTopics`, `applyTopics`) from Settings › Topics › Consolidation. One streamed call (old SDK 0.76: no structured outputs), answer normalised (unknown groups/targets dropped or fixed, missing terms mapped to a same-named topic). On a copy of the real library: 118 topics in 15 groups, 594 of 599 old names mapped (unmapped: False Leadership, False Prophets, False Teachers, Family Structure, God's Character & Goodness); one single-sermon topic (God's Discipline) |
| 4.3 Apply | Done | c3c91f9 | `apply_proposal`: backup (`<db>.pre-topics-<stamp>.backup`, a new one per apply), replace groups/topics/aliases (aliases made in the app since carry over when the proposal doesn't map that name and keeps its topic), re-tag every sermon from its raw terms, keep user topics that still resolve, queue unmapped names, stamp `topics_applied` (curated from then on), rebuild FTS. Re-runnable. The old `themes`/`categories` are still written (legacy UI) and go with the classic UI |
| 4.4 Topics view | Done | c3c91f9 | `#/topics?t=A\|B&match=any&q=&sermon=`: grouped / A–Z / most-used list where each count is the total once that topic is chosen too (All: within the result; Any: the union; nothing chosen: the topic alone), topics that wouldn't change the result hidden unless chosen; pills, All/Any, related topics (“often with these”), words (as Search), year/book/archived, results with the detail pane. New `topics:list`, `topics:browse`, `topics:suggestions`; `Filters.topic` takes a list with `topicMatch` |
| 4.5 Admin and pane editing | Done | c3c91f9 | `#/settings/topics` (`TopicSettings.svelte`, summary card on Settings): Vocabulary (rename keeps the old name as an alias, regroup, describe, aliases, merge, delete; groups create/rename/reorder/delete), Review (add as topic, map, reject, un-reject), Consolidation (propose, preview, apply, show file, discard). Detail pane: **Edit topics** (by id, `source='user'`, re-indexing keeps them) and **Revert**. Writes in `topic-writes.js`, refused while indexing |
| 4.6 Indexer prompt and mapping | Done | c3c91f9 | Default prompt asks for 2–4 `topics` from `{topics}` plus at most one `new_topic_suggestions`. Raw vocabulary: new names become topics; curated: names are mapped by topic name then alias, unknown ones queued (`unknown`/`suggested`), rejected ones never again. A custom template without `{topics}` gets the list appended once curated. `--reindex` saves and restores user topics; the vocabulary survives it |
| 4.7 FTS and entity chips | Done | c3c91f9 | FTS `topics` column from `sermon_topics` (by rank); Search entity chips match topic names and aliases and open the Topics view; the palette and detail-pane chips too |

**After review, from using it on the real library:**
- **Renamed or moved documents** kept their old sermon (pointing at a missing file) and were indexed again as a new one. The indexer now adopts a new path when its content (hash) matches exactly one sermon whose document is gone: same id, edits, topics and archived flag, series and part number from the new location, no Claude call. A document renamed *and* changed can't be matched; every normal run reports sermons with a missing document (summary `moved`, `missing`).
- **Delete a sermon** (detail pane, after confirming): `sermons:delete` removes it and everything on it, not its document. The dialog says an existing document comes back at the next indexing run (Archive keeps it out); the pane flags a missing document (`documentExists`).
- The two sermons left behind by earlier renames in the real library (Jesus Says Part 15, How Can We Know?) were repointed at their files by hand, with backups.

**Code review** (three reviewers: indexer, main process, renderer). Fixed:
- `--reindex` lost rejected names (they were `topic_suggestions` rows that cascade with sermons): new `topic_rejections` table.
- Re-applying a proposal dropped aliases made in the app and overwrote the only backup: aliases carry over (`carried_aliases`, also in `check` and the app's preview); timestamped backups; the Apply confirmation says what is replaced.
- The migration stored names uncleaned and de-duplicated with `.lower()` (NOCASE only folds ASCII, so "Église"/"église" lost one): frozen `_clean`/`_fold` in m0006, `import_legacy_terms` cleans too.
- A custom template that asks for themes as well as topics tagged sermons with every matching theme and flooded the review queue: `EFFECTIVE_KIND` (once a sermon has `topic` rows, only those and its suggestions count) in derive, unmapped, queueing, `collect_terms`, projected counts and the preview.
- Proposal robustness: non-list `groups`/`topics` and invalid JSON raise `ProposalError`; `consolidate_topics.py` prints API errors instead of a traceback.
- `topics:browse` with words and topics ran two text searches that could pick different all/any word modes: one search, narrowed (`textSearch` `keep`).
- Any-mode counts weren't what the click gives: each is now the union once added (a topic already covered is hidden); related topics only with All. `invariants.js` checks Any and words too.
- Topic writes: deleting a topic in the raw vocabulary re-created it (re-derive never creates topics now); a rename didn't tag sermons using the new name or clear it from review; deleting a sermon's only user topic left it with none (it goes back to its indexed topics); alias decisions used Unicode `toLowerCase` (now `asciiLower`).
- Preview parity with apply: suggestion terms count, repeated mapping terms merge, names cleaned with `|` and the length cut.
- Renderer: the Topics view's navigation guard held every other view after a Discard (now only navigation within Topics, as the other views); a topic draft in the detail pane, the topic dialog and Review's map choice could act on reused ids after **Apply** (the draft is checked against the fresh list and dropped, the dialog and choices reset when `appliedAt` changes, rows disabled while indexing); Settings › Topics stays as left when visiting another view; the Topics card said "Loading…" forever before the upgrade or on an error; focus returns to **Edit topics** after saving or cancelling and goes into the box when editing starts; chips name their topics while the list loads; a window reload during Propose/Apply restores the topic step (`get-indexer-status` `topicStep`); `role="group"` on the chosen-topic pills.
- Left as is: with one topic chosen the list only shows topics found with it (Any is offered once two are chosen, or after an empty All result); list loads have no stale-response guard (IPC answers arrive in order).

## Phase 4 conventions (decided during implementation)

- **Topic model:** raw terms are the source; `sermon_topics` is derived (`DERIVE_SQL`, identical in `topics.py` and `topic-writes.js`; `tests/js/topics.test.js` compares the SQL and the behaviour) except user rows. Any change to names or aliases re-derives the sermons that use the term and rebuilds FTS. Names never contain `|` (replaced with `/`): it separates topics in links.
- **Counts:** `TopicSummary.count` = `listSermons({topic: name})`; group count = any of its topics; in `topics:browse`, a topic's count is the total once it is chosen too (All: within the result; Any: the union; nothing chosen: alone). `invariants.js` checks all of them, with and without words, plus related topics and the browse facets.
- **Effective terms:** once an analysis returned a `topics` list, that sermon's themes and category no longer count (`EFFECTIVE_KIND`, same text in `topics.py` and `queries/common.js`).
- **Indexer events:** `topics-proposal` / `topics-apply` with `data` (the run summary); the renderer's indexer store has `runTopicStep('propose'|'apply')` and `topicStep` while one runs.

**Phase 4 acceptance** (v2.1.0), on a copy of the real library upgraded to v6 with the proposal applied (`tests/acceptance/phase4.js`):
- **≤ 150 topics:** 118 in 15 groups, none ungrouped; no sermon left without a topic.
- **No single-sermon topic unless kept:** one, God's Discipline (2 sermons once archived ones count). For you to decide in review.
- **Trust in God + Suffering:** 3 sermons (How Long, O Lord?; Delivered From Every Trouble; Navigating Troubled Waters); the count beside Suffering with Trust chosen is 3 and the list filter gives 3. Any gives 37 = 26 + 14 − 3.
- **User topics survive:** re-applying keeps a sermon's own topics; `tests/python/test_topics.py` covers `--reindex` and a changed document (same id, user topics kept, raw terms refreshed).
- **Count = click:** ~15,900 checks per filter set on the real copy, topics (All, Any, with words) included. Re-deriving every sermon in the app changes nothing. Topic calls 0.5–3.5 ms.
- **In the app** (CDP, copy): Topics view, detail-pane topic editing, Settings › Topics (vocabulary, consolidation preview) render with no console errors.
- **DMG:** `npm run build:mac` builds `Preach It-2.1.0-arm64.dmg` (ad-hoc signed); its bundled Python applied the proposal to a copy (118 topics, 264 sermons tagged).
- **Not verified here:** Developer ID signing and the Windows build.

## Phase 5: Library UX polish

One implementation commit again (the dashboard, setup, location names and the view states share the stores, components and main-process changes), with the review fixes folded in. Commit a7fe4e1.

| Task | Status | Commit | Notes |
|---|---|---|---|
| 5.1 Overview dashboard | Done | a7fe4e1 | Quick search (Enter → Search), tiles that link to what they count (Locations → Settings › Locations), recently preached (8), this week in past years, sermons per year (bars, one per year with gaps filled, each a link to that year's sermons, the busiest and latest labelled, the rest on hover/focus; undated sermons in a footnote), Bible coverage (66 squares linking to each book), index status: last indexed and what changed in the sermon folder since (`library-changes`, `src/main/library-scan.js`: new, changed and missing documents found as the indexer finds them, with **Index now** and the file list). Empty library: its own state with Indexing and setup |
| 5.2 Location names | Done | a7fe4e1 | m0007: `locations` (canonical names) and `location_aliases` (other spellings → a location); `v_sermons.preached_location` shows the canonical name (alias, else a location of the same name ignoring case and outer spaces, else as written) and keeps `preached_location_written`; the documents, `sermons` and the overrides don't change, so a merge can be separated. `#/settings/locations`: suggested merges (same name once parentheses, a "City" after a comma, "&"/"and", "the" and "Baptist Church"/"BC" are set aside, or an acronym of a one-word base: OGBC ← Oak Grove Baptist Church), **Not the same place** (remembered, `index_metadata` `location_merges_dismissed`), **Rename or merge…** (a combobox: a new name renames, an existing one merges), **Separate**. The edit form's location combobox lists the canonical names and says how the document writes a merged one. `--reindex` keeps merges and dismissals |
| 5.3 First-run setup, database picker, API key | Done | a7fe4e1 | `#/welcome` (full window): sermon folder → where the database goes (one already in the folder, a new one in the folder, the local default, or a file opened or created) → series folders → index (Claude optional, key on the spot) → Overview; each choice saved as made, `setupComplete` when finished or skipped. It opens by itself only when no sermon folder is set (`lib/first-run.ts`); a library from before 2.2 is marked set up. Settings › Database: **Open…** (checks it is a library, refuses a newer one) and **New…** (never overwrites: an existing library is opened after asking). API key: `safeStorage` (`apiKeyEncrypted`), the plain key from before 2.2 encrypted at startup; the new UI sees only `hasApiKey` and the last four characters (`publicConfig()`), sets or removes it in a write-only field; the indexer gets it in `ANTHROPIC_API_KEY`, never argv |
| 5.4 Empty, loading and error states | Done | a7fe4e1 | Every view reviewed (audit: each view's empty, loading, error and stale states). `LoadError` everywhere: a full state with **Try again**, or a banner over the last good content; `.is-loading` + `aria-busy` while results refresh. Fixes: Series could show another series' sermons while loading; Topics, Search and Settings › Topics had no error state; an unknown book/chapter now says "There's no such passage"; the detail pane says when a sermon is gone; the palette explains why it can't search (no library, upgrade needed); LibraryState covers start-up failure, no database, unreadable status and upgrade failure |
| 5.5 Motion and accessibility | Done | a7fe4e1 | Reduced motion: tokens zero every transition (checked in the app: 0 elements transition), the remaining animations have media rules, and a test requires both. AA: axe-core (WCAG 2.2 AA + best practice) over every view, the palette, dialogs, the edit form and setup, both themes, now clean. Fixed: heat-cell text below 4.5:1 in a mid band (shades now stop at `--heat-max`, tested), chip counts and BookGrid at reduced opacity, the coverage squares under the 24px target size, the search button's name not containing its text, skipped heading levels (Scriptures results, Topics, Settings › Topics), a banner landmark inside dialogs. Screen-reader pass from the accessibility tree: no unnamed controls; landmarks, headings and live regions on the main flows |

**Code review** (three reviewers: indexer/main process, renderer lib, views). Fixed:
- **Locations:** an alias was stored with inner spaces collapsed, so a name written "Oak  Grove" never merged (aliases are stored as written, outer spaces trimmed as `v_sermons` does); renaming to another location's alias split that alias off (it merges into that location, after asking; `locations:merge` returns `{into}`); Separate showed stale counts and could leave the dialog on a deleted location (the list is reloaded first); separating the last alias dropped a location that sermons write in another case (kept); merged names no sermon uses were invisible (listed, with no sermons); Enter in the name box took the first partial match over what was typed (with custom values allowed, Enter keeps the typed text unless an option is chosen with the arrows); focus fell to the page after a merge (it goes to the merged location).
- **Setup:** ticked series folders were dropped by Next/Skip (written on leaving the step); the database found in the folder wasn't checked (a newer or broken one is refused, with another choice selected); leaving the page mid-run lost the run (it comes back on step 3); the Claude switch and the local database choice were read before the config loaded; Next was enabled after a failed folder look-up; going to setup didn't ask about unsaved edits (the guards treat it as leaving the page). Setup opens by itself only when no sermon folder is set, so a synced database that isn't there yet never starts a second library (`lib/first-run.ts`).
- **Main process:** a keychain that refuses to encrypt made every config save fail (the key stays as before 2.2, and Settings says so); the classic UI's Save could delete an encrypted key it couldn't read (kept); the index status didn't count documents indexed with Claude off once Claude is on ("not analyzed yet"), only accepted a marker named exactly `.library` (any file ending so, as the indexer), was case-sensitive on Windows (as Python's glob there), and could compare against the wrong folder mid-run (refused while indexing; the open database's folder).
- **Renderer:** a slower subfolder listing could replace a newer folder's (request guard); the API key field dropped focus on Save, Remove, Replace and Cancel; the detail pane fetched every sermon twice; an unreadable database status showed "No library database yet" and pointed at setup (and the palette said "needs an upgrade"); the hidden Overview and Series re-queried after every edit (they load when shown, if the data changed); Series showed the previous series' error; the scan ran on every visit to the Overview and twice after each run (on data or folder changes, or after a minute away); one stray date (0224) would spread the chart over centuries (only the years with sermons then); doubled full stops in error messages; any error mentioning "chapter" read as "no such passage".
- Left as is: a document with no text is never indexed, so it stays "new" in the index status; one indexed with Claude off after it changed keeps its old hash and isn't counted as waiting for analysis (telling needs reading every document).

**Found while testing in the app** (CDP, a copy of the real library and a fresh setup):
- Merging a suggestion failed with "An object could not be cloned": a `$state` array went through IPC. The bridge copies it; `ipcLike()` in the renderer tests now clones every argument as Electron does, so this fails a test.
- Setup offered "A new one in the sermon folder" beside the one found there, the same file: offered only when there is none.
- Suggested-merge counts included archived sermons (220 beside a link saying 217): they show what the link counts.

**After review, from using it on the real library:**
- Merging locations failed with "attempt to write a readonly database". OneDrive had replaced `sermon_index.db` with a new file after syncing the upgrade (its inode is newer than the `pre-v7.backup` written during it), and SQLite refuses writes through a connection to the replaced file (`SQLITE_READONLY_DBMOVED`); reads kept returning the old file. Not specific to locations: any edit after such a swap failed the same way. `DatabaseService.refreshIfReplaced()` reconnects when the file at the path changed (device/inode): at the start of every database IPC call, every 15 s (the views then re-query), and as a retry when a write meets that error. `tests/js/database_file.test.js` replaces the file under an open connection; checked in the app the same way.
- **For later:** the indexer has the same exposure during a long run (backlog item in the plan, §10).

## Phase 5 conventions (decided during implementation)

- **Location names:** merging is in the view (`v_sermons`), never in `sermons` or the overrides; anything that reads a location reads `v_sermons.preached_location`. A location row exists only for a merged or renamed name. Merge writes are refused while indexing and rebuild nothing (FTS has no location column).
- **API key:** the renderer never sees it. Settings sends a new key with `update-config` `{apiKey}` ('' removes it); everything else reads `hasApiKey`. Main decrypts at load and encrypts on save (`toDisk`).
- **Index status:** `library-changes` mirrors the indexer: `.docx` (case-sensitive, no `~$` lock files) in the root and in folders with a `.library` file, one level each; changed = mtime differs and MD5 differs; archived sermons don't count; missing = a sermon whose document is gone. Not run while indexing.
- **View states:** a view with content keeps it on a refresh error (`LoadError stale`); without content the error replaces it. Requests carry a counter so a late answer can't overwrite a newer one.

**Phase 5 acceptance** (v2.2.0), on a copy of the real library upgraded to v7 (`tests/acceptance/phase5.js`):
- **Locations:** OGBC ← Oak Grove Baptist Church + OGBC (online service) suggested; merged, OGBC counts 229 = 217 + 11 + 1 and its click lists 229; the Overview counts 10 locations; separating gives the 11 back. The other suggestion (Rising Star BC, Joint Service with OGBC → Rising Star Baptist Church, Grapeland) is for you to decide.
- **Count = click:** ~15,800 checks per filter set before and after merging. `locations:vocabulary` 11 ms.
- **Index status:** 262 documents, 2 new, 1 changed, 0 missing in 9 ms.
- **In the app** (CDP): the upgrade 6 → 7 from the banner; the dashboard; Settings › Locations merge, separate, dismiss; the key encrypted on first launch and shown as "saved …0000, macOS Keychain"; a fresh setup from folder to Overview (5 documents indexed, `setupComplete` saved); axe clean in both themes; no console errors.
- **DMG:** `npm run build:mac` builds `Preach It-2.2.0-arm64.dmg` (ad-hoc signed). The packaged app runs under the production CSP, its bundled Python upgraded a v6 copy to v7 from the banner, and the dashboard and Settings › Locations render, with no console errors.
- **Not verified here:** Developer ID signing and the Windows build (the Windows safeStorage uses DPAPI).

## Phase 6: Cleanup and docs

One implementation commit (removing the classic interface touches main, preload, config, the database service and the tests together; the table drop needs the indexer, the fixtures and the tests in step), with the review fixes folded in. Commit c306a86.

| Task | Status | Commit | Notes |
|---|---|---|---|
| 6.1 Delete the classic interface, the old tables, dead code | Done | c306a86 | `src/renderer-legacy/` and `src/utils/processManager.js` (never required) deleted. Main: one renderer (a checkout never built says so and quits instead of falling back), no `uiVersion`/`--legacy-ui`/`--new-ui`, `switch-ui`, `save-config`, `is-indexer-running` or the 19 legacy `db-*` channels (kept: `db-is-connected`, `db-schema-status`, `db-last-indexed`). Preload: those, `storage` and `onNavigate` (main never sent `navigate`) gone; a test now fails on any channel main handles that the preload doesn't call, or the reverse, and on a bridge function `api.ts` doesn't declare. `DatabaseService`: 1,580 → 546 lines, the legacy query methods gone (the query layer has its own); `documentPath(id)` for Open/Reveal. Config: `uiVersion`/`uiVersionChosen` dropped on load, so the next save leaves them out. Settings: the Classic interface row. m0008 drops `themes`, `categories`, `scriptures`, `sermon_themes`, `sermon_categories`, `sermon_scriptures` (after checking each sermon's data is in `sermon_raw_themes` / `scripture_refs`, warning otherwise; the runner's `pre-v8` backup has them); the indexer no longer writes them; `topics.import_legacy_terms` gone (the fixtures write raw terms). Version 2.3.0, schema v8 |
| 6.2 CLAUDE.md, README.md, BUILD_INSTRUCTIONS.md | Done | c306a86 | New stack and commands, schema through v8, the query layer. `build:win` doesn't bundle Python (only `npm run build`'s `prebuild` and `build:mac` do): corrected in CLAUDE.md, BUILD_INSTRUCTIONS.md (a table of what each script does), `Env Setup Readme.md` and the setup scripts' hints (they named a QUICKSTART.md that doesn't exist) |
| 6.3 Release notes | Done | c306a86 | `docs/release-notes-2.md`: each schema version v1–v8 and the release it came in, every backup file (`pre-v<N>` is named for the version upgraded to, one per upgrade run), settings changes, the optional passes with their Claude cost (roles, full re-analysis, consolidation) and the free ones, a per-release summary |

**Code review** (one reviewer, the whole diff; it ran the suites and migrated a v0 database straight to v8). Fixed:
- m0008 skipped both of its checks if any one old table was already missing; each check now runs when its own two tables exist, and themes and categories are checked separately.
- Its warning counted empty references and names, which v4 and v6 skipped on purpose (a false alarm); and it said re-indexing restores the data, but a normal run skips unchanged documents (it now says Full re-index or `--reanalyze`). Its docstring claimed a value-by-value check; it says what is checked.
- The docs said 2.2 refuses a v8 database. It opens it with a "newer Preach It" banner: browsing works, but indexing is refused and Open/Reveal fail (2.2 reads `themes`). The release notes and upgrade guide say so, and that every computer sharing the library needs 2.3 first.
- CLAUDE.md still said the root folder is set on `db-open` and `save-config` (both removed).

**Tests changed with it:** `scripture_search.test.js` and `fulltext_search.test.js` tested the removed `DatabaseService` search methods; ported to the query layer (passage ranking, coverage and boundaries, book counts, citations; text hits, snippets, paging, and the index staying in step with edits and archiving). Cases only the classic search had (text fallback for unparsed references, the scripture listing, statistics) went with it. Python tests that checked v3's fixes to the `scriptures` table now migrate to v3 only; the indexer tests no longer check the old tables; new tests for m0008 (drop, the warning, the backup).

**Phase 6 acceptance** (v2.3.0), on copies of the real library:
- **No data only in the old tables:** on a v7 copy, every one of the 2,612 old scripture citations has a `scripture_refs` row with its text, and each of the 780 themes and 260 categories a raw term; the upgrade to v8 reported nothing. After it the full-text index passes its integrity check.
- **Earlier acceptance on the v8 copy:** Phase 1 passes. Phase 4 passes, with the proposal file copied beside the copy. Phase 5 passes except "OGBC is suggested", because OGBC is already merged in the real library (it fails the same way on the v7 copy).
- **In the app** (CDP, a v7 copy, a config that had chosen the classic interface): opens in the new interface, offers 7 → 8, upgrades (writing `pre-v8`), Overview/Sermons/Settings render with no Classic row, an edit and its revert keep search in step, Open/Reveal refuse an unknown sermon, a settings save drops `uiVersion` from `config.json`; no console errors.
- **DMG:** `npm run build:mac` builds `Preach It-2.3.0-arm64.dmg` (ad-hoc signed); `app.asar` holds `renderer-dist`, `src/main` and `src/utils` only, and the bundled Python upgraded a v7 copy to v8 (`pre-v8` written). Driving the packaged app over CDP stopped at macOS's Keychain prompt for the new signature (expected for an ad-hoc build), so its interface wasn't exercised here.
- **Not verified here:** the Windows build.

**Phase 0 acceptance** (v1.0.5): re-index keeps id + archived (scripted test against a temp library); clicking all 8 nav items loads the DB once (CDP check, `[db]` log); Open/Reveal wired with error path checked. Open-in-Word was not launched in automated checks. Note for release: a summary edited in the app is still overwritten when Claude re-analyses a changed document, until overrides land in 1.3.

## Phase 1 conventions (decided during implementation)

- **Migrations:** `src/Application/Indexer/migrations/` package; one module per version (`m0001_baseline.py` …) with `VERSION` and `up(conn)`. `schema_version(version PK, name, applied_at)`; current = `MAX(version)`. Backup `<db>.pre-v<N>.backup` before applying. Indexer runs them on startup; `--migrate-only` / JSON `migrateOnly` runs only them. `up(conn, report)` may take a report callback for warnings/counts. The app never migrates; it compares against `REQUIRED_SCHEMA_VERSION` and offers "Upgrade database".
- **Shared data:** `src/Application/Indexer/data/bible_books.json` (66 books, testament, chapter_count, aliases) seeds `bible_books`/`book_aliases`. Packaging scripts copy the `migrations/` and `data/` folders, not just `*.py`.
- **Scripture refs:** `scripture_refs` is the source of truth; one citation (raw string, role, context, `ordinal`) → one row per parsed ref, or one row with NULL indexes if unparseable (never dropped). Re-parse with `--reparse-scripture` / JSON `reparseScripture` (no Claude, no documents); don't edit m0004 for parser changes. Old `scriptures`/`sermon_scriptures` still written for one release; the app no longer reads them (v8, in 2.3.0, dropped them). `start_ord`/`end_ord` (canon verse numbers from the parser) measure lengths; `_idx` is for range matching only. Passage ranking: role, then relevance = overlap ÷ union (verses), then width, then date; `coverage` = overlap ÷ query is returned.
- **Book aliases:** `book_aliases.alias` is stored as `normalize_alias`/`normalizeAlias` output ("1 Cor." → "1cor"); normalise input the same way before an SQL lookup. `scriptures.book` holds canonical `bible_books.book_name` values from v3 on.
- **Scripture parser in JS, not TS:** main stays CommonJS with no build step, so the port is plain JS + JSDoc in `src/main/db/` and reaches the renderer via IPC. `createParser({books, aliases})` is fed from the DB at runtime and from the JSON in tests.
- **Full-text index:** `sermons_fts` is FTS5 external content over `v_search_docs`. Anything that changes what the view returns for a sermon must, in the same transaction, `'delete'` the row with its old values first and re-insert it after (`search_index.fts_remove/fts_add` in Python, `searchIndexRemove/Add` in the app); clear with `'delete-all'`, never `DELETE`. FTS5 reads the view with virtual tables disallowed, so the view can't use `json_each`/`json_tree`. Body text = paragraphs + table cells, no headers/footers; the Claude prompt is unchanged (paragraphs + FOOTER section). User input reaches MATCH only through `src/main/db/fts.js`; snippets come back as escaped HTML with `<mark>` as the only tag.
- **Scripture roles:** Claude's `role` wins; else `primary: true` → main, else supporting (customised templates from before roles). If no citation is main, the first one overlapping a reference written in the body's first 3 non-empty lines (title/heading) is promoted (`scripture_refs.promote_heading_reference`). The roles pass (`--reanalyze --only scripture-roles`) keeps every stored citation and its text/context, updates roles by matching reference text, appends missed references (default mention), skipping exact duplicates of a stored range.
- **Indexer events:** app mode prints one JSON object per line: `log` (`level`, `payload`), `progress` (`done`, `total`, `file`; total counted up front, one event per document plus `done: 0` first), `summary` (`payload`, `data`: new/updated/skipped/errors/empty/bodies_filled/body_errors/total/mode, or for re-analysis updated/skipped/errors/calls/roles_changed/refs_added). CLI mode prints only the text.
- **Query layer (new UI):** `src/main/db/queries/` functions take the DatabaseService and return plain camelCase objects; `types.js` is the renderer contract. One filter clause (`common.FILTER_SQL`, NULL-able named params, lists as JSON via `json_each`) is used by every list, search and count, so archived handling (excluded unless `includeArchived`) and every count agree with their click; `tests/js/helpers/invariants.js` checks that and is run on fixtures and the real DB. Tags come from grouped queries (no per-row statements). Only parsed refs take part in passage search and book/chapter counts (unparsed ones still show in detail citations). Add a channel in `queries/index.js` `IPC_HANDLERS` and `preload.js` `v2` together (a test compares them).
- **Tests:** `tests/` at repo root (pytest; `node --test` for JS). Each task adds its own; 1.10 wires `npm test` and fills gaps.

**Phase 1 acceptance** (v1.1.0): `tests/acceptance/phase1.js` passes on a v5 copy of the real library: Rom 8:30 → 7 (plan said 6; the 7th cites Romans 1-11), Jn 3:17 → 6, John 3:1 excludes 1 John, Romans 8 → 52 main-first, "forgivness" 41 / "prodigal son" 4 / "faith works" 95 hits with snippets, 66 books with Psalms merged, 0 count≠click mismatches, every call < 25 ms. End-to-end in the app on a v0 copy: Upgrade banner → v5 → legacy views work. Body text fills on the first normal index run after upgrading (no Claude). Not verified here: Developer ID signing/notarization (no identity on this Mac) and the Windows build.
