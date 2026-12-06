'use strict';

// Locations (migration 7, src/main/db/queries/locations.js and
// src/main/db/location-writes.js) against the query fixture
// (tests/fixtures/make_query_db.py: OGBC, WBC, Rising Star, and sermon 3
// edited to "OGBC (online)"). Skipped when Python or better-sqlite3 (built
// for this Node) is unavailable.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ROOT, buildDatabase } = require('./helpers/python_db');
const { checkCountsMatchClicks } = require('./helpers/invariants');

const APP = path.join(ROOT, 'src/Application/App/electron');

let DatabaseService = null;
let Q = null;
let L = null;
let loadError = null;
try {
  require(path.join(APP, 'node_modules/better-sqlite3'))(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
  Q = require(path.join(APP, 'src/main/db/queries'));
  L = require(path.join(APP, 'src/main/db/queries/locations.js'));
} catch (error) {
  loadError = `better-sqlite3 unavailable under this Node: ${error.message.split('\n')[0]}`;
}

const built = DatabaseService
  ? buildDatabase([path.join(ROOT, 'tests/fixtures/make_query_db.py')])
  : { dbPath: null, reason: loadError, cleanup: () => {} };
const skip = built.reason || false;

let db = null;
test.before(async () => {
  if (skip) return;
  db = new DatabaseService(built.dbPath, '/library');
  const log = console.log;
  console.log = () => {};
  try {
    await db.open();
  } finally {
    console.log = log;
  }
});
test.after(() => {
  if (db) db.close();
  built.cleanup();
});

const W = () => Q.WRITE_HANDLERS;
const names = () => Q.listLocations(db).map((l) => [l.name, l.count]);
const vocabulary = () => Q.IPC_HANDLERS['locations:vocabulary'](db);
const reset = () => db.transaction(() => {
  db.run('DELETE FROM locations');
  db.run("DELETE FROM index_metadata WHERE key = 'location_merges_dismissed'");
});

test('suggested merges: initials, parentheticals, comma parts, "Baptist Church" as "BC"', { skip: !L && loadError }, () => {
  const total = (name, n) => ({ name, total: n });
  const got = L.suggestMerges([
    total('OGBC', 220), total('Oak Grove Baptist Church', 11), total('OGBC (online service)', 1),
    total('WBC', 12), total('Rising Star Baptist Church, Grapeland', 1), total('Rising Star BC, Joint Service with OGBC', 1),
    total('FBC Grapeland', 1), total('Flat Prairie Church', 1), total('Faith Bible Church', 1),
    total('First Baptist Church', 2), total('FBC', 3), total('Unknown', 1),
  ]);
  assert.deepEqual(got.map(({ into, names: n }) => [into, n]), [
    ['FBC', ['First Baptist Church']],
    ['OGBC', ['Oak Grove Baptist Church', 'OGBC (online service)']],
    ['Rising Star Baptist Church, Grapeland', ['Rising Star BC, Joint Service with OGBC']],
  ]);
  // Two names with the same initials are not one place ("Faith Bible Church" stays out of FBC)
  assert.ok(!got.some((s) => s.names.includes('Faith Bible Church') || s.into === 'Faith Bible Church'));
  // A dismissed set is left out, whatever the order and case
  const key = L.suggestionKey(['ogbc (online service)', 'oak grove baptist church', 'OGBC']);
  assert.equal(L.suggestMerges([total('OGBC', 2), total('Oak Grove Baptist Church', 1), total('OGBC (online service)', 1)], [key]).length, 0);
});

test('vocabulary: locations in use with counts and how they are written', { skip }, () => {
  reset();
  const v = vocabulary();
  const ogbc = v.locations.find((l) => l.name === 'OGBC');
  assert.equal(ogbc.count, 4); // sermon 3's edit says OGBC (online)
  assert.equal(ogbc.archivedCount, 1);
  assert.equal(ogbc.id, null);
  assert.deepEqual(v.suggestions.map((s) => [s.into, s.names]), [['OGBC', ['OGBC (online)']]]);
});

test('merge: sermons show under the merged name, counts agree with clicks, edits untouched', { skip }, () => {
  reset();
  W()['locations:merge'](db, ['OGBC (online)', 'WBC'], 'Oak Grove');
  assert.deepEqual(names(), [['OGBC', 4], ['Oak Grove', 2], ['Rising Star', 1]]);
  // Renaming the most used one into the merged name brings them together
  W()['locations:merge'](db, ['OGBC'], 'Oak Grove');
  assert.deepEqual(names(), [['Oak Grove', 6], ['Rising Star', 1]]);
  const v = vocabulary();
  const merged = v.locations.find((l) => l.name === 'Oak Grove');
  assert.deepEqual(merged.aliases.sort(), ['OGBC', 'OGBC (online)', 'WBC']);
  assert.deepEqual(merged.variants.map((x) => x.name), ['OGBC', 'OGBC (online)', 'WBC']);
  // The sermon's own edit is kept as written
  const detail = Q.getSermonDetail(db, 3);
  assert.equal(detail.preachedLocation, 'Oak Grove');
  assert.equal(detail.preachedLocationWritten, 'OGBC (online)');
  assert.deepEqual(detail.editedFields, ['preached_location']);
  assert.equal(Q.listSermons(db, { filters: { location: 'Oak Grove' } }).length, 6);
  assert.equal(Q.listSermons(db, { filters: { location: 'OGBC' } }).length, 0);
  const { mismatches } = checkCountsMatchClicks(Q, db);
  assert.deepEqual(mismatches, []);
});

test('merge into a name that was an alias makes it the location; separate undoes one alias', { skip }, () => {
  reset();
  W()['locations:merge'](db, ['WBC'], 'OGBC');
  // "WBC" is now an alias of OGBC; merging OGBC into WBC turns it around
  W()['locations:merge'](db, ['OGBC'], 'WBC');
  assert.deepEqual(names()[0], ['WBC', 5]);
  assert.deepEqual(vocabulary().locations[0].aliases, ['OGBC']);
  W()['locations:separate'](db, 'OGBC');
  assert.deepEqual(names().filter(([n]) => n === 'OGBC' || n === 'WBC'), [['OGBC', 4], ['WBC', 1]]);
  // WBC had no other alias: its location row is gone too
  assert.equal(db.queryOne('SELECT COUNT(*) AS n FROM locations').n, 0);
  assert.throws(() => W()['locations:separate'](db, 'OGBC'), /isn’t merged/);
});

test('rename: only the case changes; names are cleaned; bad input refused', { skip }, () => {
  reset();
  W()['locations:merge'](db, ['  Rising Star '], 'rising star');
  assert.ok(names().some(([n]) => n === 'rising star'));
  assert.deepEqual(db.queryAll('SELECT alias FROM location_aliases'), []);
  assert.throws(() => W()['locations:merge'](db, [], 'X'), /Choose/);
  assert.throws(() => W()['locations:merge'](db, ['OGBC'], '   '), /required/);
  assert.throws(() => W()['locations:merge'](db, ['OGBC'], 'x'.repeat(121)), /too long/);
});

test('merge: a name is matched as sermons write it (inner spaces kept), not cleaned', { skip }, () => {
  reset();
  db.run("UPDATE sermons SET preached_location = 'Rising  Star' WHERE preached_location = 'Rising Star'");
  try {
    assert.ok(names().some(([n]) => n === 'Rising  Star'));
    W()['locations:merge'](db, ['Rising  Star '], 'OGBC');
    assert.deepEqual(names().filter(([n]) => n.startsWith('Rising')), []);
    assert.deepEqual(db.queryAll('SELECT alias FROM location_aliases').map((r) => r.alias), ['Rising  Star']);
  } finally {
    db.run("UPDATE sermons SET preached_location = 'Rising Star' WHERE preached_location = 'Rising  Star'");
  }
});

test('merge into another location’s alias merges into that location', { skip }, () => {
  reset();
  W()['locations:merge'](db, ['WBC'], 'OGBC');
  const result = W()['locations:merge'](db, ['Rising Star'], 'wbc');
  assert.deepEqual(result, { into: 'OGBC' });
  assert.deepEqual(names().filter(([n]) => n !== 'OGBC (online)'), [['OGBC', 6]]);
  assert.deepEqual(vocabulary().locations[0].aliases.sort(), ['Rising Star', 'WBC']);
});

test('separate keeps a location that sermons write in another case; one no sermon uses stays listed', { skip }, () => {
  reset();
  W()['locations:merge'](db, ['WBC'], 'RISING STAR');
  W()['locations:separate'](db, 'WBC');
  // "Rising Star" still shows under the location's spelling
  assert.ok(names().some(([n, c]) => n === 'RISING STAR' && c === 1));
  W()['locations:merge'](db, ['Nowhere Chapel'], 'Ghost Church');
  const ghost = vocabulary().locations.find((l) => l.name === 'Ghost Church');
  assert.deepEqual([ghost.count, ghost.aliases], [0, ['Nowhere Chapel']]);
  assert.ok(!vocabulary().suggestions.some((x) => x.into === 'Ghost Church' || x.names.includes('Ghost Church')));
  W()['locations:separate'](db, 'Nowhere Chapel');
  assert.ok(!vocabulary().locations.some((l) => l.name === 'Ghost Church'));
  reset();
});

test('dismiss: the suggestion is hidden until the set of names changes', { skip }, () => {
  reset();
  assert.equal(vocabulary().suggestions.length, 1);
  W()['locations:dismiss'](db, ['OGBC', 'OGBC (online)']);
  assert.equal(vocabulary().suggestions.length, 0);
  assert.throws(() => W()['locations:dismiss'](db, ['OGBC']), /Invalid/);
  reset();
});

test('DatabaseService.inspect: a library database, read-only; anything else refused', { skip }, () => {
  const info = DatabaseService.inspect(built.dbPath);
  assert.equal(info.valid, true);
  assert.equal(info.schemaVersion, DatabaseService.REQUIRED_SCHEMA_VERSION);
  assert.equal(info.needsUpgrade, false);
  assert.equal(info.sermons, 10);
  const os = require('node:os');
  const fs = require('node:fs');
  const junk = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-inspect-')), 'x.db');
  fs.writeFileSync(junk, 'not sqlite at all, just text that is long enough to have a header');
  assert.equal(DatabaseService.inspect(junk).valid, false);
  fs.rmSync(path.dirname(junk), { recursive: true, force: true });
});
