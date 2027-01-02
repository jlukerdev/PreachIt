// Typed access to window.electronAPI (src/main/preload.js), the renderer's
// only way to reach the main process. Query calls unwrap the
// {success, data|error} envelope: they resolve with data or throw.

import type {
  AppConfig,
  ChatEvent,
  ChatSummary,
  SuggestedQuestions,
  Conversation,
  AppInfo,
  BookStat,
  ChapterStats,
  ClaudeModel,
  ConfigChanges,
  EditableField,
  Filters,
  IndexerComplete,
  IndexerOptions,
  IpcResult,
  ExtraFiles,
  ExtrasOf,
  InboxDestination,
  InboxFiled,
  InboxList,
  InboxRequest,
  InboxSetAside,
  InboxStarted,
  InboxSuggestion,
  LibraryChanges,
  MoveDestination,
  MoveForm,
  MoveRequest,
  SeriesRename,
  LibraryBackups,
  LibraryFolderInfo,
  LibraryInfo,
  MigrationChanges,
  MigrationPlan,
  MigrationStatus,
  LayoutPreview,
  LayoutSuggestion,
  LibraryLayout,
  ListSort,
  LocationCount,
  LocationVocabulary,
  OverviewStats,
  ParsedScripture,
  PassageParams,
  PassageResult,
  ProposalFile,
  SchemaStatus,
  SearchParams,
  SearchResult,
  SermonChanges,
  SermonDetail,
  SermonRow,
  SeriesSummary,
  TopicBrowseParams,
  TopicBrowseResult,
  TopicSuggestion,
  TopicVocabulary,
  VerseStats,
} from './types';

type Ok = { success: boolean; error?: string };
type Unsubscribe = () => void;

