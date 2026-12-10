// The indexer run (indexing and "Upgrade database" share it): status,
// progress, the log, and the controls. Lives for the app's lifetime so a
// run keeps reporting whichever view is showing.

import { bridge, check, db, unwrap } from '../api';
import { describeSummary, LineBuffer, parseLine, type IndexerSummary, type LogLine, type Progress } from '../indexer-output';
import type { IndexerComplete, IndexerOptions, LibraryLayout } from '../types';
import { app, invalidate, refreshDatabaseState } from './app.svelte';
import { confirm } from './dialogs.svelte';
import { toast } from './toasts.svelte';

export type IndexMode = 'normal' | 'rebuild-search' | 'reparse-scripture' | 'reindex' | 'reanalyze-roles' | 'reapply-layout';

/**
 * The run modes, in the order the Indexing page lists them. Only the
 * everyday run is shown at first; the advanced ones sit under Advanced.
 * Each description says what is done, what is read, and whether Claude is called.
 */
export const INDEX_MODES: Array<{
  value: IndexMode;
  label: string;
  description: string;
  claude: 'never' | 'when-on' | 'always';
  advanced: boolean;
}> = [
  {
    value: 'normal',
    label: 'Normal',
    description: 'Index new and changed documents. Calls Claude for each one when Claude is on.',
    claude: 'when-on',
    advanced: false,
  },
  {
    value: 'reindex',
    label: 'Full re-index',
    description: 'Clear the index and rebuild it from every document; your edits and archived sermons are kept. Calls Claude for every document when Claude is on.',
    claude: 'when-on',
    advanced: true,
  },
  {
    value: 'rebuild-search',
    label: 'Rebuild search',
    description: 'Read the text of every document again and rebuild full-text search. No Claude calls.',
    claude: 'never',
    advanced: true,
  },
  {
    value: 'reparse-scripture',
    label: 'Re-parse scripture',
    description: 'Rebuild scripture references from what is already stored. No documents read, no Claude calls.',
    claude: 'never',
    advanced: true,
  },
  {
    value: 'reapply-layout',
    label: 'Re-apply the library layout',
    description: 'Work out each sermon’s series, order, date, place and title again from its folder and file name; a backup is made first and your edits are kept. No documents read, no Claude calls.',
    claude: 'never',
    advanced: true,
  },
  {
    value: 'reanalyze-roles',
    label: 'Re-analyze scripture roles',
    description: 'Ask Claude which references are main texts, readings, supporting or mentions. One call per sermon that isn’t archived.',
    claude: 'always',
    advanced: true,
  },
];

const MODE_OPTIONS: Record<IndexMode, Partial<IndexerOptions>> = {
  normal: {},
  'rebuild-search': { rebuildSearch: true },
  'reparse-scripture': { reparseScripture: true },
  reindex: { reindex: true },
  'reanalyze-roles': { reanalyze: true, reanalyzeOnly: 'scripture-roles' },
  'reapply-layout': { reapplyLayout: true },
};

export type RunStatus =
  | 'idle'
  | 'running'
  | 'complete'
  | 'failed'
  | 'stopped'
  | 'upgrading'
  | 'upgraded'
  | 'upgrade-failed';

const MAX_LINES = 5000;

export const indexer = $state({
  /** a run (indexing or upgrade) is in progress: edits are blocked */
  running: false,
  /** the run is a database upgrade */
  upgrading: false,
  stopRequested: false,
  status: 'idle' as RunStatus,
  mode: 'normal' as IndexMode,
  progress: null as Progress | null,
  summary: null as IndexerSummary | null,
  /** why the last run failed, in a few words */
  failure: null as string | null,
  lines: [] as LogLine[],
  /** the run is a topic consolidation step rather than indexing */
  topicStep: null as TopicStep | null,
  /** what the last topic step reported (its end event's data) */
  topicResult: null as { step: TopicStep; data: Record<string, unknown> } | null,
});

export type TopicStep = 'propose' | 'apply';

let lineId = 1;
const buffer = new LineBuffer();

function addLine(text: string, level: LogLine['level'] = 'info', stream: LogLine['stream'] = 'app') {
  indexer.lines.push({ id: lineId++, level, text, stream });
  if (indexer.lines.length > MAX_LINES) indexer.lines.splice(0, indexer.lines.length - MAX_LINES);
}

function handleLine(line: string, stream: 'stdout' | 'stderr') {
  const parsed = parseLine(line);
  if (!parsed) return;
  if (parsed.kind === 'progress') {
    indexer.progress = parsed.progress;
  } else if (parsed.kind === 'summary') {
    indexer.summary = parsed.data;
    if (parsed.text) addLine(parsed.text, parsed.level, stream);
  } else if (parsed.kind === 'topics') {
    indexer.topicResult = { step: parsed.step, data: parsed.data };
    if (parsed.text) addLine(parsed.text, parsed.level, stream);
  } else {
    addLine(parsed.text, stream === 'stderr' && parsed.level === 'info' ? 'warning' : parsed.level, stream);
  }
}

