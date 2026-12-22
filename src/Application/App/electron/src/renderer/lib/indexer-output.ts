// Parsing the indexer's output. It prints one JSON object per line
// ({type: 'log'|'progress'|'summary'|'reapply-layout'|..., ...}); anything else (a Python
// traceback) is plain text. Output arrives in arbitrary chunks, so lines
// are buffered per stream and only complete lines are parsed.

export type LogLevel = 'info' | 'warning' | 'error' | 'debug' | 'success';

export interface LogLine {
  id: number;
  level: LogLevel;
  text: string;
  stream: 'stdout' | 'stderr' | 'app';
}

export interface Progress {
  done: number;
  total: number;
  file: string | null;
}

/** The end-of-run counts (a run's 'summary', or --reapply-layout's, whose mode is 'reapply-layout') */
export type IndexerSummary = Record<string, unknown>;

export type ParsedLine =
  | { kind: 'log'; level: LogLevel; text: string }
  | { kind: 'progress'; progress: Progress }
  | { kind: 'summary'; level: LogLevel; text: string; data: IndexerSummary }
  | { kind: 'topics'; step: 'propose' | 'apply'; level: LogLevel; text: string; data: Record<string, unknown> };

const LEVELS: LogLevel[] = ['info', 'warning', 'error', 'debug', 'success'];

function level(value: unknown): LogLevel {
  const name = String(value ?? 'info').toLowerCase();
  if (name === 'warn') return 'warning';
  if (name === 'trace') return 'debug';
  return (LEVELS as string[]).includes(name) ? (name as LogLevel) : 'info';
}

/** One complete line → what it means (null for a blank line) */
export function parseLine(line: string): ParsedLine | null {
  const text = line.replace(/\r$/, '');
  if (!text.trim()) return null;
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      const entry = JSON.parse(trimmed);
      if (entry && typeof entry === 'object') {
        if (entry.type === 'progress') {
          return {
            kind: 'progress',
            progress: {
              done: Number(entry.done) || 0,
              total: Number(entry.total) || 0,
              file: typeof entry.file === 'string' ? entry.file : null,
            },
          };
        }
        if ((entry.type === 'summary' || entry.type === 'reapply-layout') && entry.data && typeof entry.data === 'object') {
          return { kind: 'summary', level: level(entry.level), text: String(entry.payload ?? ''), data: entry.data };
        }
        if ((entry.type === 'topics-proposal' || entry.type === 'topics-apply') && entry.data && typeof entry.data === 'object') {
          return {
            kind: 'topics',
            step: entry.type === 'topics-proposal' ? 'propose' : 'apply',
            level: level(entry.level),
            text: String(entry.payload ?? ''),
            data: entry.data,
          };
        }
        if ('payload' in entry) {
          return { kind: 'log', level: level(entry.level), text: String(entry.payload ?? '') };
        }
      }
    } catch {
      // not JSON after all: plain text
    }
  }
  return { kind: 'log', level: 'info', text };
}

/** Splits chunks into complete lines, per stream */
export class LineBuffer {
  private pending = new Map<string, string>();

  push(stream: string, chunk: string): string[] {
    const lines = ((this.pending.get(stream) ?? '') + chunk).split('\n');
    this.pending.set(stream, lines.pop() ?? '');
    return lines;
  }

  /** The unterminated rest of every stream (at the end of a run) */
  flush(): Array<[string, string]> {
    const rest = [...this.pending.entries()].filter(([, text]) => text.length > 0);
    this.pending.clear();
    return rest;
  }
}

const LAYOUT_FIELDS: Array<[string, string, string]> = [
  ['series', 'series', 'series'],
  ['order', 'order', 'orders'],
  ['date', 'date', 'dates'],
  ['location', 'location', 'locations'],
  ['year', 'year', 'years'],
  ['title', 'title', 'titles'],
];

/**
 * --reapply-layout's summary as a sentence: "12 of 340 sermons changed
 * (5 dates, 3 series); series: 2 new, 1 renamed, 0 removed"
 */
function describeLayoutSummary(data: IndexerSummary): string {
  const n = (value: unknown) => Number(value ?? 0) || 0;
  const fields = (data.fields && typeof data.fields === 'object' ? data.fields : {}) as Record<string, unknown>;
  const changedFields = LAYOUT_FIELDS.filter(([key]) => n(fields[key])).map(
    ([key, one, many]) => `${n(fields[key])} ${n(fields[key]) === 1 ? one : many}`,
  );
  const sermons = n(data.sermons);
  let text = `${n(data.changed)} of ${sermons} sermon${sermons === 1 ? '' : 's'} changed`;
  if (changedFields.length) text += ` (${changedFields.join(', ')})`;
  text += `; series: ${n(data.seriesCreated)} new, ${n(data.seriesRenamed)} renamed, ${n(data.seriesRemoved)} removed`;
  if (n(data.notInLayout)) text += `; ${n(data.notInLayout)} not in the library by this layout (left as they were)`;
  return text;
}

/** End-of-run counts as a sentence: "3 new, 2 updated, 250 skipped, 0 errors" */
export function describeSummary(data: IndexerSummary): string {
  if (data.mode === 'reapply-layout') return describeLayoutSummary(data);
  const n = (key: string) => Number(data[key] ?? 0) || 0;
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
  const parts: string[] = [];
  if (n('new')) parts.push(`${n('new')} new`);
  parts.push(`${n('updated')} updated`);
  parts.push(`${n('skipped')} skipped`);
  parts.push(plural(n('errors'), 'error'));
  if (n('empty')) parts.push(`${n('empty')} without text`);
  if (n('moved')) parts.push(`${n('moved')} found again after a rename or move`);
  if (n('missing')) parts.push(`${plural(n('missing'), 'sermon')} with a missing document`);
  if (n('needsChoice')) parts.push(`${plural(n('needsChoice'), 'folder')} where the sermon isn’t clear`);
  if (n('outside')) parts.push(`${plural(n('outside'), 'document')} outside the library’s folders`);
  if (n('replaced')) parts.push(`${plural(n('replaced'), 'sermon')} replaced by another in the same folder`);
  if (data.calls !== undefined && data.calls !== null) parts.push(plural(n('calls'), 'Claude call'));
  return parts.join(', ');
}