interface ElectronAPI {
  getConfig(): Promise<AppConfig>;
  updateConfig(changes: ConfigChanges): Promise<IpcResult<AppConfig>>;
  getAppInfo(): Promise<AppInfo>;
  selectFolder(title: string): Promise<string | null>;
  listClaudeModels(apiKey?: string): Promise<{ success: boolean; models?: ClaudeModel[]; error?: string }>;
  getPromptTemplate(): Promise<string | null>;
  getDefaultPromptTemplate(): Promise<string | null>;
  savePromptTemplate(text: string): Promise<boolean>;
  resetPromptTemplate(): Promise<boolean>;
  libraryChanges(): Promise<IpcResult<LibraryChanges | null>>;
  libraryStatus(): Promise<IpcResult<LibraryInfo>>;
  inspectLibraryFolder(folder: string): Promise<IpcResult<LibraryFolderInfo>>;
  openLibrary(folder: string): Promise<IpcResult<AppConfig>>;
  createLibrary(folder: string): Promise<IpcResult<AppConfig>>;
  migration: {
    status(): Promise<IpcResult<MigrationStatus | null>>;
    /** with a folder the user chose, or (none) the open older library */
    begin(folder?: string): Promise<IpcResult<MigrationStatus>>;
    setLayout(layout: LibraryLayout): Promise<IpcResult<MigrationStatus>>;
    /** after the old library was changed: go on with it as it was read, or read it again */
    refresh(keep: boolean): Promise<IpcResult<MigrationStatus>>;
    prepare(claude: boolean): Promise<IpcResult<MigrationStatus>>;
    plan(): Promise<IpcResult<MigrationPlan>>;
    decide(changes: MigrationChanges): Promise<IpcResult<MigrationPlan>>;
    /** space: free there, in bytes (null: unknown) */
    setTarget(folder: string): Promise<IpcResult<{ plan: MigrationPlan; space: number | null }>>;
    /** signature: of the plan the user saw; none to go on with a copy that was stopped */
    copy(signature?: string): Promise<IpcResult<MigrationStatus>>;
    stop(): Promise<IpcResult<MigrationStatus | null>>;
    back(): Promise<IpcResult<MigrationStatus>>;
    /** left: why copies in the new folder couldn't be removed */
    discard(): Promise<IpcResult<{ left: string[] }>>;
    show(which: 'old' | 'new'): Promise<IpcResult<null>>;
  };
  onMigrationChanged(callback: (status: MigrationStatus | null) => void): Unsubscribe;
  libraryBackups(): Promise<IpcResult<LibraryBackups>>;
  restoreBackup(id: string): Promise<IpcResult<{ problems: string[] }>>;
  openDocument(sermonId: number): Promise<Ok>;
  revealDocument(sermonId: number): Promise<Ok>;
  startIndexer(options: IndexerOptions): Promise<Ok>;
  stopIndexer(): Promise<Ok>;
  getIndexerStatus(): Promise<{
    running: boolean;
    migrateOnly: boolean;
    topicStep?: 'propose' | 'apply' | null;
    kind?: 'reapply-layout' | null;
  }>;
  upgradeDatabase(): Promise<Ok>;
  onIndexerOutput(callback: (data: string) => void): Unsubscribe;
  onIndexerError(callback: (data: string) => void): Unsubscribe;
  onIndexerComplete(callback: (data: IndexerComplete) => void): Unsubscribe;
  onDatabaseChanged(callback: (data: { reason: string; connected: boolean }) => void): Unsubscribe;
  onNavigateHistory(callback: (direction: 'back' | 'forward') => void): Unsubscribe;
  inbox: {
    list(): Promise<IpcResult<InboxList>>;
    /** make a document in the Inbox from the template, and open it in Word */
    start(title: string): Promise<IpcResult<InboxStarted>>;
    suggest(id: string, document?: string): Promise<IpcResult<InboxSuggestion>>;
    destination(request: InboxRequest): Promise<IpcResult<InboxDestination>>;
    file(request: InboxRequest): Promise<IpcResult<InboxFiled>>;
    /** move an entry to the Set Aside folder, as it is */
    aside(id: string): Promise<IpcResult<InboxSetAside>>;
    undo(undoId: string): Promise<IpcResult<null>>;
    /** open the Inbox folder, or the one for what was set aside, in Finder or Explorer */
    show(which?: 'inbox' | 'aside'): Promise<IpcResult<null>>;
  };
  template: {
    /** in a dialog; the settings as saved, null when nothing was chosen */
    choose(): Promise<IpcResult<AppConfig | null>>;
    clear(): Promise<IpcResult<AppConfig>>;
    /** in Finder or Explorer */
    show(): Promise<IpcResult<null>>;
  };
  files: {
    ofSermon(sermonId: number): Promise<IpcResult<ExtraFiles>>;
    ofSeries(seriesId: number): Promise<IpcResult<ExtraFiles>>;
    /** false when the user was asked first and decided against it */
    open(kind: ExtrasOf, id: number, name: string): Promise<IpcResult<boolean>>;
    reveal(kind: ExtrasOf, id: number, name: string): Promise<IpcResult<null>>;
    /** choose files in a dialog and copy them in; null when none were chosen */
    addToSermon(sermonId: number): Promise<IpcResult<{ document: string; added: number } | null>>;
    moveForm(sermonId: number): Promise<IpcResult<MoveForm>>;
    moveDestination(request: MoveRequest): Promise<IpcResult<MoveDestination>>;
    moveSermon(request: MoveRequest): Promise<IpcResult<{ document: string }>>;
    renameDestination(seriesId: number, name: string): Promise<IpcResult<SeriesRename>>;
    renameSeries(seriesId: number, name: string): Promise<IpcResult<{ name: string }>>;
  };
  chat: {
    send(payload: { conversationId?: string | null; question: string }): Promise<IpcResult<{ conversationId: string }> & { reason?: 'off' | 'claude-off' | 'no-key' }>;
    stop(conversationId?: string | null): Promise<IpcResult<boolean>>;
    list(): Promise<IpcResult<ChatSummary[]>>;
    count(): Promise<IpcResult<number>>;
    get(id: string): Promise<IpcResult<Conversation | null>>;
    rename(id: string, title: string): Promise<IpcResult<Conversation>>;
    delete(id: string): Promise<IpcResult<boolean>>;
    deleteAll(): Promise<IpcResult<number>>;
    /** one finished answer as Markdown, to the clipboard */
    copyAnswer(id: string, turnIndex: number): Promise<IpcResult<boolean>>;
    /** the chat as a Markdown file: the path saved to, or null if cancelled */
    export(id: string): Promise<IpcResult<string | null>>;
    /** example questions written for this library by Claude (one billed request) */
    suggestQuestions(): Promise<IpcResult<SuggestedQuestions> & { reason?: 'off' | 'claude-off' | 'no-key' }>;
  };
  onChatEvent(callback: (event: ChatEvent) => void): Unsubscribe;
  database: {
    isConnected(): Promise<boolean>;
    schemaStatus(): Promise<IpcResult<SchemaStatus | null>>;
    lastIndexed(): Promise<IpcResult<string | null>>;
  };
  v2: {
    search(params: SearchParams): Promise<IpcResult<SearchResult>>;
    scripturePassage(params: PassageParams): Promise<IpcResult<PassageResult>>;
    scriptureBooks(options?: { filters?: Filters }): Promise<IpcResult<BookStat[]>>;
    scriptureChapters(bookId: number, options?: { filters?: Filters }): Promise<IpcResult<ChapterStats>>;
    scriptureVerses(bookId: number, chapter: number, options?: { filters?: Filters }): Promise<IpcResult<VerseStats>>;
    scriptureParse(text: string, options?: { prefix?: boolean }): Promise<IpcResult<ParsedScripture>>;
    listSermons(options?: { filters?: Filters; sort?: ListSort }): Promise<IpcResult<SermonRow[]>>;
    sermonDetail(sermonId: number): Promise<IpcResult<SermonDetail | null>>;
    listSeries(options?: { filters?: Filters }): Promise<IpcResult<SeriesSummary[]>>;
    listLocations(options?: { filters?: Filters }): Promise<IpcResult<LocationCount[]>>;
    locationVocabulary(): Promise<IpcResult<LocationVocabulary>>;
    mergeLocations(names: string[], into: string): Promise<IpcResult<{ into: string }>>;
    separateLocation(alias: string): Promise<IpcResult<null>>;
    dismissLocationSuggestion(names: string[]): Promise<IpcResult<null>>;
    suggestLayout(folder: string): Promise<IpcResult<LayoutSuggestion>>;
    previewLayout(folder: string, layout: LibraryLayout, options?: { sample?: number }): Promise<IpcResult<LayoutPreview>>;
    overviewStats(options?: { today?: string; includeArchived?: boolean }): Promise<IpcResult<OverviewStats>>;
    updateSermon(sermonId: number, changes: SermonChanges): Promise<IpcResult<SermonDetail | null>>;
    revertSermonField(sermonId: number, field: EditableField): Promise<IpcResult<SermonDetail | null>>;
    setArchived(sermonId: number, archived: boolean): Promise<IpcResult<SermonDetail | null>>;
    deleteSermon(sermonId: number): Promise<IpcResult<null>>;
    listTopics(options?: { filters?: Filters }): Promise<IpcResult<TopicVocabulary>>;
    browseTopics(params: TopicBrowseParams): Promise<IpcResult<TopicBrowseResult>>;
    topicSuggestions(): Promise<IpcResult<{ pending: TopicSuggestion[]; rejected: string[] }>>;
    setSermonTopics(sermonId: number, topicIds: number[]): Promise<IpcResult<SermonDetail | null>>;
    revertSermonTopics(sermonId: number): Promise<IpcResult<SermonDetail | null>>;
    createTopic(fields: { name: string; groupId?: number | null; description?: string | null }): Promise<IpcResult<{ id: number }>>;
    updateTopic(id: number, changes: { name?: string; groupId?: number | null; description?: string | null }): Promise<IpcResult<null>>;
    mergeTopics(sourceId: number, targetId: number): Promise<IpcResult<null>>;
    deleteTopic(id: number): Promise<IpcResult<null>>;
    addTopicAlias(id: number, alias: string): Promise<IpcResult<null>>;
    removeTopicAlias(id: number, alias: string): Promise<IpcResult<null>>;
    createGroup(fields: { name: string; description?: string | null }): Promise<IpcResult<{ id: number }>>;
    updateGroup(id: number, changes: { name?: string; description?: string | null }): Promise<IpcResult<null>>;
    reorderGroups(ids: number[]): Promise<IpcResult<null>>;
    deleteGroup(id: number): Promise<IpcResult<null>>;
    approveSuggestion(name: string, options?: { topicName?: string; groupId?: number | null }): Promise<IpcResult<{ id: number }>>;
    mapSuggestion(name: string, topicId: number): Promise<IpcResult<null>>;
    rejectSuggestion(name: string): Promise<IpcResult<null>>;
    unrejectSuggestion(name: string): Promise<IpcResult<null>>;
  };
  topicsProposal: {
    get(): Promise<IpcResult<ProposalFile>>;
    reveal(): Promise<Ok>;
    discard(): Promise<Ok>;
  };
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}