function beginRun(upgrade: boolean, topicStep: TopicStep | null = null) {
  indexer.running = true;
  indexer.topicStep = topicStep;
  if (topicStep) indexer.topicResult = null;
  indexer.upgrading = upgrade;
  indexer.stopRequested = false;
  indexer.status = upgrade ? 'upgrading' : 'running';
  indexer.progress = null;
  indexer.summary = null;
  indexer.failure = null;
  indexer.lines = [];
  buffer.flush();
}

function exitReason(data: IndexerComplete): string {
  if (data.code !== null && data.code !== undefined) return `exit code ${data.code}`;
  return data.signal || 'the indexer did not start';
}

// The setup run storing the library layout (storeLibraryLayout), waiting for its end
let layoutSetup: { resolve: () => void; reject: (error: Error) => void } | null = null;
// A setup run picked up after a window reload: nobody waits for it
let reloadedSetup = false;

async function handleComplete(data: IndexerComplete) {
  for (const [stream, rest] of buffer.flush()) handleLine(rest, stream as 'stdout' | 'stderr');
  const stopped = indexer.stopRequested;
  const step = indexer.topicStep;
  const setup = layoutSetup;
  layoutSetup = null;
  const orphanSetup = reloadedSetup;
  reloadedSetup = false;
  indexer.running = false;
  indexer.stopRequested = false;
  indexer.topicStep = null;

  if (setup) {
    // Its caller reports the outcome: no toast here
    if (data.code === 0) {
      indexer.status = 'idle';
      addLine('Library layout saved', 'success');
    } else {
      // The schema steps that ran are kept: it is the layout that wasn't stored
      indexer.status = 'failed';
      indexer.failure = stopped ? 'stopped' : exitReason(data);
    }
    // The indexer's own error says why (e.g. sermons under another layout)
    const reason = [...indexer.lines].reverse().find((l) => l.level === 'error')?.text;
    if (data.code !== 0) addLine(`Saving the library layout failed (${indexer.failure})`, 'error');
    await refreshDatabaseState();
    indexer.upgrading = false;
    invalidate();
    if (data.code === 0) setup.resolve();
    else setup.reject(new Error(reason ?? `the indexer stopped (${indexer.failure})`));
    return;
  }

  if (step) {
    const what = step === 'propose' ? 'The topic proposal' : 'Applying the topics';
    if (data.code === 0) {
      indexer.status = 'complete';
      addLine(step === 'propose' ? 'Topic proposal ready to review' : 'Topics applied', 'success');
      toast.success(step === 'propose' ? 'Topic proposal ready: review it in Settings → Topics' : 'Topics applied');
    } else if (stopped) {
      indexer.status = 'stopped';
      addLine(`${what} was stopped`, 'warning');
      toast.warning(`${what} was stopped`);
    } else {
      indexer.status = 'failed';
      indexer.failure = exitReason(data);
      const last = [...indexer.lines].reverse().find((l) => l.level === 'error');
      addLine(`${what} failed (${indexer.failure})`, 'error');
      toast.error(`${what} failed${last ? `: ${last.text}` : ` (${indexer.failure})`}`);
    }
  } else if (orphanSetup && data.migrateOnly) {
    if (data.code === 0) {
      indexer.status = 'idle';
      addLine('Library layout saved', 'success');
      toast.success('Library layout saved');
    } else {
      indexer.status = 'failed';
      indexer.failure = stopped ? 'stopped' : exitReason(data);
      const last = [...indexer.lines].reverse().find((l) => l.level === 'error');
      addLine(`Saving the library layout failed (${indexer.failure})`, 'error');
      toast.error(`Saving the library layout failed${last ? `: ${last.text}` : ` (${indexer.failure})`}`);
    }
  } else if (data.migrateOnly) {
    if (data.code === 0) {
      indexer.status = 'upgraded';
      addLine('Database upgrade complete', 'success');
      toast.success('Database upgraded');
    } else {
      indexer.status = 'upgrade-failed';
      indexer.failure = stopped ? 'stopped' : exitReason(data);
      addLine(`Database upgrade failed (${indexer.failure})`, 'error');
      toast.error(`The database upgrade failed (${indexer.failure}). The failed step was rolled back.`);
    }
  } else if (data.code === 0) {
    indexer.status = 'complete';
    const what = indexer.mode === 'reapply-layout' ? 'Library layout applied' : 'Indexing complete';
    addLine(what, 'success');
    toast.success(indexer.summary ? `${what}: ${describeSummary(indexer.summary)}` : what);
  } else if (stopped) {
    indexer.status = 'stopped';
    addLine('Indexing stopped', 'warning');
    toast.warning('Indexing stopped');
  } else {
    indexer.status = 'failed';
    indexer.failure = exitReason(data);
    addLine(`Indexing failed (${indexer.failure})`, 'error');
    toast.error(`Indexing failed (${indexer.failure}). See the log on the Indexing page.`);
  }
  // main has reopened the database (and sent db-changed); make sure the
  // banner and views see the result even if that event raced this one
  await refreshDatabaseState();
  indexer.upgrading = false;
  invalidate();
}

