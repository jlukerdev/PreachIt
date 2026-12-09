# Upgrade Guide: moving your library to the new Preach It

Do this once. The UI refresh is finished: this guide takes a 1.x library to the current release.

**Current state:** complete (Phases 0–6, then the library layout), app version 2.4.0, database schema v9. Phase 4 added the topic tables, Phase 5 the location names, Phase 6 removed the classic interface and the tables only it read, and 2.4 adds the library layout and a year for sermons with no exact date. [Release notes](release-notes-2.md) has what each database version changes, every backup file, and the optional Claude passes.

## 1. Before you start
1. Quit Preach It.
2. Make sure OneDrive shows the database folder as fully synced. Don't upgrade while a sync is in progress.
3. Make your own copy of `sermon_index.db`, for example `sermon_index.db.before-upgrade`. The app also makes a backup, but a copy you made yourself is the easiest way back.
4. Your settings stay where they are, in `~/.sermon-index/config.json`, and the new version reads them unchanged.
5. If another computer also opens this library (it syncs through OneDrive), install the new version there too before upgrading. An older version can't index an upgraded database, and 2.2 can't open documents from one.

## 2. Build and install
From `src/Application/App/electron`:
```bash
git checkout main && git pull       # 2.4.0 is on main
./setup.sh                          # installs dependencies and checks Node/Python
npm test                            # should pass before you build
npm run build:mac                   # creates dist/Preach It-<version>-arm64.dmg
```
Open the DMG and drag Preach It into Applications, replacing the old app. The build is not Developer ID signed, so macOS will block the first launch. Allow it in System Settings → Privacy & Security → **Open Anyway**.

## 3. Upgrade the database
1. Open Preach It. A banner says the database needs an upgrade (from v0, or from the version an earlier 2.x left it at, to v9).
2. Click **Upgrade database**. Before it changes anything, it writes `sermon_index.db.pre-v9.backup` next to the database. It takes a few seconds. Step v8 removes tables only the classic interface read; their data is already in the newer tables, and the upgrade warns in the Indexing log if any sermon's isn't. Step v9 adds a year column, filled in from each sermon's date.
3. Run **one normal index** with Claude off. This fills in each sermon's body text for full-text search and costs nothing.

**Your API key moves to the Keychain.** On the first launch, the app encrypts the Anthropic API key from `config.json` with the macOS Keychain and removes the plain-text copy. macOS may ask to let Preach It use its "Safe Storage" Keychain item: click **Always Allow**. Because the build isn't Developer ID signed, macOS can ask again after you install a new build. If you click Deny, or the key can't be read for another reason, Settings → AI says so: enter the key again there. Settings only shows the key's last four characters from now on.

## 4. Optional: better scripture roles (costs API calls)
Your custom prompt (`~/.sermon-index/prompt_template.txt`) still asks for the old "primary" scripture flag. It keeps working, but to get the new main / reading / supporting / mention roles:
1. In Settings → Prompt template, click **Reset to Default**. Copy out any custom wording first if you want to keep it, then merge it back in.
2. In Indexing, choose **Re-analyze scripture roles** and run it. It makes one Claude call per non-archived sermon (about 250).

## 5. Tidy the topics (one Claude call)
The upgrade turns every theme and category into a topic, so at first Topics lists about 600 of them, many used once. Consolidating merges them into one short grouped list.
1. In Settings → AI, make sure Claude is on and the API key is set.
2. Go to Settings → **Topics** (the Topics card → **Manage topics**). It opens on **Consolidation**.
3. Click **Propose topics** and confirm. Claude reads every theme and category in one call (about a minute) and writes a proposal file next to the database (`sermon_index.topic_proposal.json`). Nothing in the library changes yet.
4. Review the proposal on the same tab: the groups and topics with their sermon counts, the old names behind each topic, topics with only one sermon, and old names it did not map. To change it, either:
   - edit the file (**Show file**: groups, topics, and the `mapping` from old names to one or two topics) and come back to the tab; or
   - apply it as it is and adjust afterwards on the **Vocabulary** tab (rename, regroup, merge, delete, aliases).
5. Click **Apply…** and confirm. It backs the database up to `sermon_index.db.pre-topics-<date>-<time>.backup` (a new file each time), replaces the topic list and re-tags every sermon from its stored themes. No Claude calls, and you can apply again (for example after editing the file). Applying again replaces topics and groups you changed on the **Vocabulary** tab with the file's; names you mapped to a topic on the **Review** tab are kept, and so are topics you chose for a sermon.
6. From then on, when Claude uses a name that isn't in the list (or suggests a new topic) while indexing, the name waits on the **Review** tab: add it as a topic, map it to an existing one, or reject it.

Your custom prompt template has no `{topics}` placeholder. You don't need to change it: once the topics are applied, the topic list and how to use it are added after the sermon text automatically. To put the list somewhere specific, add `{topics}` to the template (Settings → AI shows it in the default).

## 6. Merge location names
The same church is often written several ways in the documents ("OGBC", "Oak Grove Baptist Church", "OGBC (online service)"). Merging shows them under one name in lists, filters and counts. Documents and sermons don't change, and a merge can be undone.
1. Go to Settings → **Locations** (the Locations card → **Manage locations**, or the Locations tile on the Overview).
2. **Suggested merges** lists names that look like the same place. Click **Merge** for those that are, or **Not the same place** to stop suggesting it.
3. To merge anything else, click **Rename or merge…** on a location and type or choose the name to show it under. The same dialog renames a location, and **Separate** undoes a merge.