/** The raw bridge (event subscriptions, dialogs, config, indexer control) */
export const bridge = (): ElectronAPI => window.electronAPI;

/** Resolve with the data of an IPC envelope, or throw its error */
export async function unwrap<T>(call: Promise<IpcResult<T>>): Promise<T> {
  const result = await call;
  if (!result.success) throw new Error(result.error);
  return result.data;
}

/** A plain copy of JSON data: IPC can't clone a $state proxy */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Same for the bridge's plain {success, error} results */
export async function check(call: Promise<Ok>): Promise<void> {
  const result = await call;
  if (!result.success) throw new Error(result.error || 'Failed');
}

/** Topic vocabulary admin and the review queue (writes), unwrapped */
export const topicAdmin = {
  createTopic: (fields: { name: string; groupId?: number | null; description?: string | null }) =>
    unwrap(bridge().v2.createTopic(fields)),
  updateTopic: (id: number, changes: { name?: string; groupId?: number | null; description?: string | null }) =>
    unwrap(bridge().v2.updateTopic(id, changes)),
  mergeTopics: (sourceId: number, targetId: number) => unwrap(bridge().v2.mergeTopics(sourceId, targetId)),
  deleteTopic: (id: number) => unwrap(bridge().v2.deleteTopic(id)),
  addAlias: (id: number, alias: string) => unwrap(bridge().v2.addTopicAlias(id, alias)),
  removeAlias: (id: number, alias: string) => unwrap(bridge().v2.removeTopicAlias(id, alias)),
  createGroup: (fields: { name: string; description?: string | null }) => unwrap(bridge().v2.createGroup(fields)),
  updateGroup: (id: number, changes: { name?: string; description?: string | null }) =>
    unwrap(bridge().v2.updateGroup(id, changes)),
  reorderGroups: (ids: number[]) => unwrap(bridge().v2.reorderGroups(ids)),
  deleteGroup: (id: number) => unwrap(bridge().v2.deleteGroup(id)),
  approve: (name: string, options?: { topicName?: string; groupId?: number | null }) =>
    unwrap(bridge().v2.approveSuggestion(name, options)),
  map: (name: string, topicId: number) => unwrap(bridge().v2.mapSuggestion(name, topicId)),
  reject: (name: string) => unwrap(bridge().v2.rejectSuggestion(name)),
  unreject: (name: string) => unwrap(bridge().v2.unrejectSuggestion(name)),
  revealProposal: () => check(bridge().topicsProposal.reveal()),
  discardProposal: () => check(bridge().topicsProposal.discard()),
};

