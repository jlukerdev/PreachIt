# Library management: development plan

Preach It currently reads a sermon folder and never changes it. This plan makes the app the manager of that folder: sermons arrive in an inbox, the app files them into one common structure, and setup copies an existing library into that structure.

Status: phases 1 and 2 built, not released. Written 2026-12-22 against 2.5.2.

## 1. What we are building

### The library folder

```
Sermon_Library/
  sermon_index.db                     always here; no database setting
  .preachit/                          app files: backups, move journal
  Inbox/
    New Sermon.docx                   one sermon
    anything/                         one sermon with extra files
  2025/
    A Holy Temple.docx                standalone
    Pardon Me/                        standalone with extras
      Pardon Me.docx
      Slides.pptx
    Series/
      Ephesians/
        Series Overview.pdf           belongs to the series
        Part 1.docx
        Part 22 - Armor of God/       series sermon with extras
          Part 22 - Armor of God.docx
          Handout.pdf
```

### Decisions made

| Topic | Decision |
|---|---|
| Structure | `[year]/[sermon]` or `[year]/Series/[name]/[sermon]`, required for every library |
| Extras | A sermon with extra files has its own folder, in or out of a series. Extras are listed from disk and never stored in the database |
| Dates | Kept in the database, never added to file names |
| Year of a series | The year it starts, even if it runs into the next |
| Filing | Happens before preaching, and always needs the user's click |
| Changed year | The app offers to move the file; it does not move it unasked |
| Migration | Copies into a new folder. The original library is never changed |
| Unknown year | The document goes to `Inbox` |
| Unmatched files | Listed during migration, and left in the old library unless assigned |

### Rules that need to be exact

**Sermon documents.** A *sermon document* is a file of a type the app can index. Today that is only `.docx`; more types may follow, so the rules below never name one.

**Which document is the sermon.** In a sermon folder it is the sermon document with the folder's name (ignoring case and extension). If none matches, it is the only sermon document. Otherwise the folder is reported as needing attention and is not indexed. Files deeper inside a sermon folder are extras.

**Reserved names.** `Series` inside a year folder and `Inbox` at the root. A sermon cannot be given a folder called `Series`.

**What is outside the structure.** Any other path is not indexed. The index status on Overview lists it, so nothing disappears silently.

**Order in a series.** By date, then by number in the file name, then by name, with undated sermons last. The numbers in the names are shown as part numbers when they rise in that order; otherwise parts are counted 1, 2, 3.

**Planned sermons.** A sermon whose date is after today is *planned*. This is worked out when read and never stored, so it becomes preached when the day passes.

**What the user confirms wins.** Title, date and location entered at filing are saved as `sermon_overrides`, so Claude's later analysis cannot replace them.

### Main design choices

1. **A new layout mode, `managed`.** It joins `markers` and `levels` in `library_layout.py` and `library-layout.js`. An older app refuses an unknown mode, so it cannot misread a managed library. The old modes remain, but only for reading a library that is being imported.
2. **The Electron main process does all file work**, in one module. The Python indexer still only reads documents.
3. **Filing writes the sermon's row itself**, with no file hash. The indexer already treats such a row as "not analysed yet" and picks it up, so the sermon appears at once and analysis follows.
4. **Filing does not call Claude.** Suggestions come from the file name, the document's own text and the library. Claude runs once, when the filed sermon is indexed.
5. **No schema migration is expected.** The layout is an `index_metadata` value, and planned status is derived.
6. **Sermon file types are defined in one place.** Each runtime has a single list of types, kept in step by the shared cases, and the indexer picks a text reader by type. New code asks "is this a sermon document?" and never checks for `.docx` itself. Only the `.docx` reader is built now.

When a second type is added, a folder can hold the same sermon twice, such as `Pardon Me.docx` and an exported `Pardon Me.pdf`. The list is therefore in order of preference: the first type is the sermon and the other file is an extra. The order must be settled before a type is added, because existing extras (35 PDFs in the current library) would otherwise start to look like sermons.

### How the work is done