No Claude calls. A full re-index keeps the merges.

## 7. The new interface
From 2.0 the app opens in the new interface, even if you used the original one before.
1. In Settings → Appearance, pick **Dark**, **Light** or **System**.
2. Press **⌘K** anywhere to search: a passage (`Rom 8`), words (`forgiveness`), or both (`rom 8 suffering`). **Scriptures** browses by book, chapter and verse. **⌘/** lists the shortcuts.
3. **Topics** lists the topics by group with sermon counts. Choose one to see its sermons, or several to find sermons with all of them (or any, with the switch). Words, year and book narrow it further. In a sermon's detail pane, **Edit topics** changes its topics; re-indexing keeps your choice, and **Revert** goes back to Claude's.
4. **Overview** is the start page: recently preached, this week in past years, sermons per year, Bible coverage, and how many documents in the sermon folder are new or changed since the last index run (with **Index now**).

The classic interface is gone from 2.3: the app always opens in this one, and Settings no longer offers to switch.

## 7a. Optional: describe how your sermon folder is organised
Your library keeps working as before: series are the folders marked with a `.library` file, and the date and place come from Claude. If your folders say more (for example *Location › Year › Series*, or dates in the file names), the index can take them from there instead.
1. Go to Settings → **Library layout** (the Library card → **Series folders and layout**).
2. Choose how the folders are organised. The page shows one of your own documents with what each folder means, and a preview of what the layout reads from a sample of them.
3. Click **Review changes**. It lists what changes in the library: sermons that move to another series, gain a date, and so on.
4. Click **Apply**. It backs the database up to `sermon_index.db.pre-layout-<date>-<time>.backup`, makes no Claude calls and reads no documents. Your edits are kept: where you edited a date, place or title, your edit still shows.

To go back, choose **I mark series folders myself** and apply again.

## 8. Check it worked
- [ ] The upgrade banner is gone.
- [ ] Your sermon count matches what it was before.
- [ ] Edited titles and summaries, and archived sermons, are still the same.
- [ ] **⌘K** then `Rom 8:30` lists sermons on that passage, and `forgivness` (misspelled on purpose) finds sermons too.
- [ ] Scriptures shows the books shaded, and Romans → 8 shows the chapter's sermons.
- [ ] **Open document** opens the file in Word.
- [ ] Settings → Topics says **Curated** with about 120 topics in about 15 groups.
- [ ] In Topics, choosing **Trust in God** and then **Suffering** lists only sermons with both, and the count beside Suffering matched that number before you chose it.
- [ ] Settings → AI says **Anthropic API key saved …** with the last four characters of your key, and "Encrypted with the macOS Keychain".
- [ ] After merging in Settings → Locations, OGBC lists about 230 sermons, and clicking its count lists the same number in Sermons.
- [ ] The Overview's Index status says what changed in the sermon folder since the last run, or "Up to date".
- [ ] Settings → Library says **Layout: I mark series folders myself**, and Series lists the same series as before.

## 9. If something goes wrong
1. Quit the app.
2. Rename the broken `sermon_index.db` out of the way.
3. Put back your copy from step 1.3, or the newest `sermon_index.db.pre-v<N>.backup` (renamed to `sermon_index.db`). To go back to 2.3, restore `pre-v9`; to go back to 2.2, restore `pre-v8`: 2.2 can browse a v8 database but can't index it or open documents from it. If only applying a library layout went wrong, restore the newest `sermon_index.db.pre-layout-….backup`. If only the topic step went wrong, the oldest `sermon_index.db.pre-topics-….backup` is the database just before the first **Apply** (each later Apply leaves a newer one).
4. Reinstall the previous app version if you need to keep working in the meantime.

## Added by later phases
<!-- Add each phase's upgrade steps here as it lands (new migrations, re-index needs, settings changes). -->
- Phase 4 (2.1.0): the topic tables come with the same **Upgrade database** step (schema v6); the topic step is section 5.
- Phase 5 (2.2.0): the location tables come with the same **Upgrade database** step (schema v7); merging names is section 6. The API key moves into the Keychain on first launch (section 3). The new first-run setup only opens by itself when no sermon folder is set, so it never appears for an existing library (even if OneDrive hasn't synced the database yet).
- Phase 6 (2.3.0): the classic interface is removed, and **Upgrade database** (schema v8) drops the tables only it read; nothing else to do. A library already on 2.2 sees the banner once more (7 → 8, backup `pre-v8`). On the real library every scripture citation, theme and category was confirmed to be in the newer tables first, so the upgrade warns about nothing. The classic interface's setting is removed from `config.json` the next time a setting is saved.
- Library layout (2.4.0): **Upgrade database** once more (8 → 9, backup `pre-v9`) adds `preached_year`, filled in from the dates; nothing else to do. An existing library keeps the `.library` series folders until a layout is chosen in Settings → Library layout (section 7a). Install 2.4 on every computer that opens the library first: 2.3 shows a v9 database with the "newer Preach It" banner and refuses to index it.
