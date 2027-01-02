// Types shared with the main process. The query layer's payload shapes are
// declared once, as JSDoc, in src/main/db/queries/types.js (the IPC
// contract); they are re-exported here so the renderer type-checks against
// the same definitions. App-level shapes (config, indexer events) follow.

export type {
  IpcResult,
  Filters,
  SearchSort,
  ListSort,
  Role,
  SermonRow,
  PassageMatch,
  PassageHit,
  TextHit,
  PassageRef,
  ParsedScripture,
  PassageParams,
  PassageResult,
  BookStat,
  ChapterStat,
  ChapterStats,
  VerseStat,
  VerseStats,
  SearchParams,
  SearchResult,
  EntityTopic,
  EntitySeries,
  Facets,
  Citation,
  SeriesSibling,
  SermonDetail,
  SeriesSummary,
  LocationCount,
  LocationEntry,
  LocationMergeSuggestion,
  LocationVocabulary,
  OverviewStats,
  TopicTag,
  TopicSummary,
  TopicGroupSummary,
  TopicVocabulary,
  TopicBrowseParams,
  TopicBrowseResult,
  TopicSuggestion,
  ProposalTopic,
  ProposalPreview,
  LayoutRole,
  LayoutDateOrder,
  LayoutSeriesName,
  LibraryLayout,
  LayoutSuggestion,
  LayoutPreviewRow,
  LayoutFieldCount,
  LayoutPreview,
  LayoutField,
} from '../../main/db/queries/types.js';

import type { ProposalPreview as Preview, LibraryLayout as Layout } from '../../main/db/queries/types.js';

/** topics-proposal-get: the consolidation proposal beside the database */
export interface ProposalFile {
  exists: boolean;
  path: string;
  modifiedAt?: string;
  preview?: Preview | null;
  error?: string | null;
}

/** library-backups: the database backups of a library whose files the app manages, newest first */
export interface LibraryBackups {
  /** false: not such a library, so it has none */
  available: boolean;
  backups: Array<{
    id: string;
    createdAt: string;
    /** what it was made for: 'update' is a run that changes every sermon, 'files' moves many */
    reason: 'daily' | 'reindex' | 'update' | 'files' | 'restore';
    size: number;
  }>;
}

export type Theme = 'dark' | 'light' | 'system';

/**
 * ~/.sermon-index/config.json (src/utils/config.js) as main gives it to the
 * renderer (publicConfig): never the API key itself.
 */
export interface AppConfig {
  /** an API key is saved */
  hasApiKey: boolean;
  /** its last four characters */
  apiKeyHint: string | null;
  /** 'keychain': encrypted with the OS keychain; 'file': plain text in config.json (no keychain here) */
  apiKeyStorage: 'keychain' | 'file';
  /** saved encrypted but unreadable here (keychain access refused) */
  apiKeyUnreadable: boolean;
  /** the library folder ('': none chosen) */
  sermonFolder: string;
  /** in the library folder, except for a library from before the managed structure */
  databaseLocation: string;
  /** the Word file new sermons start from ('': none chosen) */
  sermonTemplate: string;
  lastIndexTime: string | null;
  version: string;
  enableClaudeIntegration: boolean;
  claudeModel: string;
  theme: Theme;
  /** the first-run setup is done (or a library was already open) */
  setupComplete: boolean;
  /** Ask your library is turned on (it shows only with Claude on and a readable key too: lib/chat.ts) */
  enableChat: boolean;
  /** the chat's model (claudeModel is the indexer's) */
  chatModel: string;
  /** examine_sermons' model: reads each candidate sermon when a question needs many checked */
  examineModel: string;
  windowBounds?: { x: number; y: number; width: number; height: number };
}

/** Settings the renderer may change (config.js UPDATABLE_KEYS); apiKey is write-only ('' removes it) */
export type ConfigChanges = { apiKey?: string } & Partial<
  Pick<
    AppConfig,
    | 'setupComplete'
    | 'sermonFolder'
    | 'enableClaudeIntegration'
    | 'claudeModel'
    | 'theme'
    | 'enableChat'
    | 'chatModel'
    | 'examineModel'
  >
>;

export interface AppInfo {
  version: string;
  platform: string;
  isPackaged: boolean;
  isDev: boolean;
  homeDir: string;
  schemaRequired: number;
}

/** db-schema-status */
export interface SchemaStatus {
  version: number;
  required: number;
  needsUpgrade: boolean;
  newerThanApp: boolean;
}

