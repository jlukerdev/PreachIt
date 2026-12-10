# Preach It: Ask Your Library (AI Chat) Plan

**Date:** 2026-12-09 · **Status:** Not started (design only)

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
| Read-only | **The first version has no write tools.** Tagging topics, editing summaries or archiving from the chat may come later, through `WRITE_HANDLERS` (so the indexer lock and `db-changed` still apply), and only after the user confirms each change in the UI. |
| Main model | Claude Opus 5.5 (`claude-opus-5-5`) at effort `medium`, with a model choice in Settings (reuse the `list-claude-models` picker the indexer uses). Opus 5.5's thinking can't be switched off; effort is the speed/cost control. |
| Bulk reading | Claude Haiku 5.5 (`claude-haiku-5-5`) inside the `examine_sermons` tool, so reading 40 sermons doesn't fill the main conversation. |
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
- If no database is open or no API key is set, the view says so, as the Claude features in Settings do.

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

- New route `#/ask` (`views/Ask.svelte`) in the sidebar, plus "Ask about…" in the ⌘K palette (prefills the question).
- **Activity lines** while it works: "Searched 'lament' → 38 sermons · Checking 38 sermons · Reading *The God Who Weeps* (2019)". Collapsible once the answer arrives.
- **Sermon links:** the renderer parses `[[sermon:123]]` into a link component to `#/sermons/123` showing the sermon's title. No `{@html}`/`innerHTML`; render markdown with a safe component-based renderer (or plain paragraphs and lists to start). The security grep and CSP must still pass.
- Conversation list (rename, delete), Stop button, "New chat".
- A per-answer usage line (tokens, estimated cost) from `response.usage`, totalled across the loop.
- Empty state with example questions; a one-line privacy note.
- Vitest suites against the stubbed `window.electronAPI` (wrapped in `ipcLike()`).

## 5. Cost (estimates, not measured)

| | Price per million tokens (input / output) |
|---|---|
| Claude Opus 5.5 | $4 / $20; cache reads $0.20 |
| Claude Haiku 5.5 | $0.10 / $0.50 |

- System prompt and tool definitions are cached, so each loop step pays the cache-read price for them.
- A quick lookup (2–3 tool calls): about a cent.
- A deep question (10–20 tool calls, a few full reads, one `examine_sermons` over ~40 sermons): roughly $0.30–$1, mostly reading sermon text.
- Measure real numbers on a copy of the library before choosing defaults (effort level, page size, `examine_sermons` cap).

## 6. Build order

1. **Queries:** `sermonText(svc, id, {offset, maxChars})` and `searchSnippets(svc, {q, sermonIds, limit})` in the query layer, with types in `types.js` and tests against the fixture databases (`tests/js`).
2. **Tools:** `src/main/chat/tools.js` with schemas and handlers; a test that runs every tool against a fixture database and checks input validation and that no result contains an absolute path.
3. **`examine_sermons`:** Haiku fan-out with a concurrency limit; unit test with a stubbed client.
4. **Agent loop and IPC:** `agent.js`, `chat:*` channels, conversation storage under the config folder; tests with a stubbed Anthropic client (scripted tool calls → expected events).
5. **Interface:** `#/ask`, sermon links, activity lines, Stop, conversation list, ⌘K entry.
6. **Settings:** chat model choice; note in the privacy section.
7. Docs: CLAUDE.md architecture section, release notes, [upgrade-guide.md](upgrade-guide.md) if any setup step changes.

## 7. Open questions

- Should the chat be allowed to read full sermon text by default, or only summaries and snippets unless the user turns full text on?
- Separate API usage cap or warning per conversation?
- Effort default: `medium`, or `low` for quick lookups with a "Think harder" toggle?
- Semantic search: the FTS index can't match meaning. Worth adding embeddings later (indexer computes them; `sqlite-vec` in the database)? Anthropic doesn't offer embeddings, so this needs another provider (e.g. Voyage AI) or a local model.

## Later: MCP server

The same `tools.js` can back an MCP server so external agents (Claude Desktop, Claude Code) can search the library:

- **Standalone stdio server, read-only:** `src/main/mcp/stdio-server.js` reads `config.json` for the database path, opens it read-only (`query_only`), and serves the tools. `better-sqlite3` is built for Electron's ABI, so launch it with the app's own binary and `ELECTRON_RUN_AS_NODE=1`; a Settings panel can show the snippet to paste into the agent's config. Calls `refreshIfReplaced()` so OneDrive swaps are picked up.
- **In-app HTTP server** (127.0.0.1 only, token in config): uses the live connection and the indexer lock; the only safe home for write tools. Works only while the app is open.
- `src/ClaudeSource/sermon_index_mcp.py` is an obsolete earlier attempt over the old JSON index; don't build on it.
