# Preach It: New-User Onboarding Design

**Branch:** `docs/onboarding-design` · **Date:** 2026-12-05 · **Status:** Proposed · **Code references:** `feature/ui-refresh-ph4` (the UI refresh, Phases 0–4)

Preach It works well on one library: the one it was built around. To give it to other preachers, a new user needs a way to point the app at their own folder of sermons and get a useful index, without learning our folder conventions first. This document proposes an onboarding flow in which Claude studies a few sample documents and proposes how to index the rest, and the user confirms it before anything runs at scale.

## Summary

- Onboarding produces an **indexing profile**: a small JSON file describing how this person's library is laid out (which files count, what a series is, where dates live, what their documents look like).
- **Claude proposes the profile once**, from a folder listing and 6–8 sample documents. The user reviews it as a preview of extracted results, not as a settings form, and corrects it.
- The indexer **reads the profile instead of today's hardcoded rules**. The current library becomes one profile among many, and indexing stays deterministic apart from the existing per-sermon Claude call.
- A **dry run** on a larger sample reports hit rates and an estimated cost before the full run.

## Goals and non-goals

**Goals**

1. A new user with an unfamiliar folder layout gets a correct index (series, order, dates, locations, titles, scripture) on the first full run.
2. Few decisions for the user, and every decision is about their own documents ("Is this date right?"), not about the app's internals.
3. The user sees exactly what is sent to Claude before it is sent.
4. A cost estimate before any spend beyond the small analysis call.
5. Existing installs behave exactly as before, with no onboarding shown.

**Non-goals (for now)**

- Generating per-user parsing code. Claude fills in a constrained profile; it never writes code that runs.
- Legacy `.doc` and `.pages` files. Users are asked to convert them (see §6).
- Audio or video. Transcripts belong to the separate sermon-library workflow.
- Multi-user or shared libraries.

---

## 1. What the indexer assumes today

These rules fit the current library and nobody else's. Each one becomes a field in the profile.

| Assumption | Where | What a new user sees |
|---|---|---|
| A series is a folder containing a `.library` marker file; the series name is built from the last two path parts | `_find_sermon_folders` in `sermon_indexer.py` | No marker files, so every sermon lands in one root "series" named after the top folder |
| Only `.docx` files are read (skipping `~$` lock files) | `_collect_documents` in `sermon_indexer.py` | PDFs, text files and exports are silently ignored |
| The preached date and location are in the Word footer | `search_index.py` appends the footer to the text sent to Claude; the prompt says "often found in document footer or header" | Dates kept in filenames or folder names are often missed |
| Series order comes from the filename: "Part N", "Week N", "Session N", a leading number, "Message N" | `_determine_series_order` in `sermon_indexer.py` | Series ordered by date, or named by date, come out unordered |
| Each document is an **outline** with the main text next to the title, quoted from NKJV | `resources/default_prompt_template.txt` | Manuscripts and note-style documents get weaker titles, main-text roles and application points |
| One document holds one sermon | Implicit everywhere | Files holding several sermons, or a series in one file, index as one sermon |
| Drafts and old versions live elsewhere | Implicit | "Sermon - FINAL v2.docx" and "Sermon - old.docx" both get indexed and appear as duplicates |

Most of the per-sermon extraction is already done by Claude (title, date, location, scripture, topics, summary). So onboarding mainly has to work out **the library's structure** (which files, which series, what order) and **adapt the prompt** to this person's documents. It does not need a new extractor per user.

## 2. The indexing profile

The profile is the single output of onboarding and the single new input to the indexer. It is a JSON object with a validated schema. Every field has a default, so a missing field means "behave as today".

```jsonc
{
  "version": 1,
  "formats": ["docx", "pdf"],                      // readers to use
  "skip": ["**/Drafts/**", "*handout*", "*- old.*"], // glob patterns, relative to the sermon folder
  "duplicates": { "prefer": "latestModified" },     // when names differ only by "v2", "FINAL", "copy"

  "series": {
    "rule": "folder",          // marker (today's .library) | folder | filenamePrefix | none
    "depth": 1,                // for "folder": which level below the root is the series
    "name": "folderName"       // folderName | lastTwoParts (today) | pattern
  },
  "order": { "rule": "filenameNumber" },          // filenameNumber (today) | date | filename

  "date": {
    "sources": ["filename:YYYY-MM-DD", "footer", "header", "fileModified"],  // tried in order
    "format": "MDY"            // how to read ambiguous dates such as 03/04/22
  },
  "location": {
    "sources": ["footer"],
    "default": "Grace Community Church",          // used when no source gives one
    "aliases": { "GCC": "Grace Community Church" }
  },
  "title": { "source": "firstHeading" },          // firstHeading | filename | documentTitle | claude (today)

  "document": {
    "style": "manuscript",     // outline (today) | manuscript | notes | slides
    "sermonsPerFile": "one",   // one | many
    "translation": "ESV"
  },
  "promptHints": [
    "The main text is labelled 'Text:' on the line under the title."
  ],
  "examples": [],              // corrected sample extractions, used as worked examples (§3, step 4)
  "seedTopics": ["Grace", "Prayer", "Suffering"]
}
```