export interface FolderEntry {
  name: string;
  path: string;
  relativePath: string;
  depth: number;
}

export interface ClaudeModel {
  id: string;
  displayName?: string;
  createdAt?: string;
}

/** Options for start-indexer (the indexer's JSON argument) */
export interface IndexerOptions {
  sermonFolder: string;
  databaseLocation: string;
  /** main adds the saved API key (in the indexer's environment) when this is on */
  enableClaudeIntegration: boolean;
  reindex?: boolean;
  rebuildSearch?: boolean;
  reparseScripture?: boolean;
  reanalyze?: boolean;
  reanalyzeOnly?: string;
  proposeTopics?: boolean;
  applyTopics?: boolean;
  /** apply the library layout again to every sermon (no Claude, no documents read) */
  reapplyLayout?: boolean;
  /** read only these documents (their paths in the library): the ones just filed */
  onlyDocuments?: string[];
}

export interface IndexerComplete {
  code: number | null;
  signal: string | null;
  migrateOnly: boolean;
}

export type EditableField = 'title' | 'summary' | 'preachedDate' | 'preachedLocation';
export type SermonChanges = Partial<Record<EditableField, string | null>>;

/** library-changes: the sermon folder against the index (src/main/library-scan.js) */
export interface LibraryChanges {
  documents: number;
  newCount: number;
  changedCount: number;
  missingCount: number;
  /** indexed while Claude was off; counted only with Claude on (the next run analyses them) */
  unanalyzedCount: number;
  newFiles: string[];
  changedFiles: string[];
  missingFiles: string[];
  unanalyzedFiles: string[];
  /** a managed library's folders where several documents could be the sermon */
  needsChoiceCount: number;
  needsChoiceFolders: string[];
  /** documents outside a managed library's structure */
  outsideCount: number;
  outsideFiles: string[];
  /** indexed sermons that are now an extra file of another sermon in their folder */
  replacedCount: number;
  replacedFiles: string[];
  checkedAt: string;
}

/** library-status: the open library's folder (src/main/library/index.js status()) */
export interface LibraryInfo {
  /** 'managed': Preach It keeps its files; 'old': one from before that; 'none': none chosen */
  kind: 'managed' | 'old' | 'none';
  folder: string | null;
  /** what isn't there; it may only not have synced yet */
  problem: 'folder-missing' | 'database-missing' | null;
  /** its Inbox was gone and has been made again (said once) */
  inboxRecreated: boolean;
}

/** inspect-library-folder (src/main/library/folder.js) */
export interface LibraryFolderInfo {
  kind: 'library' | 'empty' | 'old-library' | 'unusable' | 'incomplete' | 'inside' | 'other' | 'missing' | 'unreadable';
  folder: string;
  sermons?: number;
  /** the library it is inside */
  parent?: string;
  error?: string;
}

// ----- Reorganizing an older library (src/main/migration)

/** migration:status, migration-changed; null when there is none */
export interface MigrationStatus {
  step: 'layout' | 'prepare' | 'review' | 'copy' | 'done';
  /** the old library */
  folder: string;
  /** it has a database; else it is a folder of documents */
  indexed: boolean;
  layout: Layout | null;
  /** toRead: documents not in the database yet, or not as they are now; toAnalyze: those and the ones read without Claude, a call each */
  counts: { sermons: number; toRead: number; toAnalyze: number } | null;
  /** what the last reading did; errors: documents it couldn't read */
  prepared: { read: number; errors: number; claude: boolean } | null;
  target: string | null;
  report: MigrationReport | null;
  /** the old library was changed since it was read, and reading it again loses this many analyses */
  changed: number | null;
  /** at 'copy': the new library is whole, and only has to be opened */
  finished: boolean;
  running: 'index' | 'copy' | null;
  stopping: boolean;
  progress: { phase: 'index' | 'copy' | 'check'; done: number; total: number; file: string | null } | null;
  /** why the last step ended early ('Stopped' when the user stopped it) */
  failure: string | null;
}

export interface MigrationTotals {
  sermons: number;
  series: number;
  /** what goes to the Inbox */
  inbox: number;
  extras: number;
  left: number;
  files: number;
  bytes: number;
  /** files that are only in the cloud, to be downloaded */
  online: number;
}

/** A sermon left in the old library */
export interface MigrationLeftSermon {
  id: number;
  path: string;
  title: string | null;
  reason: 'duplicate' | 'missing' | 'notSupported';
}

