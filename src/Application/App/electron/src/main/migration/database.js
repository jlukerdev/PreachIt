'use strict';

/**
 * The library's database once its files are in the managed structure: the
 * paths, series and layout changed, and everything known about each sermon
 * kept. Works on a copy; the old library's database is never opened here.
 */

const fs = require('node:fs');
const path = require('node:path');
const { managedOrder, sameName, scan, storedDocumentValues, validate } = require('../library-layout');
const { saveLayout } = require('../db/layout-store');
const { createPlacing, setOverride, update, PLACE, VALUES } = require('../library/placing');

const FIELDS = ['title', 'preached_date', 'preached_location'];
const NUMBER = /^\d+$/; // a year alone, from an older version: it isn't a date to confirm

const text = (value) => (value === null || value === undefined || value === '' ? null : String(value));

/** What each sermon shows and has, to compare before and after: id -> values */
function details(svc) {
  const count = (table) => new Map(svc.queryAll(`SELECT sermon_id AS id, COUNT(*) AS n FROM ${table} GROUP BY sermon_id`).map((r) => [r.id, r.n]));
  const tables = ['sermon_topics', 'scripture_refs', 'sermon_text', 'sermon_raw_themes'].map(count);
  return new Map(svc.queryAll(`
    SELECT id, title, summary, preached_date, preached_location, archived, file_hash FROM v_sermons`).map((r) => [r.id, {
    title: text(r.title), summary: text(r.summary), date: NUMBER.test(r.preached_date ?? '') ? null : text(r.preached_date),
    location: text(r.preached_location), archived: r.archived ? 1 : 0, hash: text(r.file_hash),
    kept: tables.map((t) => t.get(r.id) ?? 0).join(),
  }]));
}

/**
 * Apply a plan (plan.js) in one transaction. Ids, edits, topics, analysis and
 * archived flags stay. A title, date or place that came from the old folders
 * or file names is saved as the user's own: the new path doesn't say it, so
 * the next analysis would lose it.
 */
function applyPlan(svc, plan, { now = new Date() } = {}) {
  const layout = validate({ version: 1, mode: 'managed' });
  const { placedColumns } = createPlacing(svc);
  const at = now.toISOString();
  svc.transaction(() => {
    const rows = new Map(svc.queryAll('SELECT * FROM sermons').map((r) => [r.id, r]));
    const edited = new Set(svc.queryAll('SELECT sermon_id, field FROM sermon_overrides').map((o) => `${o.sermon_id} ${o.field}`));
    // The search index is taken apart with the values it was made from
    for (const id of rows.keys()) svc.searchIndexRemove(id);
    for (const { id } of plan.leftSermons) svc.run('DELETE FROM sermons WHERE id = ?', [id]);

    // Out of each other's way first: a new path can be another's old one
    svc.run("UPDATE sermons SET filepath = '.moving/' || id");
    svc.run("UPDATE series SET folder_path = '.moving/' || folder_path");
    const seriesIds = new Map();
    for (const { folder, name, to } of plan.series) {
      if (!to) continue;
      const { id } = svc.queryOne('SELECT id FROM series WHERE folder_path = ?', [`.moving/${folder}`]);
      svc.run('UPDATE series SET name = ?, folder_path = ? WHERE id = ?', [name, to, id]);
      seriesIds.set(folder, id);
    }

    for (const { id, to, series } of plan.sermons) {
      const row = rows.get(id);
      const columns = placedColumns(row, to, series === null ? null : seriesIds.get(series), layout);
      update(svc, id, [...PLACE, ...VALUES], columns);
      const [, { preached_source: source }] = storedDocumentValues(row.title, row.preached_date, row.preached_location, row.additional_metadata);
      for (const field of FIELDS) {
        const shown = text(row[field]);
        if (shown === null || edited.has(`${id} ${field}`) || (field === 'preached_date' && NUMBER.test(shown))) continue;
        const from = source?.[field.replace('preached_', '')];
        if (from === 'filename' || from === 'folder' || text(columns[field]) !== shown) setOverride(svc, id, field, shown, at);
      }
    }
    svc.run("DELETE FROM series WHERE folder_path LIKE '.moving/%'");
    for (const id of seriesIds.values()) {
      const own = svc.queryAll('SELECT id, preached_date, preached_year, filename FROM v_sermons WHERE series_id = ?', [id]);
      for (const [sermon, order] of managedOrder(own.map((m) => [m.id, m.preached_date, m.preached_year, m.filename]))) {
        svc.run('UPDATE sermons SET series_order = ? WHERE id = ?', [order, sermon]);
      }
    }
    for (const { id } of plan.sermons) svc.searchIndexAdd(id);
    saveLayout(svc, layout);
  });
}

/**
 * What is wrong with the new library before it is used, [] when nothing is.
 * @param {*} svc the changed database, with the new folder as its root
 * @param {object} plan
 * @param {ReturnType<typeof details>} before from the old library's database
 */
async function check(svc, plan, before) {
  const problems = [];
  const root = svc.rootFolder;
  for (const { to, size } of plan.copies) {
    const stat = fs.statSync(path.join(root, to), { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size !== size) problems.push(`“${to}” isn’t there, or not all of it`);
  }

  const rows = svc.queryAll('SELECT id, filepath FROM sermons');
  const expected = before.size - plan.leftSermons.length;
  if (rows.length !== expected || rows.length !== plan.sermons.length) problems.push(`The library has ${rows.length} sermons, and should have ${expected}`);
  const after = details(svc);
  for (const [id, now] of after) {
    const was = before.get(id);
    const lost = was ? Object.keys(was).filter((key) => was[key] !== now[key] && !(key === 'title' && was.title === null)) : ['row'];
    if (lost.length) problems.push(`The ${lost.join(', ')} of sermon ${id} (${rows.find((r) => r.id === id).filepath}) changed`);
  }

  // Every sermon is what an index run finds at its place, and nothing else is
  const { documents, notIndexed } = await scan(root, validate({ version: 1, mode: 'managed' }));
  const read = new Map(documents.map((d) => [sameName(d.relative), d.relative]));
  const filed = plan.sermons.filter((s) => s.reason !== 'noYear');
  const at = new Map(rows.map((r) => [r.id, r.filepath]));
  for (const s of plan.sermons) if (at.get(s.id) !== s.to) problems.push(`“${s.to}” isn’t in the database`);
  for (const s of filed) if (!read.delete(sameName(s.to))) problems.push(`“${s.to}” wouldn’t be read as a sermon`);
  for (const extra of [...read.values(), ...notIndexed.map((e) => e.path)]) problems.push(`“${extra}” isn’t a sermon of the library`);

  if (svc.queryOne('PRAGMA quick_check(1)').quick_check !== 'ok') problems.push('The database is damaged');
  if (svc.queryAll('PRAGMA foreign_key_check').length) problems.push('The database has entries that belong to nothing');
  try {
    svc.run("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)");
  } catch (error) {
    problems.push(`The search index doesn’t match: ${error.message}`);
  }
  return problems;
}

module.exports = { applyPlan, check, details };
