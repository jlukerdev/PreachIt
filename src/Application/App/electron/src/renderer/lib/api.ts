// Typed access to window.electronAPI (src/main/preload.js), the renderer's
// only way to reach the main process. Query calls unwrap the
// {success, data|error} envelope: they resolve with data or throw.

import type {
  AppConfig,
  AppInfo,
  BookStat,
  ChapterStats,
  ClaudeModel,
  ConfigChanges,
  EditableField,
  Filters,
  FolderEntry,
  IndexerComplete,
  IndexerOptions,
  IpcResult,
  ListSort,
  LocationCount,
  OverviewStats,
  ParsedScripture,
  PassageParams,
  PassageResult,
  SchemaStatus,
  SearchParams,
  SearchResult,
  SermonChanges,
  SermonDetail,
  SermonRow,
  SeriesSummary,
  UiVersion,
  VerseStats,
} from './types';

type Ok = { success: boolean; error?: string };
type Unsubscribe = () => void;

interface ElectronAPI {
  getConfig(): Promise<AppConfig>;
  updateConfig(changes: ConfigChanges): Promise<IpcResult<AppConfig>>;
  getAppInfo(): Promise<AppInfo>;
  switchUi(version: UiVersion): Promise<Ok>;
  selectFolder(title: string): Promise<string | null>;
  selectFile(title: string, filters?: Array<{ name: string; extensions: string[] }>): Promise<string | null>;
  listClaudeModels(apiKey?: string): Promise<{ success: boolean; models?: ClaudeModel[]; error?: string }>;
  getPromptTemplate(): Promise<string | null>;
  getDefaultPromptTemplate(): Promise<string | null>;
  savePromptTemplate(text: string): Promise<boolean>;
  resetPromptTemplate(): Promise<boolean>;
  getSubfolders(basePath: string): Promise<FolderEntry[]>;
  updateLibraryMarkers(options: { toAdd: string[]; toRemove: string[] }): Promise<Ok>;
  openDocument(sermonId: number): Promise<Ok>;
  revealDocument(sermonId: number): Promise<Ok>;
  startIndexer(options: IndexerOptions): Promise<Ok>;
  stopIndexer(): Promise<Ok>;
  getIndexerStatus(): Promise<{ running: boolean; migrateOnly: boolean }>;
  upgradeDatabase(): Promise<Ok>;
  onIndexerOutput(callback: (data: string) => void): Unsubscribe;
  onIndexerError(callback: (data: string) => void): Unsubscribe;
  onIndexerComplete(callback: (data: IndexerComplete) => void): Unsubscribe;
  onDatabaseChanged(callback: (data: { reason: string; connected: boolean }) => void): Unsubscribe;
  onNavigateHistory(callback: (direction: 'back' | 'forward') => void): Unsubscribe;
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
    overviewStats(options?: { today?: string; includeArchived?: boolean }): Promise<IpcResult<OverviewStats>>;
    updateSermon(sermonId: number, changes: SermonChanges): Promise<IpcResult<SermonDetail | null>>;
    revertSermonField(sermonId: number, field: EditableField): Promise<IpcResult<SermonDetail | null>>;
    setArchived(sermonId: number, archived: boolean): Promise<IpcResult<SermonDetail | null>>;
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

/** Same for the bridge's plain {success, error} results */
export async function check(call: Promise<Ok>): Promise<void> {
  const result = await call;
  if (!result.success) throw new Error(result.error || 'Failed');
}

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
  overviewStats: (options?: { today?: string; includeArchived?: boolean }) =>
    unwrap(bridge().v2.overviewStats(options)),
  updateSermon: (id: number, changes: SermonChanges) => unwrap(bridge().v2.updateSermon(id, changes)),
  revertSermonField: (id: number, field: EditableField) => unwrap(bridge().v2.revertSermonField(id, field)),
  setArchived: (id: number, archived: boolean) => unwrap(bridge().v2.setArchived(id, archived)),
  schemaStatus: () => unwrap(bridge().database.schemaStatus()),
  lastIndexed: () => unwrap(bridge().database.lastIndexed()),
};
