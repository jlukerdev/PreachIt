'use strict';

// What the chat's tools send to Claude: compact JSON with only the fields
// Claude needs. Never a document's path (absolute or relative), a file hash
// or the config; lists capped, saying when they were (truncated, total), so
// Claude narrows instead of guessing.

const SUMMARY_CHARS = 400;

/** Keys never sent, wherever they appear (a last guard over every result) */
const FORBIDDEN_KEYS = new Set([
  'absolutePath', 'filepath', 'filePath', 'folderPath', 'file_hash', 'fileHash', 'apiKey', 'apiKeyEncrypted',
  'databaseLocation', 'sermonFolder',
]);

function truncate(text, max = SUMMARY_CHARS) {
  if (typeof text !== 'string') return text ?? null;
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

/** A search snippet (HTML: escaped text, <mark> around matches) as plain text with « » */
function htmlSnippetToText(html) {
  return String(html ?? '')
    .replace(/[«»]/g, '"')
    .replace(/<mark>/g, '«')
    .replace(/<\/mark>/g, '»')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m]);
}

/** When a sermon was (or, planned, will be) preached: its date, else its year, else null */
const when = (date, year) => date ?? (year === null || year === undefined ? null : String(year));

/**
 * A SermonRow as Claude sees it. summaries: from sermonSummaries (optional).
 * @param {import('../db/queries/types').SermonRow} row
 * @param {Map<number, {summary: string|null, hasText: boolean}>} [summaries]
 */
function sermonRow(row, summaries) {
  const out = {
    id: row.id,
    title: row.title ?? row.filename ?? null,
    date: when(row.preachedDate, row.year),
    location: row.preachedLocation ?? null,
  };
  if (row.seriesName) {
    out.series = row.seriesName;
    if (row.seriesOrder !== null && row.seriesOrder !== undefined) out.part = row.seriesOrder;
  }
  if (row.mainTexts && row.mainTexts.length) out.main_texts = row.mainTexts;
  if (row.topics && row.topics.length) out.topics = row.topics.slice(0, 6);
  if (row.archived) out.archived = true;
  if (row.planned) out.planned = true;
  const extra = summaries && summaries.get(row.id);
  if (extra) {
    if (extra.summary) out.summary = truncate(extra.summary);
    if (!extra.hasText) out.no_text = true;
  }
  return out;
}

/** The first `cap` items, and whether there were more: {items, total, truncated} */
function capped(list, cap) {
  return { items: list.slice(0, cap), total: list.length, truncated: list.length > cap };
}

/** Drop the keys that must never reach Claude, at any depth */
function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, v] of Object.entries(value)) {
      if (!FORBIDDEN_KEYS.has(key) && v !== undefined) out[key] = scrub(v);
    }
    return out;
  }
  return value;
}

module.exports = { truncate, htmlSnippetToText, when, sermonRow, capped, scrub, FORBIDDEN_KEYS, SUMMARY_CHARS };
