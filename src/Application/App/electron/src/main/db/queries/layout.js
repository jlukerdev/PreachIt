'use strict';

/**
 * The library layout channels:
 * - layout:get      the stored layout,
 * - layout:suggest  a suggested layout for a folder (read-only),
 * - layout:preview  what a layout makes of a folder's documents (read-only),
 * - layout:diff     what --reapply-layout would change in the open database (read-only),
 * - layout:save     store a layout (WRITE_HANDLERS: refused while the indexer runs).
 * The folder channels read the file system only; they work before a database exists.
 */

const fs = require('node:fs');
const path = require('node:path');
const L = require('../../library-layout');
const { documentPaths, documentsIn } = require('../../library-scan');
const { getStoredLayout, saveLayout } = require('../layout-store');

const LIST_LIMIT = 50;
const CHANGES_LIMIT = 500;
const SAMPLE_DEFAULT = 20;
const SAMPLE_MAX = 200;
const FIELDS = ['series', 'location', 'year', 'date', 'title', 'order'];

/** The stored layout: {layout, saved, error}; layout null (and error set) when it can't be used. */
function layoutInfo(svc) {
  try {
    return { ...getStoredLayout(svc), error: null };
  } catch (error) {
    if (error instanceof L.LayoutError) return { layout: null, saved: true, error: error.message };
    throw error;
  }
}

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

// NULL and '' are the same; a date stored as a number (an old year-only one) is its text
const same = (a, b) => {
  const value = (v) => (v === '' || v === undefined ? null : typeof v === 'number' ? String(v) : v);
  return value(a) === value(b);
};

/**
 * What --reapply-layout would change in the open database, as the indexer
 * would change it (sermon_indexer.py reapply_layout): each sermon's series,
 * order, date, location, year and title, from its stored path and what its
 * analysis said; series created, renamed and removed. Read-only.
 * @param {object} [layout] default: the stored layout
 */