Design rules:

- **Deterministic first, Claude second.** Fields with a deterministic rule (skip patterns, series, order, a filename date) are applied by the indexer itself, so they also work when Claude is turned off. Hints for what only Claude can read (document style, where the main text sits, aliases) go into the prompt.
- **Only fixed choices.** Claude chooses from enumerated values and writes short hint strings. It cannot add rules the indexer doesn't implement, and the schema is validated before the profile is saved.
- **The current library is a profile.** `series.rule: "marker"`, `name: "lastTwoParts"`, `order: filenameNumber`, `date.sources: ["footer"]`, `style: "outline"`, `translation: "NKJV"`. On upgrade, an install with `.library` files and no profile gets this profile written for it silently (§7).
- **Where it lives.** It lives in the sermon folder as `.preachit/profile.json`, so it travels with the library across machines, as relative paths already do. Config keeps a pointer and a copy for when the folder is read-only. (Open question 3.)

## 3. The onboarding flow

Onboarding starts on first run when no database is configured, and can be re-run from Settings. It is a full-screen wizard in the new renderer.

### Step 1: Choose the folder (local, no Claude)

The user picks their sermon folder. The app scans it locally and shows what it found within a second or two:

- File counts by type, flagging the ones we can't read yet (`.doc`, `.pages`).
- The folder shape: depth, how many folders hold documents, typical files per folder.
- Filename patterns: dates, numbering, "Part N", repeated suffixes such as "FINAL" or "v2".
- The spread of file-modified dates, as a rough "your library covers 2009–2026".

The scan runs in the indexer as a new mode (§5). Its output, a **folder summary**, is reused in step 3.

### Step 2: Choose samples

The app proposes 6–8 documents chosen for variety: different folders, years, file types and sizes, plus one from the most common filename pattern and one outlier. The user can swap or add files.

This screen states plainly what will be sent to Claude: the text of these documents and the **list of file and folder names** (no other contents). Nothing is sent until the user continues.

### Step 3: Claude proposes a profile (one call)

A single structured-output call (§4) receives the folder summary and the sample documents and returns:

