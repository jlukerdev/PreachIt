# Roadmap

What is planned after 3.0.0. This page captures intent only: what we want and why. Implementation planning happens per item when work starts.

## Library management (done: 3.0.0)

Preach It manages the sermon folder: an Inbox, filing, extra files, moving and renaming, planned sermons, and copying an older library into the new structure. See `release-notes-3.md`.

## Done in 2.5.0 and 2.5.1

Ask your library shipped in 2.5.0 and the rest of this section in 2.5.1.

### Release branching (done)

- `main` is the mainline development branch; the `release` branch carries released versions.
- GitHub Actions publish a **prerelease** (`v<version>-pre.<run number>`) on every push to `main` that changes `src/`, and a **release** (`v<version>`) when a push to `release` has a version with no release yet. See `BUILD_INSTRUCTIONS.md`.
- The `release` branch is protected like `main` (ruleset `protect-release`: no deletion, no force push), and CI keeps only the newest five prereleases.

### Settings cleanup (done)

Most settings sit on one long page. Split them into tabs, one per setting namespace.

- For each namespace, inspect the current UI and tidy it: group related controls, sharpen labels, cut visual noise.
- **Topics** and **Locations** move into the same tab as the Library settings, since they are part of managing the library.

### Indexing options (done)

The indexing options are confusing shown all together.

- Keep the common options visible and put the advanced ones in a dropdown.
- Reword options where it makes them clearer, without adding wordiness.

### Search: "Try" examples (done)

The example searches on the Search screen are useful, but there is no way to get rid of them.

- Let the user hide them.
- Let the user bring them back later.

### Topics view (done)

- Make group names more prominent in the list.
- Make groups collapsible, with expand all / collapse all buttons.

## Next

### Drop the older library structure

- Stop opening a library that hasn't been reorganized, except to copy it into the new structure.
- This removes the `markers` and `levels` layouts everywhere but in the import, along with **Re-apply the library layout**.

### Overview widgets

- Turn the Overview page into a set of widgets the user can place and arrange, with the layout saved.
- Plan a set of new widgets that would be useful on it (to be brainstormed before building).

### More AI ecosystems

- Support AI ecosystems beyond Claude, and let the user choose which one to use.
- Covers everything Claude does today: indexing analysis, topic consolidation and Ask your library.

### Update check

- Check GitHub for new releases and tell the user when one is available.
- An option to include prereleases (the ones published from `main`), so a user can opt in to test builds.
- Installing the update from within the app is part of this.

### Preaching transcripts

- A way to capture the full text of a preaching transcript and store it with the sermon in the index.
- To decide when planned: where transcripts come from (pasted, imported from a file, or fetched from a linked video), and whether they are searchable alongside the document body text.

### Video links

- Add a link to the video of a sermon (YouTube, Facebook, etc.), stored with the sermon and opened from its detail page.
- Possibly a natural home for fetching a transcript later.

### Batch indexing

- Indexing runs in batches when there are a large number of documents to index, instead of one long run.
- To decide when planned: batch size, whether a batch can be paused and resumed, and how progress and cost (for Claude analysis) are shown across batches.

### More document formats

- Parse document formats other than Word (.docx).
- May include cloud parsing through the agent API for formats that are hard to read locally.