/** The inbox of a managed library (requests are copied: IPC can't clone a $state proxy) */
export const inboxApi = {
  list: () => unwrap(bridge().inbox.list()),
  start: (title: string) => unwrap(bridge().inbox.start(title)),
  suggest: (id: string, document?: string) => unwrap(bridge().inbox.suggest(id, document)),
  destination: (request: InboxRequest) => unwrap(bridge().inbox.destination(plain(request))),
  file: (request: InboxRequest) => unwrap(bridge().inbox.file(plain(request))),
  aside: (id: string) => unwrap(bridge().inbox.aside(id)),
  undo: (undoId: string) => unwrap(bridge().inbox.undo(undoId)),
  show: (which?: 'inbox' | 'aside') => unwrap(bridge().inbox.show(which)),
};

/** The Word file new sermons start from */
export const templateApi = {
  choose: () => unwrap(bridge().template.choose()),
  clear: () => unwrap(bridge().template.clear()),
  show: () => unwrap(bridge().template.show()),
};

/** Reorganizing an older library by copying it (src/main/migration) */
export const migrationApi = {
  status: () => unwrap(bridge().migration.status()),
  begin: (folder?: string) => unwrap(bridge().migration.begin(folder)),
  setLayout: (layout: LibraryLayout) => unwrap(bridge().migration.setLayout(plain(layout))),
  refresh: (keep: boolean) => unwrap(bridge().migration.refresh(keep)),
  prepare: (claude: boolean) => unwrap(bridge().migration.prepare(claude)),
  plan: () => unwrap(bridge().migration.plan()),
  decide: (changes: MigrationChanges) => unwrap(bridge().migration.decide(plain(changes))),
  setTarget: (folder: string) => unwrap(bridge().migration.setTarget(folder)),
  copy: (signature?: string) => unwrap(bridge().migration.copy(signature)),
  stop: () => unwrap(bridge().migration.stop()),
  back: () => unwrap(bridge().migration.back()),
  discard: () => unwrap(bridge().migration.discard()),
  show: (which: 'old' | 'new') => unwrap(bridge().migration.show(which)),
};

