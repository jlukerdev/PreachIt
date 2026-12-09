# Preach It: Library Layout Plan

**Branch:** `claude/upbeat-ptolemy-8hmi8k` · **Date:** 2026-12-08 · **Status:** Done (2.4.0)

Today the indexer assumes one way of organizing a sermon folder: series folders marked with a `.library` file, with the preached date and location read out of each document by Claude. Other preachers organize their folders differently, for example **Location › Year › Series** or **Year › Location › Series**, and often keep the date in the file name. This plan lets the user describe their folder layout during first-run setup (and later in Settings). The index then takes series, location, year, date and title from the file system, and needs Claude only for what is in the documents themselves.

**How this relates to [onboarding-design.md](onboarding-design.md).** That design proposes a Claude-drafted *indexing profile* that covers everything about a library. This plan builds the folder-layout part of that profile deterministically and without Claude. It covers part of that design's Phase A (the profile layer: the `series`, `order`, `date` and `location` rules) and part of Phase B (setup with a preview, no Claude). The layout object below is meant to become the profile's `layout` section when the rest of that design is built. Nothing here blocks it.

## Decisions already made

| Topic | Decision |
|---|---|
| A year without a full date | **No date is stored.** The year is kept in its own column (`preached_year`), so the sermon counts in year filters, the year facet and the Overview year bars, and shows as "2019". |
| File system or document | **The file system wins.** A date in the file name beats a date Claude reads in the document. A location from a folder beats a location from the document. Claude's values are used only where the file system gives none. User edits (`sermon_overrides`) still beat both, as today. |
| Title from the file name | **Yes.** When Claude is off, or returns no title, the title is the file name with the date (and a leading order number such as `01_`) removed. An analysed title is never overwritten. |
| Existing libraries | No layout saved means today's behaviour: `.library` markers, series name from the last two path parts, date and location from Claude. Existing users see no change unless they choose a layout. |
| Where the layout is stored | In the library database, as the `index_metadata` key `library_layout`. The layout determines what is in the database (series rows, path-derived dates), so the two must never disagree. It also travels to another computer with the database. `--reindex` keeps it, as it keeps `location_merges_dismissed`. This answers onboarding-design open question 3 for the layout, without writing anything new into the sermon folder. |
| One set of rules, in two languages | The indexer implements the rules in Python. The app implements the same rules in JS, for the instant preview and for `library-scan.js`, which must agree with the indexer about which documents are in the library. A shared fixture file keeps the two in step, as `scripture_cases.json` already does for the scripture parsers. |
| Claude's own values are kept | Claude's preached date and location are stored in `additional_metadata.preached_document`, together with where each final value came from (`preached_source`). A change of layout or precedence can then be re-applied without calling Claude again. |
| Formats | `.docx` only, as today. Other formats belong to onboarding-design §6. |

---

## 1. The layout model

```jsonc
{
  "version": 1,
  "mode": "levels",                  // "markers" = today's .library behaviour | "levels"
  "levels": ["location", "year", "series"],  // role of each folder level below the sermon folder
                                     // roles: location | year | series | group (a folder that means nothing)
  "notSeries": ["Grace Church/2019/Misc"],   // series-level folders that hold standalone sermons
  "seriesName": "folder",            // folder | folderWithYear ("Advent (2019)") | folderWithLocation
  "filename": {
    "date": "YMD",                   // null | YMD | MDY | DMY | MD | DM  (MD/DM: no year in the name)
    "title": true                    // derive a title from the name when Claude gives none
  }
}
```

**How one document is resolved.** Take a document at `d1/d2/…/dn/name.docx`, relative to the sermon folder:

- **Folder roles.** Folder `di` takes the role `levels[i]`.
  - Folders deeper than the defined levels are treated as `group`. The document is still indexed, and its series is the series-level folder above it (for example `Romans/Handouts/…`).
  - A document shallower than the levels (e.g. `Grace Church/2019/Easter.docx`) gets the roles it has. Here that's a location and a year, but no series.
  - Documents directly in the sermon folder get no roles.
