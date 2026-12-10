# 2.5.1 implementation plan

The v-next items of the [roadmap](roadmap.md), released as 2.5.1. Ask your library (2.5.0) is already on `main`. No schema change: the database stays at v9.

Decisions taken before work started:

- **Settings:** three tabs, **General** (appearance, keyboard shortcuts, about), **Library** (sermon folder, layout, database, topics, locations) and **AI**. The Topics, Locations and Library layout pages stay subpages, reached from the Library tab, with breadcrumbs back to it.
- **Indexing:** only **Normal** stays visible; every other mode goes under a collapsed **Advanced** section.
- **Search examples:** hidden and shown again from the Search page only, remembered on this computer.
- **Release branching:** prune old prereleases in CI, and protect the `release` branch on GitHub.

Work happens on `feature/v2.5.1`, one commit per task, in one pull request into `main`.

## Phase 1: Settings tabs

1. **Tabs in the address.** `#/settings/general`, `#/settings/library`, `#/settings/ai`; `#/settings` alone is General. The tab is a route segment beside the existing subpages (`topics`, `locations`, `layout`), so Back/Forward and the sidebar's "back to where you left it" work for tabs too. Uses the `Tabs` component.
2. **Links.** Every link into a part of Settings goes to its tab: the chat's **Open Settings** and Settings → Topics' "turn on Claude" link to `#/settings/ai` (the `?section=ai` scroll is retired), Indexing's Claude line to `#/settings/ai`, the Library status "choose your sermon folder" link, the library screens' **Open Settings** and setup's **Skip setup** to `#/settings/library`. Arrow keys in the tab list replace the history entry; a click adds one. The Topics, Locations and Layout breadcrumbs read **Settings › Library › …** and go back to the Library tab.
3. **Tidy each tab.**
   - General: Theme; Keyboard shortcuts; About (version, schema) as plain rows.
   - Library: Sermon folder and Database first (where the library is), then Layout, Topics and Locations as one "Organize" group of summary rows, each with its action button, so the three subpages read as one set.
   - AI: Claude on/off and the API key first; Indexing (model, prompt template) and Ask your library (chat models, saved chats) as two sections, each shown fully only when it applies. Labels say what each control does in a few words.
4. **Tests.** Renderer tests for the tab routing, the tab links, and the moved controls (the chat tests open `#/settings/ai`).

## Phase 2: Indexing options

1. **Normal** is the only mode shown by default. The other five (Rebuild search, Re-parse scripture, Full re-index, Re-apply the library layout, Re-analyze scripture roles) sit in a collapsed **Advanced** disclosure, which opens on its own when an advanced mode is the chosen one (for example after a run).
2. Shorter, plainer descriptions; each says what is read and whether Claude is called, in the same order.
3. Tests: Normal visible, the advanced modes hidden until opened, choosing one and starting it runs that mode.

## Phase 3: Search "Try" examples

1. A **Hide examples** button on the Try box; once hidden, a **Show search examples** link on the empty Search page brings them back.
2. Stored in `localStorage` (`preachit.searchExamplesHidden`) through the search store, as recent searches are.
3. Tests: hide, survives a remount, show again.

## Phase 4: Topics view

1. **Group names more prominent:** larger, primary-colour group headings with the group count, set off from the topics under them.
2. **Collapsible groups:** each heading is a button (`aria-expanded`); **Expand all** / **Collapse all** in the list tools when arranged by group. Collapsed groups are remembered on this computer (`preachit.topicGroupsCollapsed`, by group name). While the list is filtered, groups with matches show open, so a filter never hides its own result; a group holding a chosen topic shows its count of chosen topics while collapsed.
3. Tests: collapse, expand all / collapse all, persistence, the filter override.

## Phase 5: Release housekeeping

1. **Prune prereleases:** after publishing a prerelease from `main`, CI deletes all but the newest five prereleases and their tags (`gh release delete --cleanup-tag`). Full releases are never touched.
2. **Protect `release`:** a repository ruleset like `protect-main` (no deletion, no force push), which still allows `git push origin main:release` fast-forwards.
3. `BUILD_INSTRUCTIONS.md` and the roadmap say so.

## Phase 6: Release

1. `package.json` version 2.5.1; release notes; roadmap (v-next done); `CLAUDE.md` where it describes Settings and the routes.
2. Full test suite, code review of the whole branch, fix the findings, open the pull request.