let started = false;

/** Subscribe to the indexer's events and pick up a run already in progress */
export async function initIndexer() {
  if (started) return;
  started = true;
  const api = bridge();
  api.onIndexerOutput((chunk) => buffer.push('stdout', chunk).forEach((line) => handleLine(line, 'stdout')));
  api.onIndexerError((chunk) => buffer.push('stderr', chunk).forEach((line) => handleLine(line, 'stderr')));
  api.onIndexerComplete((data) => {
    void handleComplete(data);
  });
  // After a window reload the main process may still be running the indexer
  const status = await api.getIndexerStatus();
  if (status.running) {
    indexer.running = true;
    indexer.upgrading = status.migrateOnly;
    indexer.status = status.migrateOnly ? 'upgrading' : 'running';
    indexer.topicStep = status.topicStep ?? null;
    if (status.kind === 'reapply-layout') indexer.mode = 'reapply-layout';
    reloadedSetup = status.kind === 'layout-setup';
  }
}

async function sermonCount(): Promise<number | null> {
  try {
    const stats = await db.overviewStats();
    return stats.totals.sermons;
  } catch {
    return null;
  }
}

/**
 * Start an indexing run in `mode`. Checks the settings first and asks before
 * a run that calls Claude for every sermon, or that re-applies the layout to
 * every sermon (unless `confirmed`: the caller has shown what changes).
 * `libraryLayout`: the layout for this run, stored when it succeeds (for
 * 'reapply-layout', or a first run). Resolves false if not started.
 */
export async function startIndexing(
  mode: IndexMode,
  { libraryLayout, confirmed = false }: { libraryLayout?: LibraryLayout; confirmed?: boolean } = {},
): Promise<boolean> {
  const config = app.config;
  if (indexer.running || !config) return false;
  if (app.schema?.newerThanApp) {
    toast.error('This library database was made by a newer version of Preach It. Update the app to index it.');
    return false;
  }
  if (!config.sermonFolder) {
    toast.error('Choose your sermon folder in Settings first.');
    return false;
  }
  const claudeOn = !!config.enableClaudeIntegration;
  if (mode === 'reanalyze-roles' && !claudeOn) {
    toast.error('Re-analyzing scripture roles calls Claude. Turn on Enable Claude integration in Settings → AI first.');
    return false;
  }
  const usesClaude = INDEX_MODES.find((m) => m.value === mode)?.claude !== 'never';
  if (claudeOn && !config.hasApiKey && usesClaude) {
    toast.error('Claude is on but there is no API key. Add one in Settings → AI, or turn off Enable Claude integration.');
    return false;
  }
  if (mode === 'reanalyze-roles' || (mode === 'reindex' && claudeOn)) {
    const count = await sermonCount();
    const calls =
      count === null
        ? 'one API call per sermon'
        : mode === 'reindex'
          ? `at least ${count} API calls, one per document`
          : `${count} API calls, one per sermon`;
    const ok = await confirm({
      title: mode === 'reindex' ? 'Re-index everything with Claude?' : 'Re-analyze scripture roles?',
      message:
        mode === 'reindex'
          ? `A full re-index clears the index and re-analyzes every document with Claude: ${calls}. Your edits and archived sermons are kept.`
          : `Claude is asked about every sermon that isn’t archived: ${calls}.`,
      confirmLabel: 'Start',
    });
    if (!ok) return false;
  }
  if (mode === 'reapply-layout' && !confirmed) {
    const count = await sermonCount();
    const ok = await confirm({
      title: 'Re-apply the library layout?',
      message: `Series, order, dates, places and titles are worked out again from the folders and file names of ${count === null ? 'every sermon' : `all ${count} sermons`}. A backup of the database is made first; your edits, topics and archived sermons are kept.`,
      confirmLabel: 'Re-apply',
    });
    if (!ok) return false;
  }

  indexer.mode = mode;
  beginRun(false);
  addLine(`Starting: ${INDEX_MODES.find((m) => m.value === mode)?.label ?? mode}`, 'info');
  try {
    await check(
      bridge().startIndexer({
        sermonFolder: config.sermonFolder,
        databaseLocation: config.databaseLocation,
        enableClaudeIntegration: claudeOn && usesClaude,
        reindex: false,
        ...MODE_OPTIONS[mode],
        // a copy: IPC can't clone a $state proxy
        ...(libraryLayout ? { libraryLayout: JSON.parse(JSON.stringify(libraryLayout)) as LibraryLayout } : {}),
      }),
    );
    return true;
  } catch (error) {
    indexer.running = false;
    indexer.status = 'failed';
    indexer.failure = (error as Error).message;
    addLine(`Could not start the indexer: ${indexer.failure}`, 'error');
    toast.error(`Could not start the indexer: ${indexer.failure}`);
    return false;
  }
}