- All work goes on one feature branch, with one pull request at the end of phase 8.
- Work starts only when the user asks for a phase or a task, and stops when that piece is finished.
- Each piece follows the same steps: write the code and tests, run the full test suite, run a code review, fix its findings, run the tests again, and commit.
- A finding that is not fixed is reported with the reason.

## 2. Phases

| Phase | Result | Depends on |
|---|---|---|
| 1. Managed structure | The app and indexer understand the new layout | - |
| 2. Safe file operations | Moves and copies that can be undone, plus backups | - |
| 3. Library folder | One folder setting, with the database inside it | 1, 2 |
| 4. Inbox and filing | New sermons can be filed | 1, 2, 3 |
| 5. Extras and re-filing | Extra files are shown; sermons can be moved | 4 |
| 6. Planned sermons | Unpreached sermons are not counted as preached | - |
| 7. Migration | An existing library is copied into the structure | 1, 2, 3 |
| 8. Cleanup and release | Old settings gone, docs updated | all |

Phases 1 to 3 change nothing visible by themselves. Phase 4 can be tried on a new, empty library before migration exists. Phase 6 can be built at any time but must ship with phase 4. Release everything together: until phase 7 is done, an existing library has no way in.

---

### Phase 1: Managed structure

**1.0 Put sermon file types in one place.** Replace the existing `.docx` checks in the indexer, layout rules, library scan and document opening with one definition per runtime, and choose the text reader by type. Behaviour does not change.

**1.1 Write the shared cases.** Add `managed` cases to `tests/fixtures/layout_cases.json`: every position in the tree above, `Inbox`, reserved names, wrong depth, hidden folders, two sermon documents in a folder, and names that differ only in case or accents.

**1.2 Implement the mode** in `library_layout.py` and `library-layout.js`: `validate`, `resolve`, `resolve_stored`, `collect`. Choosing the sermon document needs the folder's contents, so it belongs in `collect`, not in the path-only `resolve`.

**1.3 Report what is not indexed.** `collect` also returns folders needing attention and documents outside the structure. Show them in the indexer's summary and in `library-changes`.

**1.4 Series.** Use the folder name as the series name. Expose the series year from its path, and show it beside the name wherever two series share one, such as Easter 2024 and Easter 2025. Apply the new ordering rule in the indexer and in `layoutDiff`.

**1.5 Leave Inbox rows alone.** A sermon indexed before migration may be waiting in `Inbox` for a year. The indexer must not re-analyse its row, delete it on a re-index or report it as missing. A filed sermon moved back to `Inbox` by hand is recognised there and keeps its analysis and edits.

*Done when:* both implementations pass the same cases, and a fixture library in the new structure indexes correctly with Claude off.

### Phase 2: Safe file operations

**2.1 Path planner** (`src/main/library/paths.js`). A pure function from title, year, series and extras to a destination. It cleans names for Windows, macOS and OneDrive (illegal characters, trailing dots, reserved names, length), finds case-insensitive collisions, and never returns an existing path.

**2.2 File operations** (`src/main/library/file-ops.js`). Create, move and copy inside the library root only.
- Refuse to overwrite, and refuse paths that leave the root, including through symlinks.
- Refuse a document open in Word (a `~$` lock file, or a busy error on Windows) with a clear message.
- Verify every copy by size and hash.

**2.3 Journal.** Record each operation in `.preachit/journal` before it starts. If the database write fails, the file goes back. At startup, an unfinished operation is completed or reversed.

**2.4 Backups.** Use SQLite's backup API to write to `.preachit/backups/`: once a day when the database has changed, and before any bulk operation or full re-index. Keep the last 10. Add **Restore a backup** to Library settings. This matters more than before, because confirmed dates exist only in the database.

**2.5 One writer.** File operations and indexing share a lock, using the same refusal as `WRITE_HANDLERS`.

*Done when:* tests that force a failure at each step always leave the file in exactly one place, matching the database.

### Phase 3: Library folder

**3.1 Derive the database path** as `<library>/sermon_index.db`. Remove the database choice from Settings and Welcome.

**3.2 Open or create.** Choosing a folder opens the managed library in it, or creates one with `Inbox` in an empty folder. A folder of sermons that isn't a managed library leads to migration (phase 7).

