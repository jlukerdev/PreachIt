'use strict';

/**
 * The library layout channels:
 * - layout:suggest  a suggested layout for a folder (read-only),
 * - layout:preview  what a layout makes of a folder's documents (read-only).
 * They read the file system only, for a folder being reorganized: no database is needed.
 */

const fs = require('node:fs');
const path = require('node:path');
const L = require('../../library-layout');
const { documentPaths, documentsIn } = require('../../library-scan');

const LIST_LIMIT = 50;
const SAMPLE_DEFAULT = 20;
const SAMPLE_MAX = 200;
const FIELDS = ['series', 'location', 'year', 'date', 'title', 'order'];

function existingFolder(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('Not a full path');
  let isFolder = false;
  try {
    isFolder = fs.statSync(folder).isDirectory();
  } catch {
    isFolder = false;
  }
  if (!isFolder) throw new Error(`Folder not found: ${folder}`);
  return folder;
}

const EXAMPLES = 24;

/**
 * Document paths to show as examples of the folder's layout: first from the
 * depth with the most folders holding documents, then the other depths, one
 * per folder in turn so they differ.
 */
function exampleDocuments(paths) {
  const byFolder = new Map();
  for (const relative of paths) {
    const folder = relative.includes('/') ? relative.slice(0, relative.lastIndexOf('/')) : '';
    if (!byFolder.has(folder)) byFolder.set(folder, []);
    byFolder.get(folder).push(relative);
  }
  const depth = (folder) => (folder ? folder.split('/').length : 0);
  const foldersAt = new Map();
  for (const folder of byFolder.keys()) {
    const d = depth(folder);
    if (!foldersAt.has(d)) foldersAt.set(d, []);
    foldersAt.get(d).push(folder);
  }
  // Most folders first (ties: deeper first, as the sermon folder itself says least)
  const depths = [...foldersAt.keys()].sort((a, b) => foldersAt.get(b).length - foldersAt.get(a).length || b - a);
  // One document from each folder in turn (up to three each at the main
  // depth, which leaves room for the other depths)
  const out = [];
  for (const d of depths) {
    const main = d === depths[0];
    const limit = main && depths.length > 1 ? (EXAMPLES * 2) / 3 : EXAMPLES;
    rounds: for (let round = 0; round < (main ? 3 : 1); round += 1) {
      for (const folder of foldersAt.get(d)) {
        const docs = byFolder.get(folder);
        if (round < docs.length) out.push(docs[round]);
        if (out.length >= limit) break rounds;
      }
    }
    if (out.length >= EXAMPLES) break;
  }
  return out;
}

/**
 * A suggested layout for the folder, from its document paths
 * (library-layout.js suggest()), with example documents to show.
 */
async function suggestLayout(folder) {
  const { paths, marked } = await documentPaths(existingFolder(folder));
  return { ...L.suggest(paths, { marked }), examples: exampleDocuments(paths) };
}

// The fields the layout asks the file system for
function askedFields(layout) {
  const levels = layout.mode === 'levels' ? layout.levels : [];
  if (layout.mode === 'managed') return { series: true, location: false, year: true, date: false, title: true, order: true };
  return {
    series: layout.mode === 'markers' || levels.includes('series'),
    location: levels.includes('location'),
    year: levels.includes('year') || layout.filename.date !== null,
    date: layout.filename.date !== null,
    title: layout.filename.title,
    order: layout.mode === 'markers' || levels.includes('series'),
  };
}

/** Evenly spread picks of n items (in order), all of them when there are fewer. */
function spread(items, n) {
  if (items.length <= n) return items;
  const step = items.length / n;
  return Array.from({ length: n }, (_, i) => items[Math.floor(i * step)]);
}

const previewRow = (document) => {
  const r = document.resolution;
  return {
    relative: document.relative,
    series: r.series ? r.series.name : null,
    seriesFolder: r.series ? r.series.folder : null,
    location: r.location,
    year: r.year,
    date: r.date,
    title: r.title,
    order: r.order,
    warnings: r.warnings,
  };
};

/**
 * What a layout makes of the folder's documents, without a database: a
 * sample of rows, for each field how many documents it was found for (and,
 * for the fields the layout asks for, those it wasn't), the series-level
 * folders (with those notSeries leaves out), warnings and the documents the
 * layout doesn't read.
 * @param {string} folder
 * @param {object} layout
 * @param {{sample?: number}} [options]
 */
async function previewLayout(folder, layout, { sample = SAMPLE_DEFAULT } = {}) {
  existingFolder(folder);
  layout = L.validate(layout);
  const size = Number.isInteger(sample) ? Math.min(Math.max(sample, 0), SAMPLE_MAX) : SAMPLE_DEFAULT;
  const tree = await L.walk(folder);
  const documents = await documentsIn(folder, tree, layout);
  const read = new Set(documents.map((d) => d.relative));
  const every = tree.flatMap((f) => f.documents.map((name) => (f.relative ? `${f.relative}/${name}` : name)));
  const notRead = every.filter((relative) => !read.has(relative));

  const asked = askedFields(layout);
  const fields = {};
  for (const field of FIELDS) {
    const missing = documents.filter((d) => d.resolution[field] === null);
    fields[field] = {
      asked: asked[field],
      matched: documents.length - missing.length,
      unmatched: missing.length,
      unmatchedFiles: asked[field] ? missing.slice(0, LIST_LIMIT).map((d) => d.relative) : [],
    };
  }
  // Order is only looked for in a series' documents
  const inSeries = documents.filter((d) => d.resolution.series);
  fields.order.unmatched = inSeries.filter((d) => d.resolution.order === null).length;
  fields.order.unmatchedFiles = asked.order
    ? inSeries.filter((d) => d.resolution.order === null).slice(0, LIST_LIMIT).map((d) => d.relative)
    : [];

  const warnings = {};
  for (const document of documents) {
    for (const warning of document.resolution.warnings) {
      if (!warnings[warning]) warnings[warning] = { count: 0, files: [] };
      warnings[warning].count += 1;
      if (warnings[warning].files.length < LIST_LIMIT) warnings[warning].files.push(document.relative);
    }
  }

  // The series a run makes, and the series-level folders notSeries leaves out
  // (resolved again without notSeries, for the checklist)
  const seriesFolders = new Map();
  if (layout.mode === 'levels' && layout.levels.includes('series')) {
    const unexcluded = { ...layout, notSeries: [] };
    const excluded = new Set(layout.notSeries.map((p) => p.toLowerCase()));
    for (const document of documents) {
      const series = L.resolve(document.relative, unexcluded).series;
      if (!series) continue;
      const entry = seriesFolders.get(series.folder)
        ?? { folder: series.folder, name: series.name, documents: 0, excluded: excluded.has(series.folder.toLowerCase()) };
      entry.documents += 1;
      seriesFolders.set(series.folder, entry);
    }
  } else {
    for (const document of inSeries) {
      const { folder: key, name } = document.resolution.series;
      const entry = seriesFolders.get(key) ?? { folder: key, name, documents: 0, excluded: false };
      entry.documents += 1;
      seriesFolders.set(key, entry);
    }
  }
  const series = [...seriesFolders.values()].sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0));

  return {
    layout,
    documents: every.length,
    indexed: documents.length,
    notIndexed: notRead.length,
    notIndexedFiles: notRead.slice(0, LIST_LIMIT),
    rows: spread(documents, size).map(previewRow),
    fields,
    warnings,
    series,
    seriesCount: series.filter((s) => !s.excluded).length,
  };
}

module.exports = { suggestLayout, previewLayout, exampleDocuments };
