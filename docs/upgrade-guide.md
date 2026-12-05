# Upgrade Guide: moving your library to the new Preach It

Do this once, after the UI refresh is finished and built.

**Current state:** up to date through Phase 3, app version 2.0.0, database schema v5 (Phases 2 and 3 add no migration). Phases 4–6 are not built yet. This guide gets updated as each phase lands.

## 1. Before you start
1. Quit Preach It.
2. Make sure OneDrive shows the database folder as fully synced. Don't upgrade while a sync is in progress.
3. Make your own copy of `sermon_index.db`, for example `sermon_index.db.before-upgrade`. The app also makes a backup, but a copy you made yourself is the easiest way back.
4. Your settings stay where they are, in `~/.sermon-index/config.json`, and the new version reads them unchanged.

## 2. Build and install
From `src/Application/App/electron`:
```bash
git checkout main && git pull       # or whichever branch holds the finished build
./setup.sh                          # installs dependencies and checks Node/Python
npm test                            # should pass before you build
npm run build:mac                   # creates dist/Preach It-<version>-arm64.dmg
```
Open the DMG and drag Preach It into Applications, replacing the old app. The build is not Developer ID signed, so macOS will block the first launch. Allow it in System Settings → Privacy & Security → **Open Anyway**.

## 3. Upgrade the database
1. Open Preach It. A banner says the database needs an upgrade (from v0 to the current version).
2. Click **Upgrade database**. Before it changes anything, it writes `sermon_index.db.pre-v<N>.backup` next to the database. It takes a few seconds.
3. Run **one normal index** with Claude off. This fills in each sermon's body text for full-text search and costs nothing.

## 4. Optional: better scripture roles (costs API calls)
Your custom prompt (`~/.sermon-index/prompt_template.txt`) still asks for the old "primary" scripture flag. It keeps working, but to get the new main / reading / supporting / mention roles:
1. In Settings → Prompt template, click **Reset to Default**. Copy out any custom wording first if you want to keep it, then merge it back in.
2. In Indexing, choose **Re-analyze scripture roles** and run it. It makes one Claude call per non-archived sermon (about 250).

## 5. The new interface
From 2.0 the app opens in the new interface, even if you used the original one before.
1. In Settings → Appearance, pick **Dark**, **Light** or **System**.
2. Press **⌘K** anywhere to search: a passage (`Rom 8`), words (`forgiveness`), or both (`rom 8 suffering`). **Scriptures** browses by book, chapter and verse. **⌘/** lists the shortcuts.
3. Topics shows the current themes and categories for now; the tidied topic list comes in Phase 4.
4. The original interface is still there for this release: Settings → Interface → **Use classic interface** (its Settings has a button to come back). The next release removes it.

Your settings, edits and archived sermons are shared by both interfaces. Edits made in the new one are stored the same way (as overrides), so the original interface shows them too.

## 6. Check it worked
- [ ] The upgrade banner is gone.
- [ ] Your sermon count matches what it was before.
- [ ] Edited titles and summaries, and archived sermons, are still the same.
- [ ] **⌘K** then `Rom 8:30` lists sermons on that passage, and `forgivness` (misspelled on purpose) finds sermons too.
- [ ] Scriptures shows the books shaded, and Romans → 8 shows the chapter's sermons.
- [ ] **Open document** opens the file in Word.

## 7. If something goes wrong
1. Quit the app.
2. Rename the broken `sermon_index.db` out of the way.
3. Put back your copy from step 1.3, or the newest `sermon_index.db.pre-v<N>.backup` (renamed to `sermon_index.db`).
4. Reinstall the previous app version if you need to keep working in the meantime.

## Added by later phases
<!-- Add each phase's upgrade steps here as it lands (new migrations, re-index needs, settings changes). -->
- Phase 4 will add topic tables (a new migration, applied by the same **Upgrade database** step) and a topic review step. Details to come.
