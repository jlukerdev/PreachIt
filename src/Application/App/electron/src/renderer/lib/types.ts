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
} from '../../main/db/queries/types.js';

import type { ProposalPreview as Preview } from '../../main/db/queries/types.js';

/** topics-proposal-get: the consolidation proposal beside the database */
export interface ProposalFile {
  exists: boolean;
  path: string;
  modifiedAt?: string;
  preview?: Preview | null;
  error?: string | null;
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
  sermonFolder: string;
  databaseLocation: string;
  lastIndexTime: string | null;
  version: string;
  enableClaudeIntegration: boolean;
  claudeModel: string;
  libraryFolders: string[];
  theme: Theme;
  /** the first-run setup is done (or a library was already open) */
  setupComplete: boolean;
  windowBounds?: { x: number; y: number; width: number; height: number };
}

/** Settings the renderer may change (config.js UPDATABLE_KEYS); apiKey is write-only ('' removes it) */
export type ConfigChanges = { apiKey?: string } & Partial<
  Pick<
    AppConfig,
    | 'setupComplete'
    | 'sermonFolder'
    | 'databaseLocation'
    | 'enableClaudeIntegration'
    | 'claudeModel'
    | 'libraryFolders'
    | 'theme'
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
  /** has a .library marker on disk (a series folder) */
  isLibrary?: boolean;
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
  checkedAt: string;
}

/** What each folder level means (src/main/library-layout.js, docs/library-layout-plan.md) */
export type LayoutRole = 'location' | 'year' | 'series' | 'group';
export type LayoutDateOrder = 'YMD' | 'MDY' | 'DMY' | 'MD' | 'DM';
export type LayoutSeriesName = 'folder' | 'folderWithYear' | 'folderWithLocation';

/** The library's layout: how folders and file names say where, when and in which series */
export interface LibraryLayout {
  version: 1;
  /** markers: series are folders holding a .library file; levels: each folder level has a role */
  mode: 'markers' | 'levels';
  levels: LayoutRole[];
  /** series-level folders (relative, "/") that aren't series */
  notSeries: string[];
  seriesName: LayoutSeriesName;
  filename: { date: LayoutDateOrder | null; title: boolean };
}

/** inspect-sermon-folder */
export interface SermonFolderInfo {
  exists: boolean;
  /** every .docx under it */
  documents: number;
  /** those a run indexes under the layout given (default: the series markers) */
  indexable: number;
  folders: number;
  /** the series a run under that layout makes */
  series: number;
  /** folders marked with a .library file */
  seriesFolders: number;
  /** a sermon_index.db in the folder, if there is one */
  databaseFile: string | null;
}

/** inspect-database */
export interface DatabaseInfo {
  exists: boolean;
  valid: boolean;
  schemaVersion?: number;
  sermons?: number;
  needsUpgrade?: boolean;
  newerThanApp?: boolean;
  error?: string;
}