**3.3 Keep old libraries working.** After updating, an unmigrated library still opens from its saved `databaseLocation`, and can be browsed, searched and indexed. A banner explains that the inbox needs the new structure.

**3.4 Missing folder.** If the library folder or `Inbox` is missing, say so. Recreate `Inbox`, but never create a second library because OneDrive has not synced yet.

*Done when:* a new library can be created, closed and opened on another computer by choosing only its folder.

### Phase 4: Inbox and filing

**4.1 Read the inbox** (`inbox:list`). One entry per loose sermon document and per subfolder. Flag subfolders with no sermon document or more than one, loose files of other types, open documents and files still syncing.

**4.2 Suggest details, locally.**
- Title: from the file name.
- Date: from the file name, or a clearly written date in the document text or footer. Otherwise blank.
- Location: the one used most recently.
- Series: none, unless the inbox subfolder or file name matches an existing series.

**4.3 Inbox screen** (`views/Inbox.svelte`, `#/inbox`, sidebar entry with a count). Each entry opens a form with title, date, location, and **Standalone / Existing series / New series**. It shows the destination path as the user types. The date is required, because it gives the year. If an entry has several sermon documents, the user picks the sermon.

**4.4 File it** (`inbox:file`). In one journalled operation:
1. Create the folders needed.
2. Move and rename the document, with its extras if it has any.
3. Create the series row if it is new, and the sermon row (no hash) with its overrides and search entry. A sermon that already has a row keeps it.

When a series numbers its files ("Part 5 - ..."), suggest the next number.

**4.5 Index only what was filed.** Add an `onlyDocuments` JSON option to the indexer and run it after filing. If Claude is off or the call fails, the sermon stays filed and marked "not analysed yet".

**4.6 Undo.** The confirmation toast offers **Undo**, which returns the files to `Inbox` and removes the new row.

*Done when:* standalone, existing-series, new-series and with-extras filings work end to end, and undo restores the inbox exactly.

### Phase 5: Extras and re-filing

**5.1 List extras** (`sermons:files`, `series:files`). Read the folder when the sermon or series is opened. Return names, types and sizes, not full paths.

**5.2 Show them** as a simple list in `SermonDetail.svelte` and on the series page, with **Open** and **Show in folder**. Main checks that a requested file really is in that sermon's folder, and asks before opening a program or script.

**5.3 Add a file.** Copies the chosen file in. A loose sermon first gets its own folder, and its stored path is updated in the same operation.

**5.4 Move a sermon.** One dialog covers a changed year, a new title and a different series. It shows the old and new paths. Editing a standalone sermon's date into another year offers it; a sermon in a series stays put.

**5.5 Rename a series.** Renames its folder and updates the paths of its sermons in one operation.

**5.6 Match hand moves better.** Recognise a moved sermon that was also edited in `Inbox`, was indexed with Claude off, or was moved into a folder that needs a choice, so that a re-index never drops its edits.

*Done when:* every operation keeps the sermon's id, edits, topics and analysis, including two sermons with identical contents.

### Phase 6: Planned sermons

**6.1 Add `planned` to sermon results**, comparing the date with today's local date. Add a filter for planned or preached.

**6.2 Show it.** A "Planned" badge, and an "Upcoming" list on Overview.

**6.3 Correct the counts.** Overview totals, recent sermons, per-year bars, and book and scripture coverage count preached sermons only. The query layer promises that a count matches what clicking it returns, so the linked lists need the same filter.

**6.4 Ask your library.** Return `planned` from the chat tools and explain it in the system prompt, so Claude does not say a future sermon was preached.

**6.5 Edits after filing.** The document will often change between filing and preaching. Keep today's behaviour: a changed document is analysed again on the next index run, with the user's confirmed values untouched. Say in the UI that this uses Claude.

*Done when:* moving the test clock past a sermon's date changes its badge and every count together.

### Phase 7: Migration

Migration starts from Welcome, or from **Reorganize library** in Library settings for a library already set up.

**7.1 Read the old library.** Reuse `LayoutEditor` and `LayoutPreview` as the "How is your current library organized?" step. A library already indexed skips this and uses its stored layout.