export interface MigrationReport {
  totals: MigrationTotals;
  source: string;
  target: string;
  leftFiles: string[];
  leftSermons: MigrationLeftSermon[];
  unreadable: string[];
  arriving: string[];
}

export interface MigrationSermon {
  id: number;
  path: string;
  to: string;
  reason: 'series' | 'year' | 'noYear';
  title: string | null;
  date: string | null;
  year: number | null;
  archived: boolean;
  /** its series' folder in the old library, when it stays in it */
  series: string | null;
  renamed: boolean;
}

export interface MigrationSeries {
  /** in the old library */
  folder: string;
  name: string;
  year: number | null;
  sermons: number;
  /** only one sermon: standalone unless the user says otherwise */
  single: boolean;
  standalone: boolean;
  to: string | null;
  renamed: boolean;
}

export type MigrationFileChoice =
  | { to: 'sermon'; sermon: string }
  | { to: 'series'; series: string }
  | { to: 'inbox' }
  | { to: 'none' };

export interface MigrationFile {
  path: string;
  size: number;
  /** a sermon document that was never indexed */
  document: boolean;
  to: string | null;
  state: 'sermon' | 'series' | 'inbox' | 'left';
  reason?: 'chosen' | 'sameName';
  with: string | null;
  suggestion: MigrationFileChoice | null;
  /** the sermon whose document has the same contents */
  sameAs: string | null;
}

export interface MigrationDecisions {
  sermons: Record<string, { year?: number | null; leave?: boolean }>;
  series: Record<string, { year?: number | null; name?: string | null; standalone?: boolean | null }>;
  files: Record<string, MigrationFileChoice>;
}
/** What to decide, or (null) no longer: by path in the old library */
export type MigrationChanges = { [K in keyof MigrationDecisions]?: Record<string, MigrationDecisions[K][string] | null> };

/** migration:plan, migration:decide */
export interface MigrationPlan {
  sermons: MigrationSermon[];
  series: MigrationSeries[];
  files: MigrationFile[];
  /** groups of sermons whose documents are identical */
  duplicates: Array<Array<{ id: number; path: string; title: string | null; series: string | null; archived: boolean; left: boolean }>>;
  missing: MigrationLeftSermon[];
  leftSermons: MigrationLeftSermon[];
  totals: MigrationTotals;
  signature: string;
  decisions: MigrationDecisions;
  /** folders that couldn't be read, and files still being downloaded */
  unreadable: string[];
  arriving: string[];
}

// ----- The inbox (src/main/library/inbox.js)

/** One thing waiting in the Inbox: a loose file or a folder */
export interface InboxEntry {
  /** its path in the library */
  id: string;
  name: string;
  folder: boolean;
  /** the sermon documents in it (paths in the folder; its own name for a loose one) */
  documents: string[];
  /** which of them is the sermon; null when the user has to say */
  sermon: string | null;
  /** every file in it, documents included */
  files: string[];
  /** why it can't be filed now */
  problem: 'not-a-sermon' | 'no-document' | 'syncing' | 'open' | 'unreadable' | null;
}

/** inbox:list; available is false for a library without an inbox */
export interface InboxList {
  available: boolean;
  entries: InboxEntry[];
  /** there is a Set Aside folder */
  aside: boolean;
}

export interface InboxSeries {
  id: number;
  name: string;
  /** its folder's year, the one it started in */
  year: number;
  /** it numbers its files */
  numbered: boolean;
  /** the next part (for a sermon that is in it already, the one it has, if any) */
  nextPart: number | null;
}

/** inbox:suggest: what to fill the form in with */
export interface InboxSuggestion {
  document: string;
  /** it is a sermon in the library already, and these are its details */
  known: boolean;
  /** and it is archived: filing it takes it out of the archive */
  archived: boolean;
  /** the sermon it is taken for by its text, when it isn't quite the document that sermon had */
  editedFrom: { title: string | null; document: string } | null;
  title: string;
  date: string | null;
  location: string | null;
  seriesId: number | null;
  /** the series it can go in, newest first */
  series: InboxSeries[];
}

/** The filled-in form (inbox:destination, inbox:file) */
export interface InboxRequest {
  id: string;
  document: string;
  title: string;
  date: string;
  location: string;
  /** null: standalone; id: one that is there; name: a new one */
  series: { id: number } | { name: string } | null;
  /** for a series that numbers its files */
  part: number | null;
}

export interface InboxDestination {
  /** the document's path in the library */
  document: string;
  /** how many files go with it */
  extras: number;
  /** the name was taken, so it got a number */
  renamed: boolean;
  /** the part number is in the file name (not when the title starts with a number itself) */
  numbered: boolean;
}

