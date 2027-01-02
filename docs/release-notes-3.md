# Preach It 3.0: release notes

Until now Preach It only read your sermon folder. From 3.0 it can look after the folder too: new sermons arrive in an **Inbox**, and the app files them into one structure of years and series. An existing library is **copied** into that structure when you ask for it. The old folder isn't changed.

## What to do if you already have a library

Nothing has to be done at once. After updating, your library opens and works as before: you can browse, search, edit and index it. The Inbox, extra files, and moving and renaming in the app need a library in the new structure.

1. **Update Preach It on every computer** that opens the library, before you reorganize it. Version 2.5.2 can open a library in the new structure, but it refuses to index it.
2. **Let your synced folder finish syncing**, and close Word.
3. Choose **Reorganize library…** in the notice at the top of the app, or **Reorganize…** in Settings → Library. The app reads your library, shows where every sermon will go, and lists what needs a decision. Nothing is copied until you have seen the plan.
4. **Choose a new, empty folder** outside the old one. It can be in OneDrive. It needs room for a second copy of your sermons.
5. When it is done, the app opens the new library. **On your other computers**, wait until the new folder has synced, then choose it in Settings → Library → **Open or create…**.
6. **Work only in the new folder from then on.** Changes made in the old one don't reach it. Keep the old folder until you are sure nothing is missing; the finish screen lists what was left behind.

What comes along: every sermon that has a document, with your edits, topics, archived flags and Claude's analysis. Analyzed sermons aren't analyzed again. If some were never analyzed, the app shows how many and asks before using Claude. Dates, places and titles that came from the old folder and file names are kept as your own edits, since the new names don't carry them.

What to expect:
- **Sermons with no year go to the Inbox**, where you give them a date.
- **Files the app can't match to a sermon stay in the old folder** unless you assign them, or put them in the Inbox to sort out later. You can also add them to a sermon later.
- If you stop halfway, you can go on later, or stop reorganizing: the copies are removed and your old library is as it was.

### If you stay with the older structure for now

- **The Layout page is gone** from Settings → Library, and so is the list for marking series folders. The app can no longer change how an older library is organized, or mark a new series folder. The layout it already has keeps working, and Indexing → Advanced → **Re-apply the library layout** is still there.
- To mark a new series folder by hand, put an empty file called `.library` in it.
- A later release will drop support for the older structure.

## The new structure

```
Sermon Library/
  sermon_index.db             the library database, always here
  .preachit/                  the app's own files, such as backups
  Inbox/                      new sermons wait here
  Set Aside/                  files you keep but don't want indexed
  2025/
    A Holy Temple.docx        a sermon
    Pardon Me/                a sermon with extra files
      Pardon Me.docx
      Slides.pptx
    Series/
      Ephesians/              a series, under the year it starts
        Part 1.docx
```

- Dates are kept in the database, not in file names.
- Documents anywhere else in the folder aren't indexed. Overview lists them, so none disappears unnoticed.
- Move and rename sermons in the app where you can. One moved by hand is recognized by its contents, but one that was also edited may not be.

## What's new

- **Inbox.** Put a document, or a folder with a document and its extra files, in `Inbox`. The app suggests a title, date, place and series, shows where it will go, and files it when you click. **Undo** puts it back. If Claude is on, it analyzes the sermon after filing.
- **Shortcuts follow the sidebar.** ⌘1 (Ctrl+1 on Windows) opens the first page in the sidebar, ⌘2 the second, and so on. With the Inbox at the top, Overview is now ⌘2. The full list is under Settings → General → **Show shortcuts**.
- **Set aside.** For anything in the Inbox that shouldn't become a sermon, such as scans of handwritten notes, **Set aside** moves it to the `Set Aside` folder in your library. Nothing in that folder is read, indexed or sent to Claude, and you can also put files there yourself. **Undo** puts it back. A sermon that is already in your library has to be deleted from it first.
- **Extra files.** Slides, handouts and other files are listed with their sermon or series, and can be opened and added there.
- **Moving and renaming.** Move a sermon to another year or series, or rename a series, and its files follow.
- **Planned sermons.** A sermon dated after today is marked **Planned** in its details and listed under Upcoming on Overview. It isn't counted as preached until its day. This works in older libraries too.
- **Backups.** A library in the new structure keeps its last 10 database backups in `.preachit/backups`, and one can be restored in Settings → Library. They hold the database, not your documents.
- **One library folder.** The database is always in the library folder, so there is no separate database setting.

## 3.0.1

- **The Inbox says what happens after filing.** The form, the message after filing and a notice in the Inbox say that indexing starts automatically.
- **A quieter Sermons list.** The Edited and Planned labels are gone from the list. They are still in a sermon's details, and the list can still be filtered to planned sermons.

## 3.0.2

- **Start a new sermon.** In the Inbox, **New Sermon** asks for a name, makes a Word document from your template, saves it in the Inbox and opens it. It stays there until you file it. Choose the template, a Word document (`.docx`) or Word template (`.dotx`), the first time you use it, or in Settings → Library. Your template isn't changed. If you edit it, the next sermon you start has the changes. Each computer has its own template setting.

## Good to know

- **Use one computer at a time.** Let the folder sync before you file, move or index on another computer. Two computers changing the library at once can leave a sync conflict.
- **A document that is open in Word can't be moved.** Close it and try again.
- **If the app is interrupted while moving files,** it puts them back the next time it starts on that computer.
- **No database upgrade.** The database format is still v9. Coming from before 2.4, use **Upgrade database** first; see the [2.x notes](release-notes-2.md).