/**
 * A topic consolidation step through the indexer: 'propose' (one Claude call
 * that writes the proposal file beside the database) or 'apply' (replaces
 * the vocabulary from that file, no Claude). Resolves false if not started.
 */
export async function runTopicStep(step: TopicStep): Promise<boolean> {
  const config = app.config;
  if (indexer.running || !config) return false;
  if (app.schema?.newerThanApp || app.schema?.needsUpgrade) {
    toast.error('Upgrade the database first.');
    return false;
  }
  if (step === 'propose') {
    if (!config.enableClaudeIntegration || !config.hasApiKey) {
      toast.error('Proposing topics calls Claude. Turn on Enable Claude integration and add an API key in Settings → AI first.');
      return false;
    }
    const ok = await confirm({
      title: 'Ask Claude for a topic list?',
      message:
        'Every theme and category in the library is sent to Claude in one API call, which proposes a short grouped topic list. Nothing changes until you review the proposal and apply it.',
      confirmLabel: 'Propose topics',
    });
    if (!ok) return false;
  }
  beginRun(false, step);
  addLine(step === 'propose' ? 'Asking Claude for a topic list' : 'Applying the topic proposal (a backup is made first)', 'info');
  try {
    await check(
      bridge().startIndexer({
        sermonFolder: config.sermonFolder,
        databaseLocation: config.databaseLocation,
        enableClaudeIntegration: step === 'propose',
        ...(step === 'propose' ? { proposeTopics: true } : { applyTopics: true }),
      }),
    );
    return true;
  } catch (error) {
    indexer.running = false;
    indexer.topicStep = null;
    indexer.status = 'failed';
    indexer.failure = (error as Error).message;
    addLine(`Could not start the indexer: ${indexer.failure}`, 'error');
    toast.error(`Could not start the indexer: ${indexer.failure}`);
    return false;
  }
}

export async function stopIndexing() {
  if (!indexer.running || indexer.stopRequested) return;
  indexer.stopRequested = true;
  try {
    await check(bridge().stopIndexer());
  } catch (error) {
    indexer.stopRequested = false;
    toast.error(`Could not stop the indexer: ${(error as Error).message}`);
  }
}

/**
 * Store the library's layout in the configured database (first-run setup,
 * docs/library-layout-plan.md 4.3). An open, current database takes it at
 * once; otherwise the indexer creates (or upgrades) the database and stores
 * it, and this resolves when that run has finished. Throws with the reason
 * it couldn't be stored (e.g. sermons indexed under another layout).
 */
export async function storeLibraryLayout(layout: LibraryLayout): Promise<void> {
  if (indexer.running) throw new Error(EDIT_BLOCKED_REASON);
  // Set up before the call, so none of the run's output or its end is missed
  const done = new Promise<void>((resolve, reject) => {
    layoutSetup = { resolve, reject };
  });
  beginRun(true);
  addLine('Saving the library layout (creating the library database if there is none yet)', 'info');
  const undo = () => {
    layoutSetup = null;
    indexer.running = false;
    indexer.upgrading = false;
    indexer.status = 'idle';
  };
  let result: { saved: true; layout: LibraryLayout } | { started: true };
  try {
    result = await unwrap(bridge().storeLibraryLayout(JSON.parse(JSON.stringify(layout)) as LibraryLayout));
  } catch (error) {
    undo();
    throw error;
  }
  if ('saved' in result) {
    undo();
    invalidate();
    return;
  }
  await done;
}

/** Upgrade the open database's schema (the indexer with migrateOnly) */
export async function upgradeDatabase() {
  if (indexer.running) return;
  beginRun(true);
  addLine('Upgrading the database (a backup is made first)', 'info');
  try {
    await check(bridge().upgradeDatabase());
  } catch (error) {
    indexer.running = false;
    indexer.upgrading = false;
    indexer.status = 'upgrade-failed';
    indexer.failure = (error as Error).message;
    addLine(`Could not start the database upgrade: ${indexer.failure}`, 'error');
    toast.error(`Could not start the database upgrade: ${indexer.failure}`);
  }
}

export const EDIT_BLOCKED_REASON = 'Unavailable while the indexer is running';
