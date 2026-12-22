# Preach It 2.x: release notes

Version 2 rebuilds Preach It around a new interface and a new database format. This page covers what the move from 1.x does to your library: which database changes happen, where the backups go, and which optional passes cost Claude calls.

**Last 2.x release: 2.5.2, database format (schema) v9.** For 3.0, which removes the Layout page these notes mention, see [release-notes-3.md](release-notes-3.md).

## Your data, from 1.x to 2.4

### One upgrade, from v0 to v9

A 1.x library database has no version number (v0). When 2.x opens it, a banner offers **Upgrade database**. One click applies every change below in order. Each change runs in its own transaction, so one that fails leaves the database at the version before it, and it can be retried.

| Version | Arrived in | What it changes |
|---|---|---|
| v1 | 1.1.0 | Records the 1.x schema as the starting point. Nothing is rebuilt. |
| v2 | 1.1.0 | Edits made in the app (title, summary, date, location) are stored apart from what the indexer found, so re-indexing never overwrites them. |
| v3 | 1.1.0 | Rebuilds the list of Bible books: 66 in canonical order, Psalms once, Song of Solomon added, about 400 abbreviations. |
| v4 | 1.1.0 | Converts every scripture citation into exact verse ranges, keeping the text as written and its context. That makes passage search work by overlap ("Rom 8:30" finds a sermon on Romans 8:28-30). |
| v5 | 1.1.0 | Adds full-text search over titles, summaries, topics, scriptures, application points, series and the body text. |
| v6 | 2.1.0 | Turns every theme and category into a topic, keeping what Claude originally returned so the topics can be redone without Claude. |
| v7 | 2.2.0 | Adds merged location names ("OGBC" = "Oak Grove Baptist Church"). Nothing is merged until you do it. |
| v8 | 2.3.0 | Removes the six tables only the classic interface read (themes, categories, scriptures and their links). Their data has been in the newer tables since v4 and v6. The upgrade checks this first and warns about any sermon whose data only the old tables held. |
| v9 | 2.4.0 | Adds a year to each sermon, filled in from its date, so a sermon whose folder gives a year but nothing gives an exact date still counts in its year. |

