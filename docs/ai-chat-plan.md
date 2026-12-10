# Preach It: Ask Your Library (AI Chat) Plan

**Date:** 2026-12-09 · **Status:** Done (2.5.0) · tasks in [§6](#6-phases-and-tasks)

An in-app chat where the user asks questions about their own sermon library in plain words, and Claude answers by searching and reading the local database through tools. Examples:

- "Have I already used the prodigal son as an illustration at Riverside?"
- "Which sermons dealt with grief without using the word?"
- "How has my teaching on the Sabbath changed since 2015?"
- "Which parts of 1 Peter have I never preached?"
- "Find three sermons I could build on for an Advent series on waiting."

The search box matches words. The chat adds judgement: it tries related words, narrows candidates, reads the likely ones and answers with links back to the sermons.

## Decisions already made

| Topic | Decision |
|---|---|
| Where the agent loop runs | **The Electron main process.** It already holds the API key (`config.js`, `safeStorage`) and the `@anthropic-ai/sdk` dependency (`list-claude-models`). The renderer never sees the key, only events. Anthropic's hosted Managed Agents was considered and rejected: every tool call would have to come back to the desktop app anyway, it bills session time, and it keeps chat history on Anthropic's servers. |
| Where the tools come from | **The existing query layer** (`src/main/db/queries/`). Each tool is a thin wrapper over a query function `(svc, input) => data`, in one tool list (`src/main/chat/tools.js`). The same list can later back an MCP server (see [Later: MCP server](#later-mcp-server)). |
| Turned on in Settings | **Off by default, and hidden unless it can work.** A new setting `enableChat` (Settings › AI › "Ask your library") turns it on. The chat is *available* only when `enableChat`, `enableClaudeIntegration` and a readable API key are all true; otherwise it has no sidebar item, no ⌘K entries and no shortcut, and the main process refuses `chat:*` calls that reach Claude. Turning Claude off or clearing the key hides it again without changing `enableChat`. See [§6 Phase 1](#phase-1-the-setting-and-where-the-chat-shows). |
| Read-only | **The first version has no write tools.** Tagging topics, editing summaries or archiving from the chat may come later, through `WRITE_HANDLERS` (so the indexer lock and `db-changed` still apply), and only after the user confirms each change in the UI. |
| Main model | Claude Opus 5.5 (`claude-opus-5-5`) at effort `medium`, with a model choice in Settings (reuse the `list-claude-models` picker the indexer uses). Opus 5.5's thinking can't be switched off; effort is the speed/cost control. |
| Bulk reading | Claude Haiku 5.5 (`claude-haiku-5-5`) by default inside the `examine_sermons` tool, so reading 40 sermons doesn't fill the main conversation. Its own model choice in Settings › AI (`examineModel`), separate from the chat model, since it decides most of the cost of a deep question. |
| Claude setting | The existing switch "Use Claude when indexing" is renamed **"Enable Claude integration"**: it now turns on Claude for the whole app (indexing analysis, topic proposals and the chat). The config key stays `enableClaudeIntegration`. |
| Chat history | Stored **outside** the library database, in a file under the config folder (`~/.sermon-index/` or `$PREACHIT_CONFIG_DIR`). The library database lives in OneDrive and has a migrated, strict schema; chats are personal and per machine. |
| Privacy | The library stays local, but whatever a tool returns (summaries, snippets, sermon text) is sent to Anthropic. The chat screen says so once. Tools never return the API key or absolute document paths. |

---

## 1. How it fits together

```
Renderer: views/Ask.svelte                     Main process: src/main/chat/
  question ──── invoke('chat:send') ─────────▶  agent.js: tool loop (Anthropic SDK, key stays here)
  activity/text ◀──── 'chat-event' stream ────      │  each tool call ─▶ tools.js ─▶ queries/* ─▶ SQLite
  Stop ──────── invoke('chat:stop') ─────────▶      │  (AbortController)
```

- New IPC: `chat:send` (`{conversationId?, question}` → `{conversationId}`), `chat:stop`, `chat:list`, `chat:get`, `chat:delete`, and a `chat-event` push channel, following the `indexer-output` pattern. Add them to `preload.js` and `lib/api.ts`; the preload/main channel test must still pass.
- Each tool call runs `refreshDatabaseFile()` first (as `handleDatabase` does), so a database swapped in by OneDrive or reopened after indexing is picked up mid-conversation.
- The chat appears only when it is available (turned on, Claude on, a readable API key). `chatStatus(config)` decides, in main (`src/main/chat/availability.js`, the authority) and in the renderer (`lib/chat.ts`, for what to show), agreeing over one fixture. `chat:send` checks it on every call.
- If it is available but no database is open (or it needs upgrading), the view says so, as the other views do.

## 2. Tools

Shaped around the steps of a search, cheapest first. All read-only.

| Step | Tool | Built on | Returns |
|---|---|---|---|
| Cast a wide net | `search_sermons(query, filters?, sort?, limit?)` | `searchUnified` (reads "rom 8 suffering" as passage + words) | Ranked rows: id, title, date, location, series, summary |
| See matches in context | `search_snippets(query, sermon_ids?, limit?)` | **New query:** FTS5 `snippet(sermons_fts, 6, …)` (column 6 is `body`), input through `src/main/db/fts.js` | A few sentences around each match |
| Structured lookups | `sermons_on_passage(reference, roles?)` | `scripturePassage` | Sermons citing an overlapping passage, with role |
| | `browse_topics(topics, match)`, `list_topics()` | `browseTopics`, `listTopics` | Sermons by topic; the vocabulary |
| | `list_sermons(filters, sort)` | `listSermons` | Filter by date range, location, series, year |
| | `scripture_coverage(book?, chapter?)` | `bookStats` / `chapterStats` / `verseStats` | What has and hasn't been preached |
| | `list_series()`, `list_locations()`, `library_overview()` | existing queries | Context |
| Read one sermon | `get_sermon(id)` | `getSermonDetail` | Metadata, summary, topics, citations, series siblings |
| | `get_sermon_text(id, offset?, max_chars?)` | **New query** over `sermon_text.body` | Paged body text (default ~12k chars per page, with `next_offset`) |
| Check many sermons | `examine_sermons(ids, question)` | **New:** one Haiku call per sermon, in parallel (cap ~50 ids, limited concurrency) | Per sermon: `{id, relevant: yes/no/partly, quote, note}` |

Notes:

- Tool results are compact JSON. Strip fields Claude doesn't need (`absolutePath`, `filepath`, file hashes). Cap list sizes and say when a list was cut off, so Claude can narrow instead of guessing.
- `examine_sermons` is what makes the search deep without getting expensive: the main model sees 40 short verdicts instead of 40 full texts, then reads the best 3–4 itself with `get_sermon_text`.
- Validate every tool input against its schema before running it (`strict: true` on the tool definitions); a bad input becomes an `is_error` tool result, not an exception.

## 3. The agent loop

`src/main/chat/agent.js`, using the SDK's tool runner (`client.beta.messages.toolRunner` with `betaTool()` from `@anthropic-ai/sdk/helpers/beta/json-schema`, so no Zod dependency):

```js
const Anthropic = require('@anthropic-ai/sdk').default;
const { betaTool } = require('@anthropic-ai/sdk/helpers/beta/json-schema');
const { TOOLS } = require('./tools'); // [{name, description, inputSchema, handler(svc, input)}]

async function runChat({ apiKey, model, history, question, svc, emit, signal }) {
  const client = new Anthropic({ apiKey });
  const tools = TOOLS.map((t) => betaTool({
    name: t.name, description: t.description, inputSchema: t.inputSchema,
    run: async (input) => {
      emit({ type: 'activity', tool: t.name, input });
      return JSON.stringify(t.handler(svc, input));
    },
  }));

  const runner = client.beta.messages.toolRunner({
    model,                                   // default 'claude-opus-5-5'
    max_tokens: 16000,
    max_iterations: 25,                      // a ceiling, not a target
    output_config: { effort: 'medium' },
    system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
    tools,
    messages: [...history, { role: 'user', content: question }],
  }, { signal });

  for await (const message of runner) emit({ type: 'message', content: message.content });
}
```

Still to add on top of the sketch:

- **Streaming text** to the renderer (the runner's streaming mode), so the answer appears as it is written.
- **Stop:** `chat:stop` aborts the `AbortController`.
- **Refusals and limits:** check `stop_reason` (`refusal`, `max_tokens`) before treating a turn as the answer. Enable the server-side fallback (`betas: ["server-side-fallback-2026-07-01"]`, `fallbacks: "default"`).
- **History:** append each response's full `content` (not just its text) to the stored conversation, and send it back unchanged next turn. Opus 5.5's thinking blocks are tied to the conversation; editing earlier turns breaks them.
- **Errors:** catch the SDK's typed errors (auth, rate limit, connection) and show a clear message; the SDK already retries.
- Check these SDK details against the installed `@anthropic-ai/sdk` version before building; the tool runner is beta.

### System prompt (outline)

- Who the user is (a preacher asking about their own sermons) and what the tools are for.
- How to search: start broad, try related words and passages when a word search comes up thin, use `examine_sermons` for more than a handful of candidates, read before quoting.
- Cite every sermon as `[[sermon:<id>]]`; never invent a sermon, date or quote; say plainly when nothing was found.
- Keep it stable (no dates or counts in it) so it caches; put today's date in the user turn if it matters.

## 4. The interface

- New route `#/ask` (`views/Ask.svelte`) in the sidebar, plus "Ask about…" in the ⌘K palette (prefills the question). Both appear only while the chat is available; reached another way (history, a typed URL) while it isn't, `#/ask` shows a short "The chat is off" notice with the reason and a link to Settings › AI.
- **Activity lines** while it works: "Searched 'lament' → 38 sermons · Checking 38 sermons · Reading *The God Who Weeps* (2019)". Collapsible once the answer arrives.
- **Sermon links:** the renderer parses `[[sermon:123]]` into a link component to `#/sermons/123` showing the sermon's title. No `{@html}`/`innerHTML`; render markdown with a safe component-based renderer (or plain paragraphs and lists to start). The security grep and CSP must still pass.
- Conversation list (rename, delete), Stop button, "New chat".
- A per-answer usage line (tokens, estimated cost) from `response.usage`, totalled across the loop.
- Empty state with example questions; a one-line privacy note. *(Since changed: the fixed examples became **Suggest questions**, which asks Claude for questions written for this library.)*
- Vitest suites against the stubbed `window.electronAPI` (wrapped in `ipcLike()`).

## 5. Cost (measured 2026-12-09, Phase 7)

| | Price per million tokens (input / output) |
|---|---|
| Claude Opus 5.5 | $4 / $20; cache reads $0.20, cache writes $5 |
| Claude Sonnet 5.5 | $2 / $10; cache reads $0.10, cache writes $2.50 |
| Claude Haiku 5.5 | $0.10 / $0.50 |

The five questions at the top, on a copy of the real library (about 270 sermons), Opus 5.5 at effort `medium` (`node tests/acceptance/chat.js`):

| Question | Steps | Tool calls | Time | Cost (Haiku examines) | Cost (Sonnet examines) |
|---|---|---|---|---|---|
| Prodigal son as an illustration | 3 | 3 | 11–15 s | $0.06 | $0.04 |
| Grief without the word | 7 | 9–10, one `examine_sermons` over 22–27 sermons | 38–41 s | $0.39 | $0.38 |
| The Sabbath over the years | 6 | 11–12 | 20–23 s | $0.20 | $0.13 |
| What of 1 Peter was never preached | 4 | 7 | 15–16 s | $0.06 | $0.06 |
| Three sermons for an Advent series | 5 | 8–10, 3–4 full reads | 19–20 s | $0.12 | $0.10 |
| **Total** | | | | **$0.83** | **$0.71** |

- Almost no uncached input: each step pays cache reads for the conversation so far and a cache write for what it adds. Cache writes are most of the cost; output is the rest.
- `examine_sermons` is cheap on Haiku 5.5: 27 sermons cost $0.006 (41k input tokens); on Sonnet 5.5, 22 sermons cost $0.09. The answers built on them said the same thing, so Haiku 5.5 stays the default. The run-to-run spread (Opus chooses its searches differently each time) is larger than the difference the examine model makes.
- Every sermon the answers cited exists, quotes were from the text, and each answer said what it had searched when it found little.
- The answer appears at the end: Opus writes little before its last step, so the first words arrive with the answer (11–41 s).

## 6. Phases and tasks

Paths are relative to `src/Application/App/electron` unless they start with `tests/` (the repo root). Each phase ends with `npm test` passing (node, vitest, svelte-check, pytest). Phase 1 comes first so every later piece lands behind the switch; phases 2–4 have no UI and can be built in any order after it. One branch, one commit per task or phase, as with the library layout.

### Phase 1: The setting, and where the chat shows

The chat needs Claude, so it is off until the user turns it on, and it disappears whenever Claude can't be used.

- [x] **1.1 Config keys** in `src/utils/config.js`: `enableChat` (boolean, default `false`) and `chatModel` (string, default `'claude-opus-5-5'`), both in `defaultConfig` and `UPDATABLE_KEYS`. Add them to `AppConfig` / `ConfigChanges` in `src/renderer/lib/types.ts`. `claudeModel` (the indexer's) stays separate.
- [x] **1.2 One availability rule, twice.**
  - `src/main/chat/availability.js`: `chatStatus(config) → {available, reason}` with `reason` one of `null`, `'off'` (`enableChat` false), `'claude-off'` (`enableClaudeIntegration` false), `'no-key'` (no API key, or a saved key that can't be decrypted: `config.apiKey` is `''` then). Checked in that order, so the message names the first thing to fix.
  - `src/renderer/lib/chat.ts`: the same over `publicConfig()` (`enableChat`, `enableClaudeIntegration`, `hasApiKey`, `apiKeyUnreadable`), plus `chatOffMessage(reason)`: "Turn on Ask your library in Settings › AI", "Claude is turned off in Settings › AI", "Add an API key in Settings › AI" / "The saved API key can't be read here: enter it again".
  - `tests/fixtures/chat_availability_cases.json`, run by `tests/js/chat_availability.test.js` and a vitest suite, so the two never disagree.
- [x] **1.3 Rename the Claude switch.** In `Settings.svelte`, "Use Claude when indexing" becomes **Enable Claude integration**, with the description "Claude analyzes each sermon when indexing (summary, scripture, topics, points) and answers questions in the chat. Off: documents are indexed without analysis (title, date, text and search still work), and the chat is hidden." The existing **Model** `Select` becomes **Indexing model**, so it isn't confused with the chat's models. Update the messages that point at the old switch ("Turn on Claude in Settings → AI" in `lib/stores/indexer.svelte.ts`, `TopicSettings.svelte`, `Welcome.svelte`, `Indexing.svelte`) so they name **Enable Claude integration**, and any test that finds the switch by its label. The config key stays `enableClaudeIntegration`.
- [x] **1.4 Settings › AI, the chat.** Below **Enable Claude integration**, a `Switch` **Ask your library** ("Ask questions about your sermons; Claude searches and reads the library to answer"). It is disabled, with the reason as its description, while Claude is off or there is no readable key. When on, show the **Chat model** `Select` (reusing the `listClaudeModels` options already loaded for the card), the **Model for checking many sermons** `Select` (4.5), and a one-line privacy note: what the chat reads is sent to Anthropic. Saving goes through `updateConfig`, as the other switches do.
- [x] **1.5 Navigation follows availability.**
  - `lib/nav.ts`: an `ask` item (icon `MessagesSquare`, path `/ask`, shortcut `7`) kept out of `MAIN_NAV` itself; export `mainNav(config)` that adds it only when `chatStatus(config).available`. `Sidebar.svelte`, the ⌘-digit handler and the page title in `App.svelte` use `mainNav(app.config)` instead of `MAIN_NAV`.
  - `CommandPalette.svelte`: the "Ask about…" entry and the go-to-Ask entry only when available.
  - `App.svelte`: add `'ask'` to `VIEWS`. While unavailable, `#/ask` renders a small notice (`chatOffMessage`, a **Open Settings** button to `#/settings` › AI) instead of the view, and the keep-alive copy of `Ask.svelte` is unmounted so nothing stays subscribed to `chat-event`.
- [x] **1.6 Main refuses when unavailable.** Every `chat:*` handler that reaches Claude (`chat:send`) re-reads the config and checks `chatStatus` first, returning `{success: false, error, reason}`; the renderer's gating is for display only. `chat:list`/`chat:get`/`chat:delete` stay allowed, so history can still be cleared.
- [x] **1.7 Turning it off mid-answer.** On `update-config`, if the chat goes from available to unavailable, abort any running conversation (as `chat:stop`) and send `chat-event {type: 'disabled', reason}`. Stored conversations are kept; Settings › AI gets **Delete all chats** (with `confirm()`).
- [x] **1.8 Tests.** Config: the new keys validate and default. Renderer (stub wrapped in `ipcLike()`): no sidebar item, palette entry or ⌘7 when any condition fails; the item appears when all hold and disappears when Claude is switched off; `#/ask` shows the notice with the right reason; the Settings switch is disabled with the right description; the Claude switch reads **Enable Claude integration** and the indexing model **Indexing model**. Main: `chat:send` refuses for each reason.

*Done when* the switch works end to end with a placeholder `Ask.svelte`, and turning off Claude or clearing the key hides the chat.

### Phase 2: Queries

- [x] **2.1 `sermonText(svc, id, {offset, maxChars})`** over `sermon_text.body`: `{id, title, text, offset, nextOffset, totalChars}`, breaking at a paragraph boundary near `maxChars` (default 12 000). Archived sermons are readable by id but flagged.
- [x] **2.2 `searchSnippets(svc, {q, sermonIds?, limit})`**: FTS5 `snippet(sermons_fts, 6, '«', '»', '…', 32)` (column 6 is `body`), the query built only through `src/main/db/fts.js`, the shared filter clause for archived handling. Plain text out (the markers are for Claude, not HTML).
- [x] **2.3 Types** in `queries/types.js`; **tests** in `tests/js` against the fixture databases: paging reaches the end exactly, `nextOffset` is `null` at the end, snippets respect `sermonIds` and `limit`, an FTS syntax character in `q` doesn't throw.

### Phase 3: Tools

- [x] **3.1 `src/main/chat/tools.js`**: the tool list from [§2](#2-tools), each `{name, description, inputSchema, handler(svc, input)}`, schemas with `additionalProperties: false` and `required`, `strict: true` on the definitions. Descriptions say when to use each tool, cheapest first. *Done: `search_sermons` and `list_sermons` are not strict: with their filters they alone would use most of the 24 optional parameters the API allows across strict tools; their input is validated like the rest (3.3).*
- [x] **3.2 Result shaping** (`src/main/chat/shape.js`): compact JSON, only the fields Claude needs, never `absolutePath`, `filepath`, hashes or config. List caps with `{truncated: true, total}` so Claude narrows instead of guessing.
- [x] **3.3 Input validation.** `betaTool()` JSON-schema tools don't validate input themselves: validate each input against its schema before the handler runs (a small validator for the subset the schemas use; no new dependency), and turn a failure or a handler exception into an `is_error` tool result. Don't turn on `eager_input_streaming` (inputs are small; it would drop the API's validation).
- [x] **3.4 Fresh database per call.** The tool wrapper calls `refreshDatabaseFile()` before each handler, and returns an `is_error` "No library database is open" when there is none.
- [x] **3.5 Tests** (`tests/js/chat_tools.test.js`): every tool against a fixture database; bad inputs give `is_error`; a recursive check that no result contains the sermon folder, an absolute path or a `filepath` key; caps and `truncated`.

### Phase 4: `examine_sermons`

- [x] **4.1 `src/main/chat/examine.js`**: for up to 50 ids, one call per sermon on the configured `examineModel` (4.5; default `claude-haiku-5-5`), concurrency 5, with the sermon's text (first ~30k chars) and the question; structured output `{relevant: 'yes'|'no'|'partly', quote, note}`. A sermon that fails or is refused comes back as `relevant: 'unknown'` with the reason, not as an error for the whole tool (Haiku 5.5 has no server-side fallback).
- [x] **4.2 Abort and progress:** honours the conversation's `AbortSignal`; emits `activity` progress ("Checked 12 of 38").
- [x] **4.3 Usage:** returns its token usage to the agent loop so the per-answer cost line includes it.
- [x] **4.4 Tests** with a stubbed client: concurrency limit, the cap, a failure in one sermon, abort, and that each call uses the configured `examineModel`.
- [x] **4.5 Model setting for `examine_sermons`.**
  - Config: `examineModel` (string, default `'claude-haiku-5-5'`) in `defaultConfig` and `UPDATABLE_KEYS` (`src/utils/config.js`), and in `AppConfig` / `ConfigChanges` (`lib/types.ts`).
  - Settings › AI, shown with the other chat settings while **Ask your library** is on (1.4): a `Select` **Model for checking many sermons** with the hint "Reads each candidate sermon when a question needs many checked. A smaller model keeps deep questions cheap." Options from the same `listClaudeModels` list as **Chat model**; a saved model missing from the list still shows (as the indexing model does today). Saved with `updateConfig`, toast "Model saved".
  - `examine.js` reads it from the config at the start of each `examine_sermons` call, so a change applies to the next question without restarting. The refusal handling in 4.1 covers models with and without the server-side fallback: send `fallbacks: "default"` only for models that accept it (Opus 5.5, Sonnet 5.5, Fable); Haiku 5.5 doesn't.
  - Cost: the per-answer usage line (6.5) prices `examine_sermons` with this model's rates; an unknown model shows tokens only.
  - Tests: the config key validates and defaults; the Select appears only while the chat is on, saves the choice, and keeps a saved model that isn't in the list.

### Phase 5: The agent loop, storage and IPC

- [x] **5.1 Check the SDK** (installed `@anthropic-ai/sdk` ^1.17): `client.beta.messages.toolRunner` with `betaTool` from `@anthropic-ai/sdk/helpers/beta/json-schema`, its streaming mode, passing `betas` and `fallbacks: "default"` (`server-side-fallback-2026-07-01`) through it, and `signal`. Upgrade the SDK in this task if any of these are missing; fall back to a manual loop only if the runner can't stream. *Done: 1.17 has all of it (streaming, `betas`/`fallbacks` passed through, `signal` reaching the tools); no upgrade. The runner is used with `thread: false`, so the whole conversation is sent each step and nothing is kept on Anthropic's servers between steps; the prompt cache keeps that cheap.*
- [x] **5.2 `src/main/chat/agent.js`**: `runChat({apiKey, model, history, question, svc, emit, signal})` as sketched in [§3](#3-the-agent-loop): `output_config.effort: 'medium'`, `max_iterations: 25`, cached system prompt and tools, streamed text as `chat-event {type: 'text'}`, `activity` per tool call, `done` with usage totals. Check `stop_reason` (`refusal`, `max_tokens`) before treating a turn as the answer.
- [x] **5.3 System prompt** (`src/main/chat/system-prompt.js`) per the outline in §3: stable text only, `[[sermon:<id>]]` citations, never invent a sermon, date or quote.
- [x] **5.4 Storage** (`src/main/chat/store.js`): one JSON file per conversation under `<configDir>/chats/` (`{id, title, createdAt, updatedAt, model, messages, usage}`), written atomically. Messages are appended exactly as the API returned them (full `content`, thinking blocks included) and never edited: Opus 5.5's thinking is tied to the conversation. Title from the first question.
- [x] **5.5 IPC** in `main.js`: `chat:send` (gated, 1.6; one running conversation at a time), `chat:stop`, `chat:list`, `chat:get`, `chat:delete`, `chat:deleteAll`, and the `chat-event` push channel (`{conversationId, type, …}`). Add them to `preload.js` and `lib/api.ts`; the preload/main channel test must still pass. The API key goes from `configManager` straight to the SDK client in main, never over IPC.
- [x] **5.6 Errors:** the SDK's typed errors become a clear message on the turn (`status: 'error'`, sent with `chat-event {type: 'done'}` and shown under the answer; `describeError` in `agent.js`): `AuthenticationError` "The API key was refused (Settings › AI)", `RateLimitError`, `APIConnectionError`, refusal. An auth failure doesn't hide the chat; it says what to fix.
- [x] **5.7 Tests** with a stubbed Anthropic client: scripted tool calls → the expected event sequence; stop mid-loop; refusal and `max_tokens`; history round-trips unchanged; `chat:send` refused for each unavailable reason; a running chat aborted when Claude is turned off (1.7).

### Phase 6: The interface

- [x] **6.1 `views/Ask.svelte`**: question box, streamed answer, **Stop**, **New chat**; empty state with the example questions and the one-line privacy note; "no database" / "needs upgrade" states like the other views; `LoadError` for failures.
- [x] **6.2 Answer rendering** (`lib/domain/ChatAnswer.svelte`): paragraphs, lists, bold/italic and headings from a small component-based parser (no `{@html}`/`innerHTML`); `[[sermon:123]]` becomes a `SermonLink` to `#/sermons/123` showing the title (looked up through `sermons:*`, "Unknown sermon" if missing).
- [x] **6.3 Activity lines** (`lib/domain/ChatActivity.svelte`): one line per tool call in plain words ("Searched 'lament' → 38 sermons", "Checking 38 sermons", "Reading *The God Who Weeps* (2019)"), collapsed once the answer arrives. Optional: Opus 5.5's progress notes via `thinking.display: "updates"` (beta) if they read better than our own lines. *Not done: our own lines are enough for now.*
- [x] **6.4 Conversation list:** recent chats (rename, delete), from `chat:list`; reopening one shows its stored answers and activity.
- [x] **6.5 Usage line** per answer: tokens and estimated cost (main loop at the chat model's rates plus `examine_sermons` at `examineModel`'s), with prices per model in one table in `lib/chat.ts`; a model not in the table shows tokens only.
- [x] **6.6 ⌘K "Ask about…"** prefills the question (only when available, 1.5); kitchen-sink entries for `ChatAnswer` and `ChatActivity` with stub data.
- [x] **6.7 Tests** (vitest, `ipcLike()` stub): streaming text, activity collapse, Stop, sermon links, the `disabled` event returns the view to the off notice, no `{@html}`/`style=` (the security grep), a `prefers-reduced-motion` rule for any new animation, AA contrast for any new tokens.

### Phase 7: Measure on a copy and set defaults

- [x] **7.1** With `PREACHIT_CONFIG_DIR` pointing at a copy of the library, run the five example questions from the top of this document and record tool calls, tokens and cost per question.
- [x] **7.2** Set the defaults from the numbers: effort, `sermonText` page size, `examine_sermons` cap, concurrency and default `examineModel` (compare Haiku 5.5 with Sonnet 5.5 on the same questions), list caps. Answer the open questions in §7 that the numbers settle, and update §5 with measured costs. *Done: the defaults stand as built (effort `medium`, 12 000-character pages, at most 50 sermons per `examine_sermons` five at a time on Haiku 5.5, 25 steps); no question came near a cap.*

### Phase 8: Documentation and release

- [x] **8.1 CLAUDE.md:** the chat in the architecture section (`src/main/chat/`, the `chat:*` channels, `enableChat`/`chatModel`/`examineModel`, the availability rule, the switch now named "Enable Claude integration", chats stored under the config folder, never in the library database).
- [x] **8.2 Release notes** (`docs/release-notes-2.md`): what the chat does, that it is off by default and needs Claude and an API key, what is sent to Anthropic. The Claude switch is now called **Enable Claude integration**. No schema change and no new setup step.
- [x] **8.3 Release:** bump the minor version in `package.json`.

## 7. Open questions

- ~~Should the chat be allowed to read full sermon text by default?~~ Yes: it reads few whole sermons (0–4 per question) and they are what make its answers specific; snippets and `examine_sermons` do most of the looking.
- ~~Separate API usage cap or warning per conversation?~~ Not now: a question costs $0.04–$0.40, and each answer shows its cost. Revisit if long conversations grow expensive.
- ~~Effort default?~~ `medium`: answers in 11–41 s, good enough that a "Think harder" toggle isn't needed yet.
- Semantic search: the FTS index can't match meaning. Worth adding embeddings later (indexer computes them; `sqlite-vec` in the database)? Anthropic doesn't offer embeddings, so this needs another provider (e.g. Voyage AI) or a local model.

## Later: MCP server

The same `tools.js` can back an MCP server so external agents (Claude Desktop, Claude Code) can search the library:

- **Standalone stdio server, read-only:** `src/main/mcp/stdio-server.js` reads `config.json` for the database path, opens it read-only (`query_only`), and serves the tools. `better-sqlite3` is built for Electron's ABI, so launch it with the app's own binary and `ELECTRON_RUN_AS_NODE=1`; a Settings panel can show the snippet to paste into the agent's config. Calls `refreshIfReplaced()` so OneDrive swaps are picked up.
- **In-app HTTP server** (127.0.0.1 only, token in config): uses the live connection and the indexer lock; the only safe home for write tools. Works only while the app is open.
- `src/ClaudeSource/sermon_index_mcp.py` is an obsolete earlier attempt over the old JSON index; don't build on it.