**7.2 Prepare a working database** in the config folder, away from OneDrive.
- *Already indexed:* bring the index up to date if documents changed, then copy it. Nothing already analysed is paid for again.
- *Not indexed:* index the old folder into the working database. Show the number of documents before any Claude use.

**7.3 Build the plan.** A pure function gives each file a source, a destination and a reason. It handles:
- Series start year, and series folders without the old category (`Easter: 2022` becomes `2022/Series/Easter`).
- Folders that are really topics: suggest a "series" with one sermon as standalone.
- Extras: a file in the same folder with the same name as a sermon is matched. A match elsewhere, such as in `PDF Prints`, is only suggested.
- File names: kept, except that dates are removed and illegal characters or collisions are fixed.
- Problems: no year, identical documents, sermons whose document is missing, and sermon documents that were never indexed.

**7.4 Review screen.** Show the new tree with totals, then the items needing a decision. The user can change a year (singly or in bulk), rename a series, mark a series as standalone, assign or skip a file, and choose which duplicate to keep. Save progress so it can be resumed.

**7.5 Copy.** Choose a new, empty folder outside the old library. Check free space, and warn that online-only OneDrive files will be downloaded. Copy and verify with progress. The copy can be cancelled and resumed.

**7.6 Update the working database**, in one transaction: paths, file names, series and the `managed` layout. Sermon ids, edits, topics and archived flags are kept. **Any title, date or location that came from the old folder or file name must be saved as an override**, because the new path no longer carries it and later analysis would lose it.

**7.7 Check and switch.** Before switching, confirm that every planned file exists, every sermon row resolves to a document, and row counts match. Then put the database in the new library and update the config. The old library and its database stay untouched, and the finish screen says where they are and what was left behind.

*Done when:* an acceptance run on a **copy** of the real library passes with no Claude calls. It should cover the 261 indexed sermons, the 7 without a date, the "What Day Did Jesus Die" duplicate, and an old folder whose file hashes are identical before and after.

### Phase 8: Cleanup and release

**8.1 Remove old settings:** the Layout page, `.library` marker controls outside the import step, and `--reapply-layout` from the app for managed libraries.

**8.2 Acceptance script.** `tests/acceptance/managed.js <db copy> <sermon folder copy>`: migrate, file, add an extra, move, undo and re-index.

**8.3 Platform checks.** macOS and Windows, OneDrive syncing during a move, a document open in Word, long paths, and the same library on two computers.

**8.4 Documents.** Update `README.md`, `CLAUDE.md`, the roadmap and the release notes. The notes must explain what existing users need to do.

**8.5 Release** as 3.0.0, since the library structure changes. Drop support for running an unmigrated library in a later release.

## 3. Main risks

| Risk | Protection |
|---|---|
| A sermon is lost or overwritten | Migration only copies. Moves are journalled, verified and never overwrite |
| Dates are lost with old file names | 7.6 saves them as overrides, and 7.7 checks them |
| The database is lost or damaged | Daily backups inside the library, with a restore option |
| OneDrive syncs halfway through | The working database stays local until the end, and the app reconnects to a replaced file as it does now |
| Two computers file at the same time | The lock covers one computer only. Check for a replaced database before each write, and document one computer at a time |
| A sermon moved by hand in Finder or Explorer isn't recognised | Moves made in the app keep the sermon by its id. A hand move is matched by contents, so it fails if the document was also edited, was never analysed by Claude, or sits where no run reads it. A full re-index then drops that sermon's edits. Phase 2 backs up the database before a re-index; matching these better is a phase 5 task |
| Python and JavaScript rules drift apart | Shared layout cases, as today |

## 4. Not in this plan

Filing without a click, watching the inbox while the app is closed, readers for sermon formats other than `.docx` (the design leaves room for them), and transcripts or video links.

## 5. To confirm before phase 6

- **Planned sermons in totals.** This plan leaves them out of preaching counts but keeps them in Sermons and Search.
- **Series order.** This plan orders by date even when files are numbered, so a series preached out of order shows in the order it was preached.