What is kept through every step: every sermon, its id, your edits, archived sermons, every scripture citation (one that can't be parsed is kept as written, never dropped) and every theme and category, which become topics.

After upgrading, run **one normal index with Claude off**. It reads each document's body text for full-text search and costs nothing.

### Backups

Every backup is written next to the database, in the same folder (for you, the OneDrive `Sermon_Library` folder).

| File | Written | Kept |
|---|---|---|
| `sermon_index.db.pre-v<N>.backup` | By **Upgrade database** before it changes anything; `<N>` is the version it upgrades to. Going from 1.x straight to 2.4 writes one file, `pre-v9`; upgrading release by release writes one per release (`pre-v6`, `pre-v7`, `pre-v8`, `pre-v9`). | Until you delete it. A later upgrade to the same version replaces it. |
| `sermon_index.db.pre-topics-<date>-<time>.backup` | Before each **Apply** of a topic consolidation (Settings → Library → Topics). | A new file each time. The oldest is the library just before topics were first applied. |
| `sermon_index.db.pre-layout-<date>-<time>.backup` | Before each **Apply** of a library layout (Settings → Library → Layout). | A new file each time. |
| `sermon_index.db.backup` | Before every indexing run. | Replaced by the next run. |
| `sermon_index.db.premigration.backup` | Once, when stored document paths were made relative to the sermon folder (1.0.x). | Until you delete it. |

`sermon_index.topic_proposal.json`, written by **Propose topics**, is not a backup. It is the proposal you review before applying it.

To go back, quit the app, rename `sermon_index.db` out of the way, and rename the backup you want to `sermon_index.db`. To return to 2.3, restore `pre-v9` and reinstall 2.3; to return to 2.2, restore `pre-v8` and reinstall 2.2.

**Every copy of the app that opens the library needs 2.4 before you upgrade.** Version 2.3 opens a v9 database with a "newer Preach It" banner and refuses to index it. **For 2.3, the same held for v8:** OneDrive syncs the upgraded file everywhere. Version 2.2 opens a v8 database with a "newer Preach It" banner. Browsing still works, but indexing is refused, and **Open document** and **Show in folder** fail, because 2.2 still reads the removed tables. Earlier 2.x versions behave the same way with a database newer than they know.

### Settings

Settings stay in `~/.sermon-index/config.json` (the folder `PREACHIT_CONFIG_DIR` names, when set).
- **2.5:** three new settings for the chat, `enableChat` (off), `chatModel` and `examineModel`. Saved chats go in a `chats` folder beside `config.json`, never in the library database.
- **2.2:** the Anthropic API key moves into the macOS Keychain on the first launch, and its plain-text copy is removed from `config.json`. macOS may ask to allow access to the "Safe Storage" item; click **Always Allow**.
- **2.3:** the classic interface's `uiVersion` setting is removed from `config.json` the next time a setting is saved.

## Optional passes

None of these are needed for the upgrade. The ones that call Claude cost one API call per sermon, which is about 250 calls for the current library, archived sermons excluded.

| Pass | In the app | Command line | Claude calls | What it does |
|---|---|---|---|---|
| Scripture roles | Indexing → **Re-analyze scripture roles** | `--reanalyze --only scripture-roles` | One per sermon | Classifies each citation as main text, reading, supporting or mention. Until then, a citation from 1.x is "main" if it was marked primary and "supporting" otherwise. Every stored citation and its context is kept, and references that were missed are added (as mentions, unless Claude gives a role). |
| Full re-analysis | (command line only) | `--reanalyze` | One per sermon | Runs the full analysis again on every document, even unchanged ones. Your edits, archived sermons and the topics you chose for a sermon are kept. |
| Topic consolidation | Settings → Library → Topics → **Propose topics**, then **Apply…** | `consolidate_topics.py propose`, then `apply` | One in total | Merges the roughly 600 topics from the upgrade into one short grouped list. Applying needs no Claude and can be repeated. |
| Full re-index | Indexing → **Full re-index** | `--reindex` | One per document, with Claude on | Clears the index and reads every document again. Edits, archived sermons, chosen topics and location merges are kept. |
| Re-apply the library layout | Settings → Library → Layout → **Review changes**, then **Apply** (Indexing → Advanced → **Re-apply the library layout** re-applies the stored one) | `--reapply-layout [--layout <file.json>]` | None | Takes each sermon's series, order, date, place, year and title again from its path and what Claude already read, under the chosen layout. Reads no documents. Your edits are kept. |
| Rebuild search | Indexing → **Rebuild search** | `--rebuild-search` | None | Reads the body text again and rebuilds full-text search. |
| Re-parse scripture | Indexing → **Re-parse scripture** | `--reparse-scripture` | None | Rebuilds the verse ranges from each citation's stored text, for example after a parser fix. |

Command-line passes run as `python src/Application/Indexer/sermon_indexer.py <sermon folder> -d <database> …`, with the API key in `ANTHROPIC_API_KEY` (`--reindex` also needs `--claude` to call Claude). Close the app first.

**Your prompt template.** A custom template from 1.x (`~/.sermon-index/prompt_template.txt`) keeps working. It still asks for the old "primary" flag and for themes and a category, and the app reads both. To get roles and topics from new analyses, use Settings → AI → **Reset to Default**, then merge back any wording of your own.

## What changed in each release

**2.5.2**
- **Titles no longer include the scripture reference.** When a document's heading reads "Title – Judges 10:6-16", Claude sometimes returned both as the title. The default prompt now asks for the title alone, and the indexer removes a scripture reference written before or after the title (after a dash, pipe, colon or comma, or in brackets) whatever the prompt says. A book name alone, as in "Mark: The Servant King", is kept. This applies to sermons analysed from now on: correct one already indexed with **Edit**.
- The default prompt asks for up to 3 topics and up to 2 tone keywords (it was 2–4 and 1–3). A custom prompt of your own is used as it is: use Settings → AI → **Reset to Default** to pick these changes up.
- The sermon detail no longer shows the line saying where its date, location and title came from.
- No database change: nothing to upgrade.

**2.5.1**
- **Settings in tabs.** The long Settings page is now three tabs: **General** (theme, keyboard shortcuts, the version), **Library** (sermon folder, database, and the layout, topics and locations) and **AI** (Claude, the API key, the indexing model and prompt, Ask your library). Topics, Locations and Library layout are reached from Settings → Library, and lead back to it.
- **Indexing** shows only **Normal**, the everyday run. The other modes (Full re-index, Rebuild search, Re-parse scripture, Re-apply the library layout, Re-analyze scripture roles) are under **Advanced**, with plainer descriptions.
- **Search:** the **Try** examples can be hidden (**Hide examples**) and brought back (**Show search examples**). The choice is kept on this computer.
- **Ask your library:** a sermon an answer cites opens in a pane beside the chat (as in Search and Topics) instead of taking you to Sermons, so you can read it and keep asking. **Close** or Escape closes the pane; the link to the sermon showing is highlighted.
- **Topics:** group names stand out, and each group can be collapsed, with **Expand all** and **Collapse all**. Collapsed groups are remembered on this computer; filtering the list shows every group open.
- Only the five newest prereleases are kept on GitHub, and the `release` branch is protected.
- No database change: nothing to upgrade.

**2.5.0**
- **Ask your library**: a chat where you ask about your sermons in plain words ("Have I already used the prodigal son as an illustration?", "Which parts of 1 Peter have I never preached?") and Claude answers by searching and reading the library, citing each sermon as a link to it. It shows what it looked at while it works, and each answer's tokens and estimated cost.
- It is off until you turn it on in Settings → AI → **Ask your library**, and it needs Claude turned on and an API key. Then **Ask** appears in the sidebar under Overview (⌘7) and in ⌘K ("Ask about…").
- What the chat reads to answer (summaries, passages and sermon text) is sent to Anthropic. Nothing is written to your library: the chat only reads it.
- Answers use Claude Opus 5.5 by default (**Chat model**); checking many sermons at once uses Claude Haiku 5.5 (**Model for checking many sermons**). On a copy of the real library a question cost between $0.04 and $0.40 (most under $0.20) and took 10–40 seconds; each answer shows its own cost.
- Not sure what to ask? On a new chat, **Suggest questions** has Claude look over your library (its topics, series and years) and suggest questions that show what the chat can do; click one to ask it. Each suggestion costs one short request, shown with its cost.
- Each answer ends with two or three suggested follow-up questions: click one to ask it. A follow-up builds on the whole chat so far; **New chat** starts over.
- **Copy answer** puts an answer on the clipboard as Markdown, and **Export chat** saves the whole chat as a Markdown file; both write each cited sermon out as its title and year.
- A chat keeps what it has read cached for an hour, so a follow-up after a pause costs much less than the first question.
- Chats are kept on this computer (rename, delete, **Delete all chats** in Settings), not in the library database, so they don't sync through OneDrive.
- The Claude switch in Settings → AI is now called **Enable Claude integration**: it turns Claude on or off for the whole app, indexing analysis and the chat.
- No database change: nothing to upgrade, and no new setup step.

**2.4.0** (database v9)
- **Library layout.** First-run setup asks how the sermon folder is organized: *Location › Year › Series*, *Year › Location › Series*, *Year › Series*, *Series folders*, or *I mark series folders myself* (the `.library` folders, as before). It suggests one from your folders, shows one of your documents with what each folder means, asks when a date in the file names could be read two ways, and previews what the layout reads from a sample of documents.
- The index takes the series, place, year, date and title from the folders and file names where the layout says so; Claude fills in only what they don't say, and your edits still come first. With Claude off, sermons still get a date, place and title from the file system.
- A sermon with a year but no exact date shows the year, counts in year filters and the Overview, and sorts after that year's dated sermons. A series whose documents have no part numbers is in date order.
- Settings → **Library layout** changes the layout later: **Review changes** shows what changes in the library, and **Apply** re-applies it to every sermon without Claude, after a backup.
- A sermon's detail says quietly where its date, place and title came from.
- An existing library keeps working as before until a layout is chosen. **Upgrade database** once (v9).

**2.3.1**
- A new app icon: an open book on the same dark shell and warm accent as the interface, replacing the one drawn before the 2.3 refresh. Windows gets it at every size the taskbar, Explorer and the installer ask for, and macOS on Apple's icon grid.
- No database change: nothing to upgrade.

**2.3.0**
- The classic interface is gone, along with the **Use classic interface** setting and the `--legacy-ui` / `--new-ui` launch options.
- Database v8 removes the tables only the classic interface read (see above). It needs **Upgrade database** once.
- Clean-up of the code behind the classic interface. The documentation is updated, and now describes the Windows build correctly: `npm run build:win` needs `npm run setup-python` first.

**2.2.0** (database v7)
- Overview dashboard: recently preached, this week in past years, sermons per year, Bible coverage, and what changed in the sermon folder since the last index run.
- Location names: suggested merges, **Rename or merge…**, **Separate**.
- First-run setup for a new library, and **Open…** / **New…** for the database in Settings.
- The API key is encrypted with the Keychain.
- The app reconnects when OneDrive replaces the database file.
- Empty, loading and error states throughout, reduced motion, and an accessibility pass.

**2.1.0** (database v6)
- Topics replace themes and categories. Browse by topic, combine several (all or any), edit a sermon's topics.
- Settings → Topics: consolidation, the vocabulary, and the review queue for new names.

**2.0.0**
- The new interface becomes the default: Search, Scriptures (book, chapter and verse pages), Topics, Sermons, Series.
- **⌘K** searches passages, words or both from anywhere.
- The classic interface stayed available for this release.

**1.2.0**
- The new interface is available from Settings, with dark and light themes.

**1.1.0** (database v1 to v5)
- Edits survive re-indexing.
- Scripture passage search works by overlap, ranked by role.
- Full-text search with spelling tolerance.
- Run modes: Rebuild search, Re-parse scripture, Re-analyze scripture roles.

**1.0.5**
- Re-indexing keeps each sermon's id and archived flag.
- **Open document** and **Show in folder**.
- Edits are blocked while the indexer runs.
- **Stop** stops a run.