/** inbox:start */
export interface InboxStarted {
  /** what the new document is called in the Inbox */
  name: string;
  /** why it couldn't be opened, if it couldn't */
  problem: string | null;
}

/** inbox:aside */
export interface InboxSetAside {
  undoId: string;
  /** what it is called in the Set Aside folder */
  name: string;
}

export interface InboxFiled {
  undoId: string;
  sermonId: number;
  title: string;
  document: string;
}

// ----- Filed sermons of a managed library (src/main/library/refile.js)

/** What extra files are kept with */
export type ExtrasOf = 'sermon' | 'series';

export interface ExtraFile {
  /** its path in the sermon's or series' folder */
  name: string;
  /** its extension, lower case; '' for none */
  type: string;
  size: number | null;
}

/** sermons:files, series:files; available is false where the app doesn't keep the files */
export interface ExtraFiles {
  available: boolean;
  canAdd: boolean;
  files: ExtraFile[];
}

/** sermons:moveForm: what to fill the move dialog in with */
export interface MoveForm {
  document: string;
  title: string;
  date: string | null;
  seriesId: number | null;
  extras: number;
  series: InboxSeries[];
}

/** The filled-in move dialog (sermons:moveDestination, sermons:move) */
export interface MoveRequest {
  id: number;
  title: string;
  /** '' for none: it stays in its year */
  date: string;
  series: InboxRequest['series'];
  part: number | null;
}

export interface MoveDestination extends InboxDestination {
  /** where the document is now */
  from: string;
  /** false when only the title or date changes, not where the document is */
  moves: boolean;
}

export interface SeriesRename {
  from: string;
  to: string;
  /** the name as a folder can have it */
  name: string;
  moves: boolean;
  sermons: number;
}

// ----- Ask your library (src/main/chat): conversations and chat-event

/** Token counts for one answer or a whole chat (examine*: the model reading many sermons) */
export interface ChatUsage {
  input: number;
  output: number;
  cacheRead: number;
  /** every token written to the cache */
  cacheWrite: number;
  /** the part of cacheWrite kept for an hour (missing in chats from before 2.5) */
  cacheWriteLong?: number;
  examineInput: number;
  examineOutput: number;
}

/** "Suggest questions": example questions Claude wrote for this library */
export interface SuggestedQuestions {
  questions: { question: string; shows: string }[];
  /** the one request's tokens, at the chat model's prices */
  usage: { input: number; output: number };
  model: string;
}

/** One tool call while answering, as the activity lines show it */
export interface ChatActivity {
  /** the tool call's id */
  id: string;
  tool: string;
  input: Record<string, unknown>;
  /** set when the tool has finished */
  done?: boolean;
  /** what came back, in brief: a count, a sermon's title */
  summary?: { count?: number; total?: number; truncated?: boolean; title?: string; year?: number | null; error?: string };
  /** examine_sermons: how many checked so far */
  progress?: { done: number; total: number };
}

export type ChatTurnStatus = 'running' | 'done' | 'stopped' | 'error' | 'refused' | 'max-tokens';

/** One question and its answer */
export interface ChatTurn {
  question: string;
  /** where the question's user message is in the conversation's messages */
  messageIndex: number;
  activity: ChatActivity[];
  answer: string;
  usage: ChatUsage;
  status: ChatTurnStatus;
  error?: string | null;
  model: string;
  examineModel?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

/** chat:list */
export interface ChatSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  model: string | null;
  turnCount: number;
}

/** chat:get (messages: the API conversation, kept as returned) */
export interface Conversation extends Omit<ChatSummary, 'turnCount'> {
  messages: unknown[];
  turns: ChatTurn[];
  usage: ChatUsage;
}

/** chat-event: a conversation's progress, pushed from main */
export type ChatEvent = { conversationId: string | null } & (
  | { type: 'started'; title: string; turn: ChatTurn }
  /** a tool call started, or one already listed changed (same id) */
  | { type: 'activity'; activity: ChatActivity }
  /** more of what step `step` of the loop is writing (the answer is the last step's) */
  | { type: 'text'; text: string; step: number }
  /** the answer is finished (status done, stopped, refused, max-tokens or error) */
  | { type: 'done'; turn: ChatTurn }
  /** the chat became unavailable (Claude off, key cleared, chat turned off) */
  | { type: 'disabled'; reason: 'off' | 'claude-off' | 'no-key' }
);