- **Series.** The series is the folder at the `series` level, unless that folder is in `notSeries`. It is identified by its folder path (`series.folder_path`), as today. Its name follows `seriesName`.
- **Location.** The location is the location-level folder name, trimmed. The existing location aliases and merges (m0007) still turn variants such as "GCC" into one canonical name.
- **Year from a folder.** The year-level folder gives the first four-digit year between 1900 and 2100 in its name, so "2019" and "2019-2020 season" both give 2019. A year folder with no such year is reported as unmatched.
- **Date from the file name.** The date is parsed from the file name in the chosen order:
  - Separators may be `-`, `.`, `_`, `/`, a space or nothing (`20190304`).
  - Month names are accepted ("March 4, 2019", "4 Mar 2019").
  - A two-digit year is read as 19xx or 20xx with a pivot.
  - With `MD`/`DM` (no year in the name), the year comes from the year folder. If there is no year folder, no date is stored.
  - A name whose year differs from its year folder keeps the file name's date and gets the warning `yearMismatch`, shown in the preview and in the indexer's trace output.
- **`preached_year`.** The year of the final date if there is one, otherwise the year folder's year, otherwise the year of Claude's date, otherwise empty.
- **Order within a series.** The date is removed from the name before today's number rules run, so "2019-03-04 Romans 1" is not read as part 2019. In `levels` mode, a series in which no document has a number is ordered by date, then by name.
- **Title.** The file name with the date, the separators around it and a leading order number removed. "Part 3" and similar are kept.

---

## 2. Phases and tasks

Each phase leaves the app in a state that could ship. Phases 1–3 change nothing for existing libraries. A library only changes behaviour once someone saves a `levels` layout for it in Phase 5 or 6.

### Phase 1: The layout rules (pure functions, no behaviour change)

- [x] **1.1 Shared fixture** `tests/fixtures/layout_cases.json`. Each case is a layout, a relative path and the expected output: whether the document is indexed, series folder and name, location, year, date, title, order number and warnings. Cover:
  - each folder order: Location › Year › Series, Year › Location › Series, Year › Series and Series only;
  - documents shallower and deeper than the levels, root documents, and `notSeries`;
  - every date order and separator, `YYYYMMDD`, month names, two-digit years, `MD` with and without a year folder, and a year mismatch;
  - a date prefix combined with "Part N" and with `01_`;
  - spaces and letter case in folder names, and Windows separators in the input.
- [x] **1.2 `src/Application/Indexer/library_layout.py`.**
  - Schema defaults and validation: `version`, known roles only, at most one `series`/`location`/`year` level each; unknown keys are refused.
  - `resolve(relative_path, layout)` resolves one document.
  - `collect(root, layout)` lists the documents to index: `.docx`, not `~$` lock files, the same order as `_collect_documents`.
  - The `markers` mode wraps today's rules unchanged, so both modes go through one interface.
- [x] **1.3 `src/Application/App/electron/src/main/library-layout.js`.** The same rules in JS: `validate`, `resolve`, `collect`.
- [x] **1.4 Tests over the shared fixture:** `tests/python/test_library_layout.py` and `tests/js/library_layout.test.js`, each running every case in `layout_cases.json`.
- [x] **1.5 Layout suggestion** (JS, in `library-layout.js`). `suggest(tree)` proposes levels and a date order from the folder tree:
  - a level whose names are all years is `year`;
  - a level with a few names repeated under many parents is `location`;
  - the deepest level that holds documents is `series`;
  - the date order comes from the most common pattern in file names.

  It returns a confidence for each choice and flags an ambiguous date order (e.g. every date has a day of 12 or less). It is tested on synthetic trees.

### Phase 2: Year without a date (schema v9)

- [x] **2.1 Migration `m0009_preached_year.py`:**
  - add `sermons.preached_year INTEGER`, backfilled from `substr(preached_date, 1, 4)` where that is a valid year;
  - recreate `v_sermons` with `preached_year` (the year of the overridden date when an override exists, otherwise `COALESCE(year of preached_date, preached_year)`) and `indexed_preached_year`;
  - bump `REQUIRED_SCHEMA_VERSION` in `databaseService.js`. The fixture builders in `tests/fixtures/make_*_db.py` run the migrations, so they pick this up.