async function layoutDiff(svc, layout) {
  layout = layout === undefined || layout === null ? getStoredLayout(svc).layout : L.validate(layout);
  let marked = new Set();
  if (layout.mode === 'markers') {
    const root = svc.rootFolder;
    if (!root || !fs.existsSync(root)) throw new Error('The sermon folder is not available');
    marked = new Set((await L.walk(root)).filter((f) => f.marked).map((f) => f.relative));
  }

  // A managed library's series are ordered by the documents a run reads
  let present = null;
  if (layout.mode === 'managed') {
    if (!svc.rootFolder || !fs.existsSync(svc.rootFolder)) throw new Error('The sermon folder is not available');
    present = new Set((await L.collect(svc.rootFolder, layout)).map((d) => d.relative));
  }

  const rows = svc.queryAll(`
    SELECT id, filepath, filename, series_id, series_order, preached_date, preached_location,
           preached_year, title, additional_metadata
    FROM sermons ORDER BY id`);
  const series = new Map(svc.queryAll('SELECT id, name, folder_path FROM series').map((s) => [s.id, s]));
  const seriesByFolder = new Map([...series.values()].map((s) => [s.folder_path, s]));
  const overrides = new Map();
  for (const o of svc.queryAll("SELECT sermon_id, field, value FROM sermon_overrides WHERE field IN ('title', 'preached_date', 'preached_location')")) {
    if (!overrides.has(o.sermon_id)) overrides.set(o.sermon_id, {});
    overrides.get(o.sermon_id)[o.field] = o.value;
  }

  // Series keys: 'id:<n>' an existing series, 'new:<folder>' one the run creates
  const created = new Map(); // folder -> name
  const renamed = new Map(); // id -> {folder, from, to}
  const resolutions = [];
  const outside = [];
  const after = new Map(); // id -> values after
  for (const row of rows) {
    const resolution = L.resolveStored(row.filepath, layout, { marked });
    if (!resolution.indexed) {
      outside.push(row.filepath);
      after.set(row.id, {
        seriesKey: row.series_id === null ? null : `id:${row.series_id}`,
        order: row.series_order, date: row.preached_date, location: row.preached_location,
        year: row.preached_year, title: row.title,
      });
      continue;
    }
    resolutions.push(resolution);
    let seriesKey = null;
    if (resolution.series) {
      const { folder, name } = resolution.series;
      const existing = seriesByFolder.get(folder);
      if (existing) {
        seriesKey = `id:${existing.id}`;
        if (existing.name !== name && !renamed.has(existing.id)) renamed.set(existing.id, { folder, from: existing.name, to: name });
      } else {
        seriesKey = `new:${folder}`;
        if (!created.has(folder)) created.set(folder, name);
      }
    }
    const [documentValues] = L.storedDocumentValues(row.title, row.preached_date, row.preached_location, row.additional_metadata);
    const merged = L.merge(resolution, documentValues);
    // One whose document isn't read keeps its place in its series
    const keepsOrder = present && !present.has(row.filepath)
      && seriesKey === (row.series_id === null ? null : `id:${row.series_id}`);
    after.set(row.id, {
      seriesKey, order: keepsOrder ? row.series_order : resolution.order, date: merged.preached_date, location: merged.preached_location,
      year: merged.preached_year, title: merged.title,
    });
  }

  // Series with no numbers (levels mode), and every series in managed mode, go in date order, by the dates the
  // views show (an edited date counts), as the indexer orders them
  if (layout.mode !== 'markers') {
    const managed = layout.mode === 'managed';
    const orderMembers = managed ? L.managedOrder : L.dateOrdered;
    const numbered = new Map();
    for (const r of resolutions) {
      if (r.series) numbered.set(r.series.folder, numbered.get(r.series.folder) || r.order !== null);
    }
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const [folder, hasNumbers] of numbered) {
      if (hasNumbers && !managed) continue;
      const existing = seriesByFolder.get(folder);
      const key = existing ? `id:${existing.id}` : `new:${folder}`;
      const members = [...after].filter(([id, v]) => v.seriesKey === key && (!present || present.has(byId.get(id).filepath))).map(([id, v]) => {
        const edited = overrides.get(id) ?? {};
        const date = 'preached_date' in edited ? edited.preached_date : v.date;
        const year = 'preached_date' in edited ? L.yearOf(edited.preached_date) : (L.yearOf(v.date) ?? v.year);
        return [id, date, year, byId.get(id).filename];
      });
      for (const [id, position] of orderMembers(members)) after.get(id).order = position;
    }
  }

  const occupiedAfter = new Set([...after.values()].map((v) => v.seriesKey).filter(Boolean));
  const occupiedBefore = new Set(rows.map((r) => r.series_id).filter((id) => id !== null));
  const removed = [...series.values()].filter((s) => occupiedBefore.has(s.id) && !occupiedAfter.has(`id:${s.id}`));
  const createdUsed = [...created].filter(([folder]) => occupiedAfter.has(`new:${folder}`));

  const seriesName = (key) => {
    if (key === null) return null;
    if (key.startsWith('new:')) return created.get(key.slice(4));
    const id = Number(key.slice(3));
    return renamed.get(id)?.to ?? series.get(id)?.name ?? null;
  };
  const fieldCounts = Object.fromEntries(FIELDS.map((f) => [f, 0]));
  const changes = [];
  let changed = 0;
  for (const row of rows) {
    const next = after.get(row.id);
    const edited = overrides.get(row.id) ?? {};
    const before = {
      series: row.series_id === null ? null : `id:${row.series_id}`,
      order: row.series_order, date: row.preached_date, location: row.preached_location,
      year: row.preached_year, title: row.title,
    };
    const now = { ...next, series: next.seriesKey };
    const differs = FIELDS.filter((f) => !same(before[f], now[f]));
    if (!differs.length) continue;
    changed += 1;
    for (const f of differs) fieldCounts[f] += 1;
    if (changes.length >= CHANGES_LIMIT) continue;
    const editedField = { date: 'preached_date', year: 'preached_date', location: 'preached_location', title: 'title' };
    changes.push({
      id: row.id,
      filepath: row.filepath,
      fields: Object.fromEntries(differs.map((f) => [f, {
        from: f === 'series' ? (row.series_id === null ? null : series.get(row.series_id)?.name ?? null) : before[f],
        to: f === 'series' ? seriesName(now.series) : now[f],
        // The user's edit still shows instead
        edited: f in editedField && editedField[f] in edited,
      }])),
    });
  }

  return {
    layout,
    sermons: rows.length,
    changed,
    fields: fieldCounts,
    seriesCreated: createdUsed.length,
    seriesRenamed: renamed.size,
    seriesRemoved: removed.length,
    notInLayout: outside.length,
    changes,
    series: {
      created: createdUsed.slice(0, LIST_LIMIT).map(([folder, name]) => ({ folder, name })),
      renamed: [...renamed.values()].slice(0, LIST_LIMIT),
      removed: removed.slice(0, LIST_LIMIT).map((s) => ({ folder: s.folder_path, name: s.name })),
    },
    notInLayoutFiles: outside.slice(0, LIST_LIMIT),
  };
}

/** A managed library's structure is the app's own: no other layout may take its place. */
function refuseLeavingManaged(svc, layout) {
  if (layout.mode !== 'managed' && layoutInfo(svc).layout?.mode === 'managed') {
    throw new Error('Preach It manages this library’s structure, so its layout can’t be changed');
  }
}

/**
 * Store the layout. A library with sermons indexed under another layout is
 * refused, as the indexer refuses it: the sermons would keep the old
 * layout's values (apply it with reapplyLayout instead).
 */
function saveLibraryLayout(svc, layout) {
  const valid = L.validate(layout);
  refuseLeavingManaged(svc, valid);
  const hasSermons = !!svc.queryOne('SELECT EXISTS (SELECT 1 FROM sermons) AS any').any;
  if (hasSermons) {
    let stored = null;
    try {
      stored = getStoredLayout(svc).layout;
    } catch {
      stored = null;
    }
    if (JSON.stringify(stored) !== JSON.stringify(valid)) {
      throw new Error('This library already has sermons, indexed under another layout: apply the new layout to them instead');
    }
  }
  return saveLayout(svc, valid);
}

module.exports = { refuseLeavingManaged, layoutInfo, suggestLayout, previewLayout, layoutDiff, saveLibraryLayout, exampleDocuments };
