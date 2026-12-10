<!--
  Ask your library: a chat where Claude answers questions about the
  sermons by searching and reading the library (src/main/chat). App.svelte
  mounts it only while the chat is available (lib/chat.ts), so nothing here
  stays subscribed to chat-event once Claude is turned off.

  #/ask?chat=<id> opens a stored chat; #/ask?q=<text> (the palette's "Ask
  about…") fills in the question; &sermon=<id> shows a sermon the answer
  cites in a pane beside the chat (its links point there, not to Sermons). Main runs the answer and streams it here as
  chat-event: started, text (per step of the loop; the answer is the last
  step's), activity (one per tool call), done.
-->
<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import MessagesSquare from '@lucide/svelte/icons/messages-square';
  import Plus from '@lucide/svelte/icons/plus';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import Square from '@lucide/svelte/icons/square';
  import Copy from '@lucide/svelte/icons/copy';
  import Download from '@lucide/svelte/icons/download';
  import Sparkles from '@lucide/svelte/icons/sparkles';
  import TopBar from '../lib/shell/TopBar.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import Button from '../lib/components/Button.svelte';
  import Textarea from '../lib/components/Textarea.svelte';
  import TextField from '../lib/components/TextField.svelte';
  import Dialog from '../lib/components/Dialog.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import LoadError from '../lib/components/LoadError.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import ChatAnswer from '../lib/domain/ChatAnswer.svelte';
  import ChatActivity from '../lib/domain/ChatActivity.svelte';
  import SermonDetail from '../lib/domain/SermonDetail.svelte';
  import { setSermonLinkTarget } from '../lib/domain/SermonLink.svelte';
  import SplitView from '../lib/shell/SplitView.svelte';
  import LibraryState from './LibraryState.svelte';
  import { bridge, chats } from '../lib/api';
  import { chatOffMessage, splitFollowUps, usageLine } from '../lib/chat';
  import { app, reloadConfig } from '../lib/stores/app.svelte';
  import { confirm } from '../lib/stores/dialogs.svelte';
  import { toast } from '../lib/stores/toasts.svelte';
  import { addNavigationGuard, href, navigate, route, setQuery } from '../lib/router.svelte';
  import { onShortcut } from '../lib/shortcuts';
  import { formatDateTime } from '../lib/format';
  import type { ChatActivity as Activity, ChatEvent, ChatSummary, ChatTurn, Conversation, SuggestedQuestions } from '../lib/types';

  // active: whether the view is showing (the shell keeps it mounted)
  let { active }: { active: boolean } = $props();

  // ---- The chats
  let list = $state<ChatSummary[]>([]);
  let listLoaded = $state(false);
  let listError = $state<string | null>(null);

  async function loadList() {
    try {
      list = await chats.list();
      listError = null;
    } catch (e) {
      listError = (e as Error).message;
    } finally {
      listLoaded = true;
    }
  }

  // ---- The open chat (#/ask?chat=<id>)
  let currentId = $state<string | null>(null);
  let conversation = $state<Conversation | null>(null);
  let conversationError = $state<string | null>(null);
  let loadingConversation = $state(false);
  let conversationRequest = 0;

  async function loadConversation(id: string) {
    const mine = ++conversationRequest;
    loadingConversation = true;
    try {
      const found = await chats.get(id);
      if (mine !== conversationRequest) return;
      conversation = found;
      conversationError = found ? null : 'That chat no longer exists';
    } catch (e) {
      if (mine !== conversationRequest) return;
      conversationError = (e as Error).message;
    } finally {
      if (mine === conversationRequest) loadingConversation = false;
    }
  }

  $effect(() => {
    if (!active || route.name !== 'ask') return;
    const id = typeof route.query.chat === 'string' && route.query.chat ? route.query.chat : null;
    if (id !== currentId) {
      currentId = id;
      conversation = null;
      conversationError = null;
      if (id) void loadConversation(id);
    }
    // The palette's "Ask about…": fill in the question, then drop it from the address
    const q = route.query.q;
    if (typeof q === 'string' && q.trim()) {
      question = q;
      void setQuery({ q: null }, { replace: true });
      void tick().then(() => questionBox?.focus());
    }
  });

  // ---- A cited sermon, in the pane beside the chat (#/ask?chat=<id>&sermon=<id>)
  let selectedId = $state<number | null>(null);
  let detailDirty = $state(false);
  $effect(() => {
    if (!active || route.name !== 'ask') return;
    selectedId = Number(route.query.sermon) || null;
  });

  const sermonHref = (id: number) => href('/ask', { chat: currentId, sermon: id });
  setSermonLinkTarget({ href: sermonHref, current: (id) => id === selectedId });

  const openFromPane = (id: number) => void navigate('/ask', { query: { chat: currentId, sermon: id } });
  const closePane = () => void navigate('/ask', { query: { chat: currentId }, replace: true });

  $effect(() =>
    addNavigationGuard(
      (next) =>
        detailDirty &&
        selectedId !== null &&
        (next === null || (next.name === 'ask' && (Number(next.query.sermon) || null) !== selectedId)),
    ),
  );

  $effect(() => {
    if (!active) return;
    return onShortcut('escape', () => {
      if (selectedId === null) return false;
      closePane();
    });
  });

  // ---- The answer in progress
  interface Live {
    conversationId: string;
    turn: ChatTurn;
    /** what each step of the loop has written; the answer is the last step's */
    steps: string[];
  }
  let live = $state<Live | null>(null);

  const liveHere = $derived(live && live.conversationId === currentId ? live : null);
  /** an answer runs in another chat: this one can't ask until it ends */
  const busyElsewhere = $derived(!!live && !liveHere);
  const liveAnswer = $derived(liveHere ? (liveHere.steps.at(-1) ?? '') : '');
  /**
   * The open chat's last turn is still being answered, but this window didn't
   * see it start (it was reloaded): show it as running, and read it again
   * until it ends.
   */
  const storedRunning = $derived(!liveHere && conversation?.turns.at(-1)?.status === 'running');
  const running = $derived(!!liveHere || storedRunning);
  $effect(() => {
    if (!active || !storedRunning || !currentId) return;
    const id = currentId;
    const timer = setInterval(() => void loadConversation(id), 2000);
    return () => clearInterval(timer);
  });

  // ---- Asking
  let question = $state('');
  let questionBox = $state<HTMLTextAreaElement | null>(null);
  let sending = $state(false);
  let sendError = $state<string | null>(null);

  async function ask(text = question) {
    const q = text.trim();
    if (!q || sending || running || busyElsewhere) return;
    sending = true;
    sendError = null;
    try {
      const result = await bridge().chat.send({ conversationId: currentId, question: q });
      if (!result.success) {
        sendError = result.reason ? chatOffMessage(result.reason) : result.error;
        if (result.reason) void reloadConfig();
        return;
      }
      question = '';
      if (result.data.conversationId !== currentId) {
        await navigate('/ask', { query: { chat: result.data.conversationId } });
      }
    } catch (e) {
      sendError = (e as Error).message;
    } finally {
      sending = false;
    }
  }

  async function stop() {
    const id = liveHere ? liveHere.conversationId : storedRunning ? currentId : null;
    if (!id) return;
    try {
      await bridge().chat.stop(id);
    } catch (e) {
      toast.error(`Couldn’t stop the answer: ${(e as Error).message}`);
    }
  }

  // ---- Suggested questions (an empty chat): Claude writes them for this library
  let suggestions = $state<SuggestedQuestions | null>(null);
  let suggesting = $state(false);
  let suggestError = $state<string | null>(null);
  const suggestionCost = $derived(
    suggestions
      ? usageLine({ input: suggestions.usage.input, output: suggestions.usage.output, cacheRead: 0, cacheWrite: 0, examineInput: 0, examineOutput: 0 }, suggestions.model)
      : '',
  );

  async function suggestQuestions() {
    if (suggesting) return;
    suggesting = true;
    suggestError = null;
    try {
      const result = await bridge().chat.suggestQuestions();
      if (!result.success) {
        suggestError = result.reason ? chatOffMessage(result.reason) : result.error;
        if (result.reason) void reloadConfig();
        return;
      }
      suggestions = result.data;
    } catch (e) {
      suggestError = (e as Error).message;
    } finally {
      suggesting = false;
    }
  }

  // ---- Copy and export (Markdown, with sermons written out by title)
  async function copyAnswer(turnIndex: number) {
    if (!currentId) return;
    try {
      await chats.copyAnswer(currentId, turnIndex);
      toast.success('Answer copied');
    } catch (e) {
      toast.error(`Couldn’t copy the answer: ${(e as Error).message}`);
    }
  }

  let exporting = $state(false);
  async function exportChat() {
    if (!currentId || exporting) return;
    exporting = true;
    try {
      const saved = await chats.exportChat(currentId);
      if (saved) toast.success('Chat exported');
    } catch (e) {
      toast.error(`Couldn’t export the chat: ${(e as Error).message}`);
    } finally {
      exporting = false;
    }
  }
  const canExport = $derived(!!currentId && !!conversation && conversation.turns.some((t) => t.answer));

  function newChat() {
    sendError = null;
    void navigate('/ask').then(() => tick()).then(() => questionBox?.focus());
  }

  function onKeydown(event: KeyboardEvent) {
    // Enter asks; Shift+Enter starts a new line
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void ask();
    }
  }

  // ---- chat-event from main
  function upsertActivity(turn: ChatTurn, activity: Activity) {
    const at = turn.activity.findIndex((a) => a.id === activity.id);
    if (at === -1) turn.activity.push(activity);
    else turn.activity[at] = activity;
  }

  function onEvent(event: ChatEvent) {
    switch (event.type) {
      case 'started':
        if (!event.conversationId) return;
        live = { conversationId: event.conversationId, turn: event.turn, steps: [] };
        if (event.conversationId === currentId && conversation) {
          conversation.turns.push(structuredClone(event.turn));
        }
        void loadList();
        break;
      case 'text':
        if (live && live.conversationId === event.conversationId) {
          while (live.steps.length <= event.step) live.steps.push('');
          live.steps[event.step] += event.text;
        }
        break;
      case 'activity':
        if (live && live.conversationId === event.conversationId) upsertActivity(live.turn, event.activity);
        break;
      case 'done':
        if (live && live.conversationId === event.conversationId) live = null;
        if (event.conversationId === currentId && conversation) {
          const at = conversation.turns.length - 1;
          if (at >= 0) conversation.turns[at] = event.turn;
          else conversation.turns.push(event.turn);
        }
        void loadList();
        break;
      case 'disabled':
        live = null;
        // The shell shows why once the settings are read again
        void reloadConfig();
        break;
    }
  }

  // Chats can be deleted elsewhere (Settings › AI › Delete all chats): look
  // again each time the view is shown, and leave an open chat that's gone
  async function refreshOnShow() {
    await loadList();
    const id = currentId;
    if (!id || listError || live || route.name !== 'ask') return;
    if (!list.some((chat) => chat.id === id)) await navigate('/ask', { replace: true });
  }
  $effect(() => {
    if (active) untrack(() => void refreshOnShow());
  });

  onMount(() => {
    const unsubscribe = bridge().onChatEvent(onEvent);
    return unsubscribe;
  });

  // ---- What the transcript shows: stored turns, the last one live while it runs
  const turns = $derived.by(() => {
    const stored = conversation ? conversation.turns : [];
    // (a turn still running that this window didn't see start shows as in progress)
    if (!liveHere) return stored.map((turn) => ({ turn, live: turn.status === 'running' }));
    const out = stored.map((turn) => ({ turn, live: false }));
    const last = out.at(-1);
    if (last && last.turn.status === 'running' && last.turn.startedAt === liveHere.turn.startedAt) out.pop();
    out.push({ turn: liveHere.turn, live: true });
    return out;
  });

  // Keep the newest words in view while they arrive, unless the reader scrolled up
  let transcript = $state<HTMLElement | null>(null);
  let stickToBottom = true;
  function onScroll() {
    if (!transcript) return;
    stickToBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 48;
  }
  $effect(() => {
    void liveAnswer;
    void turns.length;
    if (!transcript || !stickToBottom) return;
    void tick().then(() => {
      if (transcript) transcript.scrollTop = transcript.scrollHeight;
    });
  });

  // ---- Rename and delete
  let renaming = $state<ChatSummary | null>(null);
  let renameOpen = $state(false);
  let renameTitle = $state('');
  let renameError = $state<string | null>(null);

  function startRename(chat: ChatSummary) {
    renaming = chat;
    renameTitle = chat.title;
    renameError = null;
    renameOpen = true;
  }

  async function saveRename() {
    if (!renaming) return;
    const title = renameTitle.trim();
    if (!title) {
      renameError = 'A chat needs a title';
      return;
    }
    try {
      const saved = await chats.rename(renaming.id, title);
      if (conversation && conversation.id === saved.id) conversation.title = saved.title;
      renameOpen = false;
      await loadList();
    } catch (e) {
      renameError = (e as Error).message;
    }
  }

  async function remove(chat: ChatSummary) {
    const ok = await confirm({
      title: 'Delete this chat?',
      message: `“${chat.title}” will be deleted from this computer. Your library isn’t changed.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await chats.delete(chat.id);
      if (live && live.conversationId === chat.id) live = null;
      if (currentId === chat.id) await navigate('/ask', { replace: true });
      await loadList();
      toast.success('Chat deleted');
    } catch (e) {
      toast.error(`Couldn’t delete the chat: ${(e as Error).message}`);
    }
  }

  const title = $derived(conversation?.title ?? (currentId && loadingConversation ? '…' : 'Ask'));

  function statusNote(turn: ChatTurn): { kind: 'warning' | 'danger'; text: string } | null {
    switch (turn.status) {
      case 'stopped':
        return { kind: 'warning', text: turn.error || 'Stopped before the answer was finished.' };
      case 'refused':
        return { kind: 'warning', text: turn.error || 'Claude declined to answer this question.' };
      case 'max-tokens':
        return { kind: 'warning', text: turn.error || 'The answer was cut off.' };
      case 'error':
        return { kind: 'danger', text: turn.error || 'Something went wrong while answering.' };
      default:
        return null;
    }
  }
</script>

<div class="view" class:active>
  <TopBar {title} subtitle={currentId ? undefined : 'Questions about your sermons, answered from the library'}>
    {#snippet actions()}
      {#if canExport}<Button icon={Download} onclick={exportChat} disabled={exporting}>Export chat</Button>{/if}
      <Button icon={Plus} onclick={newChat} disabled={!currentId}>New chat</Button>
    {/snippet}
  </TopBar>
  <LibraryState>
    <div class="layout">
      <nav class="chats" aria-label="Chats">
        <h2 class="chats-heading">Chats</h2>
        {#if !listLoaded}
          <Skeleton lines={3} />
        {:else if listError}
          <LoadError compact title="Couldn’t load the chats" message={listError} retry={loadList} />
        {:else if !list.length}
          <p class="chats-empty">Your chats appear here.</p>
        {:else}
          <ul>
            {#each list as chat (chat.id)}
              <li class:current={chat.id === currentId}>
                <a href={href('/ask', { chat: chat.id })} aria-current={chat.id === currentId ? 'page' : undefined}>
                  <span class="chat-title">{chat.title}</span>
                  <span class="chat-meta">{formatDateTime(chat.updatedAt)}</span>
                </a>
                <span class="chat-actions">
                  <Button size="sm" variant="ghost" icon={Pencil} iconOnly label={`Rename “${chat.title}”`} onclick={() => startRename(chat)} />
                  <Button size="sm" variant="ghost" icon={Trash2} iconOnly label={`Delete “${chat.title}”`} onclick={() => remove(chat)} />
                </span>
              </li>
            {/each}
          </ul>
        {/if}
      </nav>

      <SplitView open={selectedId !== null} label="Sermon details" storageKey="preachit.askDetailWidth">
        {#snippet main()}
          <section class="chat" aria-label="Conversation">
            <div class="transcript" bind:this={transcript} onscroll={onScroll}>
              {#if conversationError}
                <LoadError title="Couldn’t open the chat" message={conversationError} retry={() => currentId && loadConversation(currentId)} />
              {:else if currentId && !conversation && !liveHere}
                <div class="turns"><Skeleton lines={4} /></div>
              {:else if !turns.length}
                <EmptyState icon={MessagesSquare} title="Ask your library">
                  Ask questions about your sermons in plain words.
                  {#snippet actions()}
                    <div class="suggest">
                      {#if suggestions}
                        <ul class="examples" aria-label="Suggested questions">
                          {#each suggestions.questions as suggestion (suggestion.question)}
                            <li>
                              <button type="button" class="example" onclick={() => ask(suggestion.question)} disabled={sending || running || busyElsewhere}>
                                <span class="example-question">{suggestion.question}</span>
                                {#if suggestion.shows}<span class="example-shows">{suggestion.shows}</span>{/if}
                              </button>
                            </li>
                          {/each}
                        </ul>
                      {/if}
                      {#if suggestError}<InlineAlert kind="danger" live>{suggestError}</InlineAlert>{/if}
                      <div class="suggest-row">
                        <Button icon={Sparkles} variant={suggestions ? 'ghost' : 'secondary'} onclick={suggestQuestions} disabled={suggesting}>
                          {suggesting ? 'Thinking of questions…' : suggestions ? 'Suggest others' : 'Suggest questions'}
                        </Button>
                        {#if suggestionCost}<span class="usage tabular">{suggestionCost}</span>{/if}
                      </div>
                      {#if !suggestions && !suggesting}
                        <p class="suggest-hint">Not sure what to ask? Claude can look over your library and suggest questions that show what it can do.</p>
                      {/if}
                      {#if suggesting}<p class="visually-hidden" role="status">Claude is suggesting questions</p>{/if}
                    </div>
                  {/snippet}
                </EmptyState>
              {:else}
                <ol class="turns">
                  {#each turns as { turn, live: isLive }, i (i)}
                    {@const note = isLive ? null : statusNote(turn)}
                    {@const usage = isLive ? '' : usageLine(turn.usage, turn.model, turn.examineModel)}
                    {@const answer = isLive ? liveAnswer : turn.answer}
                    {@const parts = splitFollowUps(answer)}
                    {@const lastTurn = i === turns.length - 1}
                    <li class="turn">
                      <p class="question">{turn.question}</p>
                      <ChatActivity activity={turn.activity} running={isLive} />
                      {#if parts.body}
                        <ChatAnswer text={parts.body} streaming={isLive} />
                      {:else if isLive}
                        <p class="thinking" role="status">Thinking…</p>
                      {/if}
                      {#if note}<InlineAlert kind={note.kind}>{note.text}</InlineAlert>{/if}
                      {#if !isLive && (turn.answer || usage)}
                        <div class="turn-footer">
                          {#if usage}<p class="usage tabular">{usage}</p>{/if}
                          {#if turn.answer}<Button size="sm" variant="ghost" icon={Copy} onclick={() => copyAnswer(i)}>Copy answer</Button>{/if}
                        </div>
                      {/if}
                      {#if lastTurn && !isLive && turn.status === 'done' && parts.followUps.length}
                        <ul class="followups" aria-label="Suggested follow-up questions">
                          {#each parts.followUps as followUp (followUp)}
                            <li><button type="button" class="example" onclick={() => ask(followUp)} disabled={sending || running || busyElsewhere}>{followUp}</button></li>
                          {/each}
                        </ul>
                      {/if}
                    </li>
                  {/each}
                </ol>
              {/if}
            </div>

            <form
              class="composer"
              onsubmit={(event) => {
                event.preventDefault();
                void ask();
              }}
            >
              {#if sendError}<InlineAlert kind="danger" live>{sendError}</InlineAlert>{/if}
              {#if busyElsewhere}<p class="busy" role="status">Another chat is still being answered: ask here once it’s done.</p>{/if}
              <div class="composer-row">
                <div class="grow">
                  <Textarea
                    label="Your question"
                    hideLabel
                    rows={2}
                    bind:value={question}
                    bind:element={questionBox}
                    placeholder={currentId ? 'Ask a follow-up…' : 'Ask about your sermons…'}
                    onkeydown={onKeydown}
                    maxlength={4000}
                  />
                </div>
                {#if running}
                  <Button icon={Square} onclick={stop}>Stop</Button>
                {:else}
                  <Button type="submit" variant="primary" icon={ArrowUp} disabled={!question.trim() || sending || busyElsewhere}>Ask</Button>
                {/if}
              </div>
              <p class="privacy">What the chat reads from your library (summaries, passages of sermon text) is sent to Anthropic to answer.</p>
            </form>
          </section>
        {/snippet}
        {#snippet detail()}
          {#if selectedId !== null}
            <SermonDetail sermonId={selectedId} {active} bind:dirty={detailDirty} onclose={closePane} onopen={openFromPane} />
          {/if}
        {/snippet}
      </SplitView>
    </div>
  </LibraryState>
</div>

<Dialog bind:open={renameOpen} title="Rename chat" width="420px">
  <form
    id="rename-chat"
    onsubmit={(event) => {
      event.preventDefault();
      void saveRename();
    }}
  >
    <TextField label="Title" bind:value={renameTitle} error={renameError} maxlength={200} />
  </form>
  {#snippet footer()}
    <Button onclick={() => (renameOpen = false)}>Cancel</Button>
    <Button variant="primary" type="submit" form="rename-chat">Save</Button>
  {/snippet}
</Dialog>

<style>
  .view {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .layout {
    display: grid;
    grid-template-columns: 240px minmax(0, 1fr);
    flex: 1;
    min-height: 0;
    height: 100%;
  }
  .chats {
    border-right: 1px solid var(--border-subtle);
    overflow-y: auto;
    padding: var(--space-3) var(--space-2);
  }
  .chats-heading {
    font-size: var(--text-12);
    font-weight: var(--weight-semibold);
    color: var(--text-secondary);
    margin: 0 var(--space-2) var(--space-2);
  }
  .chats-empty {
    font-size: var(--text-12);
    color: var(--text-secondary);
    margin: 0 var(--space-2);
  }
  .chats ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
  }
  .chats li {
    display: flex;
    align-items: center;
    border-radius: var(--radius-md);
  }
  .chats li:hover,
  .chats li:focus-within {
    background: var(--bg-hover);
  }
  .chats li.current {
    background: var(--bg-selected);
  }
  .chats a {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    padding: var(--space-1) var(--space-2);
    color: var(--text-primary);
    text-decoration: none;
  }
  .chat-title {
    font-size: var(--text-13);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chat-meta {
    font-size: var(--text-11);
    color: var(--text-secondary);
  }
  .chat-actions {
    display: flex;
    opacity: 0;
  }
  .chats li:hover .chat-actions,
  .chats li:focus-within .chat-actions,
  .chats li.current .chat-actions {
    opacity: 1;
  }
  .chat {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;
  }
  .transcript {
    flex: 1;
    overflow-y: auto;
    min-height: 0;
  }
  .turns {
    list-style: none;
    margin: 0 auto;
    padding: var(--space-6) var(--space-6) var(--space-4);
    max-width: 760px;
    display: flex;
    flex-direction: column;
    gap: var(--space-8);
  }
  .turn {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .question {
    align-self: flex-end;
    max-width: 85%;
    margin: 0;
    padding: var(--space-2) var(--space-3);
    background: var(--bg-raised);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-lg);
    font-size: var(--text-14);
    line-height: var(--leading-normal);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .thinking {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--text-13);
  }
  .usage {
    margin: 0;
    font-size: var(--text-11);
    color: var(--text-tertiary);
  }
  .suggest {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-3);
    width: min(560px, 100%);
  }
  .suggest .examples {
    width: 100%;
  }
  .suggest-row {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }
  .suggest-hint {
    margin: 0;
    font-size: var(--text-12);
    color: var(--text-secondary);
    text-align: center;
  }
  .example-question {
    display: block;
  }
  .example-shows {
    display: block;
    margin-top: 2px;
    font-size: var(--text-11);
    color: var(--text-tertiary);
  }
  .turn-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
  }
  .followups {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-2);
  }
  .followups .example {
    width: auto;
  }
  .examples {
    list-style: none;
    margin: var(--space-2) 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    text-align: left;
  }
  .example {
    width: 100%;
    padding: var(--space-2) var(--space-3);
    background: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    font: inherit;
    font-size: var(--text-13);
    text-align: left;
    cursor: pointer;
  }
  .example:hover:not(:disabled) {
    background: var(--bg-hover);
  }
  .example:disabled {
    color: var(--text-disabled);
    cursor: default;
  }
  .composer {
    border-top: 1px solid var(--border-subtle);
    padding: var(--space-3) var(--space-6) var(--space-2);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    max-width: 808px;
    width: 100%;
    margin: 0 auto;
  }
  .composer-row {
    display: flex;
    align-items: flex-end;
    gap: var(--space-2);
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .busy {
    margin: 0;
    font-size: var(--text-12);
    color: var(--text-secondary);
  }
  .privacy {
    margin: 0;
    font-size: var(--text-11);
    color: var(--text-tertiary);
  }
</style>