- [x] **2.2 Layout storage:** `get_layout(conn)` / `set_layout(conn, layout)` in `library_layout.py`, validated on both read and write. Add `library_layout` to the keys `--reindex` keeps (`sermon_indexer.py`, the `DELETE FROM index_metadata WHERE key NOT IN (…)` near line 304).
- [x] **2.3 Query layer.** Use `preached_year` wherever the year is computed today:
  - `common.js`: the `f_years` filter, and `yearOf(row.preached_date)` becomes the row's `preached_year`;
  - the year facet in `search.js`;
  - `library.js`: sermon detail and series stats (a series' years include year-only sermons);
  - check `passage.js`.

  "Undated" becomes *no date and no year*. Add `preachedYear` to the payloads in `types.js`.
- [x] **2.4 Sorting.** When sorting by date, a year-only sermon sorts after the dated sermons of its year (sort key `COALESCE(preached_date, preached_year || '-99')`), in every list that sorts by date.
- [x] **2.5 Display.** Show "2019" where a date would go when only the year is known: the date formatter, `SermonHit`, `Sermons`, `Series`, `CommandPalette`. `SermonDetail` says "2019 (no exact date)". `YearBars` and the Overview count year-only sermons.
- [x] **2.6 Tests.** `tests/js/queries.test.js`: year-only rows in the year filter, the facet, "undated", sort order and series stats. `tests/python`: the migration backfill and the view with and without an override. Renderer: the date formatter and `SermonDetail`.

### Phase 3: The indexer applies the layout

- [x] **3.1 Layout input.** The indexer reads the layout from `index_metadata`. A JSON option `libraryLayout` (CLI `--layout <file.json>`) overrides the stored layout and is saved when the run succeeds. Invalid layouts fail the run before anything is written.
- [x] **3.2 Collecting documents.** `_find_sermon_folders` / `_collect_documents` go through `library_layout.collect`:
  - `markers` behaves exactly as today;
  - `levels` creates series with `_get_or_create_series(folder, name)` keyed by the series folder.
- [x] **3.3 Order.** In `_determine_series_order`, remove the file-name date before the number rules run. Then a per-series pass orders a series by date when none of its documents has a number (`levels` mode only).
- [x] **3.4 Merging values in `_write_document`:**
  - date = file name ?? Claude;
  - location = folder ?? Claude;
  - `preached_year` follows §1;
  - store Claude's values in `additional_metadata.preached_document` and the source of each final value in `preached_source`.

  **The Claude-off branch now writes the path-derived date, location, year and title.** Today it leaves them empty.
- [x] **3.5 Title from the file name.** Use it when Claude is off or returns an empty title. A title from an earlier analysis is not replaced.
- [x] **3.6 Moved documents.** `_adopt_moved_document` recomputes the path-derived fields, because a move can change the location, year or series. The sermon keeps its id, edits and topics, as today.
- [x] **3.7 New run mode `--reapply-layout`** (JSON `reapplyLayout`). It doesn't call Claude.
  1. Back up the database to `<db>.pre-layout-<stamp>.backup`.
  2. For every sermon, recompute series, order, date, location, year and the fallback title from its path and the stored Claude values.
  3. Create the series that are needed and delete those left with no sermons.
  4. Remove each changed sermon's full-text entry before the change and re-add it after, then rebuild the index.
  5. Report a summary: sermons changed per field, series created and removed.

  It is refused while another run is in progress, like the other modes.
- [x] **3.8 Indexer tests.** Build small libraries on disk in a temporary folder, with the `make_doc` helper in `tests/python/test_indexer_runs.py`, for:
  - a Location › Year › Series run with Claude off;
  - a run with a stubbed Claude analysis, checking that the file system wins and that Claude fills the gaps;
  - `markers` mode, which must give the same results as today (the existing tests stay green unchanged);
  - `--reapply-layout` after a layout change;
  - `--reindex`, which must keep the layout;
  - a document moved to another location's folder.

### Phase 4: App plumbing

- [x] **4.1 `library-scan.js`.**
  - `inspectSermonFolder(folder, layout?)` counts documents by layout, for setup before a database exists.
  - `compareWithIndex` reads the stored layout from the database.
  - Extend `tests/js/library_scan.test.js` so the scan and the indexer agree in both modes.
- [x] **4.2 IPC channels** in `src/main/db/queries/` and `main.js`, added to the preload, to `lib/api.ts` and to the channel parity test:
  - `layout:get` reads the stored layout;
  - `layout:suggest` takes a folder and returns a suggested layout (read-only);
  - `layout:preview` takes a folder, a layout and a sample size, and returns sample rows, counts of matched and unmatched documents for each field, and the unmatched documents (read-only, JS);
  - `layout:diff` returns what `--reapply-layout` would change in the open database (read-only);
  - `layout:save` writes `index_metadata`. It goes in `WRITE_HANDLERS`, so it is refused while the indexer runs.
- [x] **4.3 First-run storage.** The database may not exist yet when the user leaves the layout step. Create it with a `migrateOnly` run, then call `layout:save`, so the layout is stored in one place from the start. Fallback, if spawning the indexer at that point proves awkward: pass the layout as `libraryLayout` on the first run (3.1).
  - Done as one step: `store-library-layout` saves into an open, current database directly (`layout:save`), and otherwise runs the indexer with `migrateOnly`, `createDatabase` and `libraryLayout`, which creates (or upgrades) the database and stores the layout; `storeLibraryLayout()` in the indexer store waits for that run. Both refuse a library with sermons indexed under another layout.
- [x] **4.4 Indexer store.** Add `reapplyLayout` to `startIndexing` modes in `lib/stores/indexer.svelte.ts`, and describe its summary in `lib/indexer-output.ts`.

### Phase 5: The setup step

Step 2 of `Welcome.svelte`, "Series folders", becomes **"How is your library organized?"**

- [x] **5.1 `lib/domain/LayoutEditor.svelte`:**
  - Presets: *Location › Year › Series*, *Year › Location › Series*, *Year › Series*, *Series folders*, *I mark series folders myself*. The last one is `markers` mode and shows today's `SeriesFolders` checklist, unchanged.
  - A real example path from the user's folder, shown as segments, each folder with a role menu (Location / Year / Series / Group / Not used) and the file name with a date-order menu. Changing a menu switches the preset to *Custom*.
  - The series-name choice and the "Title from file name" switch.
  - Pre-filled from `layout:suggest`. Low-confidence choices are marked for the user to check.
- [x] **5.2 Example path.** Default to a document at the most common depth. A **Show another example** button steps through other depths and folders.
- [x] **5.3 Ambiguous dates.** When `suggest` flags the date order as ambiguous, show it as a direct question before the preview: "Is 03-04-19 the 4th of March or the 3rd of April?" (Month first / Day first). There is no silent default.
- [x] **5.4 `lib/domain/LayoutPreview.svelte`:**
  - ~12 documents sampled across the tree, with columns Location / Year / Date / Series / Order / Title;
  - unmatched cells marked with an icon and text, not by colour alone;
  - one summary line, e.g. "312 of 340 get a date from their name; 28 will use the document (or stay undated with Claude off)";
  - **Show unmatched** lists every document a field missed.

  The preview updates as the menus change (debounced `layout:preview`).
- [x] **5.5 Standalone sermons.** "Folders at the series level that aren't series": a `FolderTreeChecklist` of the series-level folders, all ticked, which writes `notSeries`.
- [x] **5.6 Step 3 wording.** Say what comes from the file system and what from the documents, for Claude on and off.
- [x] **5.7 Saving** when leaving the step, as step 2 does today (failure keeps the step open): 4.3, then the first run indexes with the layout.
- [x] **5.8 Kitchen sink.** Add `LayoutEditor` and `LayoutPreview` with stub data to `#/kitchen-sink`.
- [x] **5.9 Renderer tests** against a stubbed bridge wrapped in `ipcLike()`:
  - a preset sets the levels;
  - changing a role re-runs the preview;
  - the date question appears only when the order is ambiguous;
  - *I mark series folders myself* shows `SeriesFolders`;
  - leaving step 2 saves.

  The existing security grep and AA contrast checks cover the new components.

### Phase 6: Changing the layout later (Settings › Library)

- [x] **6.1 Settings › Library.** The same `LayoutEditor` and `LayoutPreview` go in Settings › Library, in place of the `SeriesFolders` panel, which stays as the `markers` preset. *Done as a subpage, `#/settings/layout` (`LayoutSettings.svelte`), like Topics and Locations; the Library card says which layout is in use and links to it.*
- [x] **6.2 Review before applying.** Saving a changed layout shows `layout:diff`: "Series: 14 sermons move, 3 new series, 2 removed · Location: 120 change · Date: 87 gain a date". Then **Apply** runs `reapplyLayout` with the usual progress, and the views re-query on `db-changed`. It says plainly that user edits are kept and that no Claude calls are made.
- [x] **6.3 Where a value came from.** `SermonDetail` shows a quiet hint from `preached_source`: "Date from the file name", "Location from the folder", "from the document".
- [x] **6.4 Tests:** the diff summary, applying, and the hint in `SermonDetail`.

### Phase 7: Documentation and acceptance

- [x] **7.1 Documentation.**
  - `CLAUDE.md`: architecture (layout, `library_layout.py`/`.js`, the new channels), indexer run modes (`--layout`, `--reapply-layout`), schema (`preached_year`, `library_layout` key, `preached_document`/`preached_source`).
  - `docs/upgrade-guide.md`.
  - Release notes.
  - Mark the parts of onboarding-design.md that this plan delivers.
- [x] **7.2 Acceptance script** `tests/acceptance/layout.js <db copy> <sermon folder>`:
  - in `markers` mode, re-indexing a copy of the real library gives the same series, order, dates and locations as before;
  - in `levels` mode, on a synthetic fixture library, every expected value matches.

  Run it against a copy of the database, never the original. *Run on a copy of the real library (259 sermons): re-applying markers changes nothing, and layout:diff predicted that.*
- [x] **7.3 Release.** Bump the minor version in `package.json` when shipping. A new schema version means users see **Upgrade database**, as with v8.

---

## 3. Order and size

Phase 1 is independent of the rest and the riskiest to get wrong, so it comes first, with the fixture written before either implementation. Phase 2 can be built alongside Phase 1. Phase 3 needs 1 and 2, Phase 4 needs 1 (and 2 for `layout:save`), and Phases 5 and 6 need 3 and 4. Phase 5 is the largest piece of UI. Phase 6 reuses most of it.

## 4. Open questions

1. **Folder names that hold two things**, such as "2019 - Grace Church". Version 1 gives each level one role. A per-level pattern (e.g. `{year} - {location}`) could come later if users need it.
2. **Location or series in the file name**, such as "2019-03-04 GCC Romans 1.docx". This is out of scope for version 1. The file name gives only the date and the title.
3. **Libraries whose layout changed over time**, e.g. Year › Series before 2015 and Location › Year › Series after. Version 1 has one layout per library, and the preview's unmatched rows will show the problem. Possible follow-up: a layout for each top-level folder.
4. **Editing a year-only date.** Editing the date sets a full date, which then supersedes the year. Letting a user edit just the year needs a `preached_year` override field, and that means rebuilding `sermon_overrides` to change its `CHECK` constraint. This is a follow-up.
5. **Telling Claude what the path already says.** Should the per-sermon prompt include the path-derived date and location, so Claude doesn't contradict them in the summary? Not needed for correctness, since the file system wins anyway. *Decided in Phase 3: not for now.* The prompt is unchanged, so Claude's own reading is still recorded in `preached_document` and a later change of layout can fall back on it.