/** Filed sermons of a managed library: their extra files, moving one, renaming a series */
export const filesApi = {
  list: (kind: ExtrasOf, id: number) => unwrap(kind === 'sermon' ? bridge().files.ofSermon(id) : bridge().files.ofSeries(id)),
  open: (kind: ExtrasOf, id: number, name: string) => unwrap(bridge().files.open(kind, id, name)),
  reveal: (kind: ExtrasOf, id: number, name: string) => unwrap(bridge().files.reveal(kind, id, name)),
  addToSermon: (sermonId: number) => unwrap(bridge().files.addToSermon(sermonId)),
  moveForm: (sermonId: number) => unwrap(bridge().files.moveForm(sermonId)),
  moveDestination: (request: MoveRequest) => unwrap(bridge().files.moveDestination(plain(request))),
  moveSermon: (request: MoveRequest) => unwrap(bridge().files.moveSermon(plain(request))),
  renameDestination: (seriesId: number, name: string) => unwrap(bridge().files.renameDestination(seriesId, name)),
  renameSeries: (seriesId: number, name: string) => unwrap(bridge().files.renameSeries(seriesId, name)),
};

/** Ask your library: stored chats (send and stop go through bridge().chat, for their reason) */
export const chats = {
  list: () => unwrap(bridge().chat.list()),
  count: () => unwrap(bridge().chat.count()),
  get: (id: string) => unwrap(bridge().chat.get(id)),
  rename: (id: string, title: string) => unwrap(bridge().chat.rename(id, title)),
  delete: (id: string) => unwrap(bridge().chat.delete(id)),
  deleteAll: () => unwrap(bridge().chat.deleteAll()),
  copyAnswer: (id: string, turnIndex: number) => unwrap(bridge().chat.copyAnswer(id, turnIndex)),
  exportChat: (id: string) => unwrap(bridge().chat.export(id)),
};