- a draft profile,
- a confidence for each field (`high` / `medium` / `low`) with a one-line reason,
- up to five **questions for the user**, each with suggested answers, for example:
  - "Files under /Archive look like earlier versions of sermons elsewhere. Skip them?" (Skip / Keep)
  - "Is 'GCC' Grace Community Church?" (Yes / No, it's …)
  - "Dates like 03/04/22: is that 4 March or 3 April?" (Day first / Month first)

The questions appear first, as one short screen.

### Step 4: Review as a preview

Instead of showing the profile's fields, the app runs the draft profile over the samples and shows **what it would extract**: one row per sample with title, date, location, series, order and main text, each with an edit control. Low-confidence cells are highlighted.

When the user corrects a cell:

- If the correction implies a rule (all dates are wrong in the same way, or a series is split wrongly), the corrections go back to Claude for **one revision pass** of the profile, and the preview refreshes.
- Otherwise the corrected extraction is stored in `profile.examples` and included in the per-sermon prompt as a worked example.

A "Show settings" link opens the profile as a form for users who prefer that, but the preview is the main path.

### Step 5: Dry run and cost estimate

The app indexes about 25 more documents, not counted among the samples, into a scratch database and reports:

- **Hit rates:** "Date found in 23/25 · Location 25/25 · Series 25/25 · Main text 21/25", with the misses listed and clickable.
- **Estimated cost** of the full run, from the real token counts of the dry run and the number of documents: normal and Batch API (half price, results within hours).
- **Estimated time.**

The user can go back to step 4, or start the full run.

### Step 6: Full index

The normal indexer runs with the profile. Existing features apply unchanged: file hashes, preserved edits, archived flags and the search rebuild. When it finishes, the user lands in the library.

## 4. The analysis call

- **Model:** the strongest available model (`claude-opus-5-5`), whatever the user picks for per-sermon indexing. It runs once per onboarding, and getting the profile right affects every later call. Cost is about 30–60k input tokens, roughly $0.15–0.30.
- **Input:** the folder summary (paths only, capped at a few thousand entries, sampled if larger); each sample's body text, its header and footer paragraphs kept separate and labelled, its heading-style structure, and its filename and modified date.
- **Output:** structured outputs (`output_config.format`) with a JSON schema that mirrors the profile schema, plus the `confidence` and `questions` arrays. The indexer validates it against the same schema the profile loader uses.
- **Refusals:** check `stop_reason` before reading the content, and enable the server-side `fallbacks` parameter.
- **Revision pass:** the same call, with the previous profile and the user's corrections appended as a second user turn.
- **Without an API key:** step 3 is skipped and step 4 starts from a profile guessed by local heuristics (today's rules, plus filename-date detection). The wizard still works; it just asks more of the user.

## 5. Architecture changes

All Claude access stays in the Python indexer, which already owns the Anthropic client and the document readers. The Electron side keeps talking to it through the existing subprocess and streamed-JSON events.

**Indexer (`src/Application/Indexer/`)**

- `profile.py`: the schema, defaults, validation, load/save, and the "current library" profile.
- Replace the hardcoded rules with profile lookups: `_find_sermon_folders` (series rules), `_collect_documents` (formats, skip patterns, duplicates), `_determine_series_order` (order rules), and date/location resolution from deterministic sources before the Claude result is used.
- Prompt assembly: inject `document.style`, `translation`, `promptHints`, `examples` and `location.aliases` into the template. A custom prompt template saved in config still wins.
- Readers: a small interface over `search_index.read_document` with `docx` (existing), `pdf` (via `pypdf`, with a warning for scanned PDFs that have no text layer), and `txt`/`md`.
- New run modes, each emitting a single JSON result event:
  - `--scan` → folder summary (step 1)
  - `--analyze-samples <files…>` → draft profile, confidence, questions (step 3)
  - `--preview <files…> --profile <json>` → extractions for the preview (steps 4–5), written to a scratch database, never the real one
- Batch API support for the full run (submit, poll, apply results). This also benefits `--reanalyze`.

**Electron**

- `main.js`: channels `onboarding:scan`, `onboarding:analyze`, `onboarding:preview`, `onboarding:saveProfile`, and the cost estimate. Each spawns the indexer in the matching mode. They are refused while an index is running, like the existing writes.
- `config.js`: `profilePath`, `onboardingComplete`.
- Renderer: `views/Onboarding.svelte` with one component per step, reusing the component library. The preview table and hit-rate list are new domain components.

**Changing the profile later**

Settings shows the profile and offers "Re-run onboarding". When the profile changes, the app says what the change costs:

- Structural fields (skip, series, order, deterministic date sources) are re-applied without Claude, like `--reparse-scripture`.
- Prompt fields (style, hints, examples, translation) only affect sermons indexed from then on, unless the user chooses `--reanalyze`, which is shown with its cost estimate.

## 6. File formats

| Format | Plan |
|---|---|
| `.docx` | Supported today |
| `.pdf` | Add with `pypdf`. A PDF with no text layer is reported as "scanned, can't read yet" rather than indexed empty |
| `.txt`, `.md` | Add; trivial |
| Google Docs | Supported through Google Drive for desktop exports, or the user downloads as `.docx`. No Drive API integration |
| `.doc`, `.pages`, `.rtf` | Not supported. Step 1 lists them and links to a short "convert these" help page. Revisit if users ask (LibreOffice headless can convert, but bundling it is heavy) |

## 7. Existing installs

- When the app starts with a configured database and no profile, and the sermon folder contains `.library` files, it writes the current-library profile and marks onboarding complete. Indexing behaviour doesn't change.
- **Acceptance test:** running the onboarding flow on the current library, accepting Claude's suggestions with only the corrections the preview asks for, should produce the same series, order and dates as today's index of a copy of the real database.

## 8. Distribution prerequisites

Onboarding is not the first obstacle a new user meets. These need decisions before the wizard is worth building.

**API access.** Today each user pastes an Anthropic API key into Settings. That's fine for technical users and a wall for most pastors. Options:

1. **Bring your own key** (today), with a guided setup screen: create a Console account, add credit, paste the key, then a test call.
2. **A hosted proxy** run by us: the app signs in to our service, which holds the key and calls Claude. Users don't need an account, but we carry the cost, a server, abuse limits, and a privacy policy, since sermon text passes through our service.
3. **Both:** the proxy with a free allowance for onboarding and a first index, and BYO key for heavy use.

**Cost.** Rough per-sermon cost for the per-sermon analysis, assuming about 4k input and 1k output tokens per outline. Manuscripts run 2–3× longer, and thinking adds output tokens on newer models:

| Model | Per sermon | 500 sermons | 500 via Batch API |
|---|---|---|---|
| Claude Haiku 4.5 (current default) | ~$0.01 | ~$5 | ~$2.50 |
| Claude Sonnet 5.5 | ~$0.02 | ~$10 | ~$5 |
| Claude Opus 5.5 | ~$0.04–0.06 | ~$20–30 | ~$10–15 |

The dry run (step 5) replaces these guesses with numbers measured on the user's own documents.

**Privacy.** Sermons are personal. The onboarding screens say what leaves the machine and when. Without a key, or in no-Claude mode, nothing does.

**Packaging.** The bundled-Python build already exists for Windows and macOS arm64. An Intel macOS build, code signing and notarisation are separate prerequisites for wider distribution.

## 9. Phases

Each phase leaves the app shippable.

| Phase | Scope | Needs Claude |
|---|---|---|
| **A. Profile layer** | `profile.py`, indexer reads the profile, current library expressed as a profile, silent upgrade (§7), PDF/txt readers | No |
| **B. Wizard without Claude** | `--scan`, `--preview`, scratch database, wizard steps 1, 2, 4 and 6 with a heuristic draft profile, profile form in Settings | No |
| **C. Claude analysis** | `--analyze-samples`, questions screen, revision pass, examples in the prompt | Yes |
| **D. Dry run and cost** | Step 5, hit rates, cost estimate, Batch API for the full run and for `--reanalyze` | Yes |
| **E. Distribution** | API-access decision (§8) and its implementation, guided key setup or proxy sign-in, help pages | Depends |

Phase A is worth doing even if the rest waits: it turns the hardcoded rules into tested, documented options.

**Delivered by the library layout (2.4.0).** Without Claude and without a profile file:
- *From phase A:* the folder-layout rules of the profile (what a series is, its order, the date and location from the path), as the `library_layout` stored in the database, with the current library as the `markers` layout and no change for existing installs. Not done: `profile.py` as a whole, skip rules, document-content rules (dates in headers), PDF/txt readers.
- *From phase B:* setup step 2 with a heuristic draft (`layout:suggest`) and a preview of extracted values (`layout:preview`), and the layout form in Settings with a reviewed re-apply (`--reapply-layout`; the form was removed in 3.0, where setup copies the library into one structure instead). Not done: `--scan`, `--preview` in the indexer, a scratch database, sample selection.
- *Open question 3:* answered for the layout: it lives in the library database, nothing is written into the sermon folder.

## 10. Testing

- **Fixture libraries** in `tests/fixtures/`: three or four small synthetic libraries with different layouts (folder-per-series with date filenames, flat folder of PDFs, manuscripts with dates in the header, a library with drafts and "FINAL v2" duplicates), each with an expected-results file.
- **Python:** profile validation and defaults; each series, order, date and skip rule against the fixtures; the current-library profile reproduces today's results on the existing fixtures.
- **Analysis call:** record the structured responses for the fixture libraries once and replay them in tests. A separate, opt-in script runs the real call against the fixtures to catch prompt regressions (it costs money, so it never runs in `npm test`).
- **Renderer:** wizard steps against a stubbed `window.electronAPI`, following the existing `tests/renderer` pattern.
- **Acceptance:** §7, against a copy of the real database, never the original.

## 11. Open questions

1. **API access model** (§8). This decides whether phase E is a settings screen or a service.
2. **Multi-sermon files.** How common are they? Supporting `sermonsPerFile: "many"` means splitting documents into sermons, which touches the one-row-per-file assumption in `sermons.filepath`. It could be deferred to "detected and reported, not split".
3. **Writing into the sermon folder.** Is it acceptable to create `.preachit/` in the user's documents folder, or should the profile live only in config? *For the folder layout: neither; it is stored in the library database (library-layout-plan.md).*
4. **Topic seeding.** Should `seedTopics` replace the default topic list for a new user, or be added to it? This depends on how the topic list work on `feature/ui-refresh-ph4` settles.
5. **Sample size.** Are 6–8 samples enough for large libraries with layouts that changed over the years? Possibly sample per era: one or two from each span of years the scan finds.
