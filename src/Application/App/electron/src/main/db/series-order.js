'use strict';

/**
 * A managed library's series are in date order (library-layout.js
 * managedOrder), so an edited date can move a sermon within its series. The
 * indexer puts every series in order at the end of a run; this does it for
 * one series right after an edit.
 */

const fs = require('node:fs');
const path = require('node:path');
const { managedOrder, resolveStored, sermonInFolder } = require('../library-layout');
const { isDocumentName } = require('../sermon-files');
const { getStoredLayout } = require('./layout-store');

/** The library's layout when it is managed, else null. */
function managedLayout(svc) {
  try {
    const { layout } = getStoredLayout(svc);
    return layout.mode === 'managed' ? layout : null;
  } catch {
    return null; // a layout this app can't read: nothing to put in order
  }
}

/**
 * Whether an index run reads a series' document: it is there, where the
 * structure has a sermon, and in a folder of its own it is that folder's
 * sermon. No for a folder that can't be read.
 */
function isRead(svc, layout, stored) {
  const document = svc.resolveDocumentPath(stored);
  const { indexed, series } = resolveStored(stored, layout);
  if (!document || !indexed || !fs.existsSync(document)) return false;
  if (series && path.posix.dirname(stored) === series.folder) return true;
  const folder = path.dirname(document);
  try {
    // (a synced folder can list a name with its accents stored another way)
    const sermon = sermonInFolder(path.basename(folder), fs.readdirSync(folder).filter(isDocumentName));
    return sermon?.normalize('NFC') === path.basename(document).normalize('NFC');
  } catch {
    return false;
  }
}

/**
 * Put the series a sermon is in back in order. Sermons whose document is
 * gone, in the inbox or replaced keep their place and don't affect the rest,
 * as in an index run. Does nothing for another layout or a sermon in no
 * series. Reads folders, so call it outside a transaction.
 * @param {*} svc DatabaseService
 * @param {number} sermonId
 */
function orderSeriesOf(svc, sermonId) {
  const sermon = svc.queryOne('SELECT series_id FROM sermons WHERE id = ?', [sermonId]);
  const layout = sermon && sermon.series_id !== null ? managedLayout(svc) : null;
  if (!layout) return;
  const members = svc.queryAll(`
    SELECT id, preached_date, preached_year, filename, filepath, series_order
    FROM v_sermons WHERE series_id = ?`, [sermon.series_id]).filter((m) => isRead(svc, layout, m.filepath));
  const order = managedOrder(members.map((m) => [m.id, m.preached_date, m.preached_year, m.filename]));
  const moved = members.filter((m) => m.series_order !== order.get(m.id));
  if (!moved.length) return;
  svc.transaction(() => {
    for (const m of moved) svc.run('UPDATE sermons SET series_order = ? WHERE id = ?', [order.get(m.id), m.id]);
  });
}

module.exports = { orderSeriesOf };