/** Query layer (read) and sermon writes, unwrapped */
export const db = {
  search: (params: SearchParams) => unwrap(bridge().v2.search(params)),
  scripturePassage: (params: PassageParams) => unwrap(bridge().v2.scripturePassage(params)),
  scriptureBooks: (filters?: Filters) => unwrap(bridge().v2.scriptureBooks({ filters })),
  scriptureChapters: (bookId: number, filters?: Filters) =>
    unwrap(bridge().v2.scriptureChapters(bookId, { filters })),
  scriptureVerses: (bookId: number, chapter: number, filters?: Filters) =>
    unwrap(bridge().v2.scriptureVerses(bookId, chapter, { filters })),
  scriptureParse: (text: string, prefix = false) => unwrap(bridge().v2.scriptureParse(text, { prefix })),
  listSermons: (filters?: Filters, sort?: ListSort) => unwrap(bridge().v2.listSermons({ filters, sort })),
  sermonDetail: (id: number) => unwrap(bridge().v2.sermonDetail(id)),
  listSeries: (filters?: Filters) => unwrap(bridge().v2.listSeries({ filters })),
  listLocations: (filters?: Filters) => unwrap(bridge().v2.listLocations({ filters })),
  locationVocabulary: () => unwrap(bridge().v2.locationVocabulary()),
  // copies: IPC can't clone a $state proxy (a suggestion's names)
  mergeLocations: (names: string[], into: string) => unwrap(bridge().v2.mergeLocations([...names], into)),
  separateLocation: (alias: string) => unwrap(bridge().v2.separateLocation(alias)),
  dismissLocationSuggestion: (names: string[]) => unwrap(bridge().v2.dismissLocationSuggestion([...names])),
  // The library layout (copies: IPC can't clone a $state proxy)
  suggestLayout: (folder: string) => unwrap(bridge().v2.suggestLayout(folder)),
  previewLayout: (folder: string, layout: LibraryLayout, options?: { sample?: number }) =>
    unwrap(bridge().v2.previewLayout(folder, plain(layout), options)),
  libraryChanges: () => unwrap(bridge().libraryChanges()),
  libraryBackups: () => unwrap(bridge().libraryBackups()),
  restoreBackup: (id: string) => unwrap(bridge().restoreBackup(id)),
  libraryStatus: () => unwrap(bridge().libraryStatus()),
  inspectLibraryFolder: (folder: string) => unwrap(bridge().inspectLibraryFolder(folder)),
  openLibrary: (folder: string) => unwrap(bridge().openLibrary(folder)),
  createLibrary: (folder: string) => unwrap(bridge().createLibrary(folder)),
  overviewStats: (options?: { today?: string; includeArchived?: boolean }) =>
    unwrap(bridge().v2.overviewStats(options)),
  updateSermon: (id: number, changes: SermonChanges) => unwrap(bridge().v2.updateSermon(id, changes)),
  revertSermonField: (id: number, field: EditableField) => unwrap(bridge().v2.revertSermonField(id, field)),
  setArchived: (id: number, archived: boolean) => unwrap(bridge().v2.setArchived(id, archived)),
  deleteSermon: (id: number) => unwrap(bridge().v2.deleteSermon(id)),
  listTopics: (filters?: Filters) => unwrap(bridge().v2.listTopics({ filters })),
  browseTopics: (params: TopicBrowseParams) => unwrap(bridge().v2.browseTopics(params)),
  topicSuggestions: () => unwrap(bridge().v2.topicSuggestions()),
  setSermonTopics: (id: number, topicIds: number[]) => unwrap(bridge().v2.setSermonTopics(id, topicIds)),
  revertSermonTopics: (id: number) => unwrap(bridge().v2.revertSermonTopics(id)),
  proposal: () => unwrap(bridge().topicsProposal.get()),
  schemaStatus: () => unwrap(bridge().database.schemaStatus()),
  lastIndexed: () => unwrap(bridge().database.lastIndexed()),
};
