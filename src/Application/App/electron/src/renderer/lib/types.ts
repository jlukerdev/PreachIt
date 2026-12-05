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
export type UiVersion = 'legacy' | 'v2';

/** ~/.sermon-index/config.json (src/utils/config.js) */
export interface AppConfig {
  apiKey: string;
  sermonFolder: string;
  databaseLocation: string;
  lastIndexTime: string | null;
  version: string;
  enableClaudeIntegration: boolean;
  claudeModel: string;
  libraryFolders: string[];
  theme: Theme;
  uiVersion: UiVersion;
  windowBounds?: { x: number; y: number; width: number; height: number };
}

/** Settings the renderer may change (config.js UPDATABLE_KEYS) */
export type ConfigChanges = Partial<
  Pick<
    AppConfig,
    | 'apiKey'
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
  uiVersion: UiVersion;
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
  anthropicApiKey: string;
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
