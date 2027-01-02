'use strict';

// src/main/library/inbox.js: what waits in the inbox, what is suggested for
// it, filing it, and taking that back; then the indexer on what was filed.
// The library is a real one, made by the indexer, with real Word documents.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { APP, S, paragraphs, skip, library } = require('./helpers/managed_library.js');
const { findPython } = require('./helpers/python_db.js');

const request = (id, changes = {}) => ({ id, title: 'Grace', date: '2025-03-09', location: 'OGBC', series: null, part: null, ...changes });
const EPHESIANS = {
  '2024/Series/Ephesians/Part 1 - Chosen.docx': 'plain', '2024/Series/Ephesians/Part 2 - Alive.docx': 'footer',
};

// ------------------------------------------------------------ suggestions

test('a file name gives a title and a date with a year', { skip }, () => {
  const read = (name, order = 'MDY') => {
    const { title, date } = S.fromFileName(name, order);
    return [title, date];
  };
  assert.deepEqual(read('A Holy Temple.docx'), ['A Holy Temple', null]);
  assert.deepEqual(read('2025-03-09 Grace.docx'), ['Grace', '2025-03-09']);
  assert.deepEqual(read('Grace - March 9, 2025.docx'), ['Grace', '2025-03-09']);
  assert.deepEqual(read('Grace 3-4-25.docx'), ['Grace', '2025-03-04']);
  assert.deepEqual(read('Grace 3-4-25.docx', 'DMY'), ['Grace', '2025-04-03']);
  assert.deepEqual(read('Grace 25-12-2025.docx'), ['Grace', '2025-12-25']); // no 25th month
  assert.deepEqual(read('Grace March 9.docx'), ['Grace March 9', null]); // of which year?
});

test('a date in the text only when there is one it can be', { skip }, () => {
  const date = (footer, body = []) => S.dateFromText({ footer, body }, 'MDY');
  assert.equal(date(['OGBC 3/9/2025']), '2025-03-09');
  assert.equal(date(['3/9/2025', 'March 9, 2025']), '2025-03-09');
  assert.equal(date(['3/9/2025; 5/4/2025'], ['June 1, 2025']), null);
  assert.equal(date([], ['Hope', 'June 1, 2025']), '2025-06-01');
  assert.equal(date([], ['Psalm 23.1.16']), null); // two-digit years aren't clearly a date
  assert.equal(date([], [`${'long '.repeat(40)} June 1, 2025`]), null);
  assert.equal(S.dateFromText(null, 'MDY'), null);
});

test('text Word fills in by itself isn’t read', { skip }, () => {
  const run = (inner) => `<w:r>${inner}</w:r>`;
  const field = (code, result) => run('<w:fldChar w:fldCharType="begin"/>') + run(`<w:instrText xml:space="preserve"> ${code} </w:instrText>`)
    + run('<w:fldChar w:fldCharType="separate"/>') + run(`<w:t>${result}</w:t>`) + run('<w:fldChar w:fldCharType="end"/>');
  assert.deepEqual(paragraphs(`<w:p>${run('<w:t>Page </w:t>')}${field('PAGE', '3')}${field('DATE \\@ "M/d/yyyy"', '3/9/2025')}${run('<w:t xml:space="preserve"> A &amp; B&#8217;s</w:t>')}</w:p>
    <w:p><w:fldSimple w:instr=" SAVEDATE "><w:r><w:t>4/1/2025</w:t></w:r></w:fldSimple></w:p>`), ['Page 3 A & B’s']);
});

test('the series a name says it is in', { skip }, () => {
  const series = [{ id: 1, name: 'Easter' }, { id: 2, name: 'Easter' }, { id: 3, name: 'Easter Hope' }, { id: 4, name: 'Ephesians' }];
  const match = (...names) => S.matchSeries(names, series)?.id ?? null;
  assert.equal(match('ephesians'), 4);
  assert.equal(match('Ephesians Part 5'), 4);
  assert.equal(match('notes', 'Ephesians - Armor'), 4);
  assert.equal(match('Easter 3'), 1); // the newest of two
  assert.equal(match('Easter Hope'), 3);
  assert.equal(match('Easter Sunday'), null);
  assert.equal(match('A walk through Ephesians'), null);
});

test('how a series numbers its files', { skip }, () => {
  const next = (...names) => {
    const n = S.numberingOf(names.map((name) => `${name}.docx`));
    return n && n.name(n.next, 'Hope');
  };
  assert.equal(next('Part 1 - A', 'Part 22 - B'), 'Part 23 - Hope');
  assert.equal(next('01_A', '02_B'), '03_Hope');
  assert.equal(next('1. A', '2. B', 'Extra'), '3. Hope');
  assert.equal(next('Week 1', 'Week 2'), 'Week 3 - Hope');
  assert.equal(next('A', 'B'), null);
  assert.equal(next('Part 1 - A', 'B', 'C'), null);
  assert.equal(next('1 Corinthians', '2025-03-04 A', '1-2 Kings'), null);
  assert.equal(next(), null);
});

// ------------------------------------------------------------ the list

test('the inbox: one entry for each loose file and folder, with what is wrong with it', { skip }, async (t) => {
  const lib = await library(t, {
    'Inbox/B.docx': 'plain', 'Inbox/a.docx': 'plain', 'Inbox/Notes.pdf': null,
    'Inbox/Pardon/Pardon.docx': 'plain', 'Inbox/Pardon/Outline.docx': 'plain', 'Inbox/Pardon/pics/one.png': null,
    'Inbox/Two/x.docx': 'plain', 'Inbox/Two/y.docx': 'plain',
    'Inbox/Pictures/one.png': null, 'Inbox/Cloud/x.docx': 'plain', 'Inbox/Cloud/.Slides.pptx.icloud': null,
    'Inbox/Open.docx': 'plain', 'Inbox/~$Open.docx': null, 'Inbox/.DS_Store': null, 'Inbox/Hidden/.DS_Store': null,
    '2025/Filed.docx': 'plain',
  });
  fs.writeFileSync(lib.at('Inbox/Empty.docx'), '');
  fs.mkdirSync(lib.at('Inbox/Nothing'));
  const { available, entries } = await lib.inbox.list();
  assert.equal(available, true);
  const by = Object.fromEntries(entries.map((e) => [e.name, e]));
  assert.deepEqual(entries.map((e) => e.name), ['a.docx', 'B.docx', 'Cloud', 'Empty.docx', 'Notes.pdf', 'Open.docx', 'Pardon', 'Pictures', 'Two']);
  assert.deepEqual(Object.fromEntries(entries.filter((e) => e.problem).map((e) => [e.name, e.problem])),
    { Cloud: 'syncing', 'Empty.docx': 'syncing', 'Notes.pdf': 'not-a-sermon', 'Open.docx': 'open', Pictures: 'no-document' });
  assert.deepEqual([by.Pardon.sermon, by.Pardon.files], ['Pardon.docx', ['Outline.docx', 'Pardon.docx', 'pics/one.png']]);
  assert.deepEqual([by.Two.sermon, by.Two.documents], [null, ['x.docx', 'y.docx']]);
  await assert.rejects(lib.inbox.file(request('Inbox/Cloud')), /syncing/);
  await assert.rejects(lib.inbox.file(request('Inbox/Two')), /Choose which document/);
  await assert.rejects(lib.inbox.file(request('Inbox/Pictures')), /no sermon document/);
  await assert.rejects(lib.inbox.file(request('Inbox/Open.docx')), /open in another program/);
  for (const id of ['2025/Filed.docx', 'Inbox/../2025/Filed.docx', 'Inbox', undefined]) {
    await assert.rejects(lib.inbox.file(request(id)), /isn’t in the Inbox/);
  }
  await assert.rejects(lib.inbox.file(request('Inbox/Two', { document: '../a.docx' })), /isn’t in the Inbox/);
});

test('a library in another layout has no inbox', { skip }, async (t) => {
  const lib = await library(t, { 'Inbox/A.docx': 'plain' });
  lib.svc.run("UPDATE index_metadata SET value = '{\"version\":1,\"mode\":\"markers\"}' WHERE key = 'library_layout'");
  assert.deepEqual(await lib.inbox.list(), { available: false, entries: [], aside: false });
  await assert.rejects(lib.inbox.file(request('Inbox/A.docx')), /new structure/);
  assert.ok(lib.tree().includes('Inbox/A.docx'));
});

test('the form is filled in from the name, the text and the library', { skip }, async (t) => {
  const lib = await library(t, {
    ...EPHESIANS, 'Inbox/Armor.docx': 'footer', 'Inbox/Hope.docx': 'heading', 'Inbox/Twice.docx': 'twice',
    'Inbox/Ephesians/Armor 2025-05-04.docx': 'footer', 'Inbox/2025-06-01.docx': 'plain',
  }, { index: true });
  assert.deepEqual((await lib.inbox.suggest('Inbox/Armor.docx')).location, null);
  const [first, second] = lib.svc.queryAll('SELECT id FROM sermons ORDER BY filepath').map((r) => r.id);
  lib.svc.updateSermon(first, { preached_location: 'Newer', preached_date: '2024-06-02' });
  lib.svc.updateSermon(second, { preached_location: 'Older', preached_date: '2024-05-26' });

  const armor = await lib.inbox.suggest('Inbox/Armor.docx');
  assert.deepEqual([armor.title, armor.date, armor.location, armor.seriesId, armor.known], ['Armor', '2025-03-09', 'Newer', null, false]);
  assert.deepEqual(armor.series, [{ id: lib.seriesId('Ephesians'), name: 'Ephesians', year: 2024, numbered: true, nextPart: 3 }]);
  assert.equal((await lib.inbox.suggest('Inbox/Hope.docx')).date, '2025-04-06');
  assert.equal((await lib.inbox.suggest('Inbox/Twice.docx')).date, null);
  assert.equal((await lib.inbox.suggest('Inbox/2025-06-01.docx')).title, '');
  // The file name's date comes before the footer's, and the folder names the series
  const inSeries = await lib.inbox.suggest('Inbox/Ephesians');
  assert.deepEqual([inSeries.title, inSeries.date, inSeries.seriesId], ['Armor', '2025-05-04', lib.seriesId('Ephesians')]);
});

// ------------------------------------------------------------ filing and undo

const CASES = {
  standalone: {
    files: { 'Inbox/draft.docx': 'plain' }, id: 'Inbox/draft.docx', filed: '2025/Grace.docx',
  },
  'with extras': {
    files: { 'Inbox/new/draft.docx': 'plain', 'Inbox/new/Slides.pptx': null, 'Inbox/new/pics/one.png': null }, id: 'Inbox/new', empty: 'Inbox/new/nothing',
    filed: '2025/Grace/Grace.docx', also: ['2025/Grace/Slides.pptx', '2025/Grace/pics/one.png'],
  },
  'an existing series, numbered': {
    files: { ...EPHESIANS, 'Inbox/draft.docx': 'plain' }, id: 'Inbox/draft.docx', series: 'Ephesians', part: 3,
    filed: '2024/Series/Ephesians/Part 3 - Grace.docx', order: 3,
  },
  'a new series': {
    files: { 'Inbox/draft.docx': 'plain' }, id: 'Inbox/draft.docx', newSeries: 'Who Is He?',
    filed: '2025/Series/Who Is He/Grace.docx', order: 1,
  },
  'a new series, with extras': {
    files: { 'Inbox/new/draft.docx': 'plain', 'Inbox/new/Slides.pptx': null }, id: 'Inbox/new', newSeries: 'Hope',
    filed: '2025/Series/Hope/Grace/Grace.docx', also: ['2025/Series/Hope/Grace/Slides.pptx'], order: 1,
  },
};

for (const [name, c] of Object.entries(CASES)) {
  test(`filing and undoing: ${name}`, { skip }, async (t) => {
    const lib = await library(t, c.files, { index: true });
    if (c.empty) fs.mkdirSync(lib.at(c.empty));
    const before = { tree: lib.tree(), rows: lib.dump() };
    const series = c.series ? { id: lib.seriesId(c.series) } : c.newSeries ? { name: c.newSeries } : null;
    const asked = request(c.id, { series, part: c.part ?? null });

    const where = await lib.inbox.destination(asked);
    assert.deepEqual([where.document, where.extras, where.renamed], [c.filed, c.also?.length ?? 0, false]);
    assert.deepEqual({ tree: lib.tree(), rows: lib.dump() }, before);

    const filed = await lib.inbox.file(asked);
    assert.equal(filed.document, c.filed);
    const files = lib.tree();
    assert.deepEqual(files.filter((f) => f.startsWith('Inbox')), ['Inbox/']);
    for (const file of [c.filed, ...(c.also ?? [])]) assert.ok(files.includes(file), file);
    const row = lib.shown(filed.sermonId);
    assert.deepEqual([row.filepath, row.title, row.preached_date, row.preached_location, row.file_hash, row.series_order],
      [c.filed, 'Grace', '2025-03-09', 'OGBC', '', c.order ?? null]);
    assert.equal(row.folder_path, c.order ? path.posix.dirname(c.also ? path.posix.dirname(c.filed) : c.filed) : null);
    assert.equal(lib.svc.queryAll("SELECT rowid FROM sermons_fts WHERE sermons_fts MATCH 'title:grace'").length, 1);
    lib.checkSearch();

    await lib.inbox.undo(filed.undoId);
    assert.deepEqual({ tree: lib.tree(), rows: lib.dump() }, before);
    lib.checkSearch();
    await assert.rejects(lib.inbox.undo(filed.undoId), /can’t be undone/);
  });
}

test('what was filed is what the indexer reads, and what was confirmed stays', { skip }, async (t) => {
  const lib = await library(t, { 'Inbox/draft.docx': 'footer', 'Inbox/other.docx': 'plain' });
  const { sermonId, document } = await lib.inbox.file(request('Inbox/draft.docx', { series: { name: 'Hope' }, location: '' }));
  const events = lib.run({ onlyDocuments: [document] });
  assert.deepEqual(events.find((e) => e.type === 'summary').data.updated, 1);
  const row = lib.shown(sermonId);
  assert.deepEqual([row.title, row.preached_date, row.preached_location, row.series, row.series_order, row.file_hash],
    ['Grace', '2025-03-09', null, 'Hope', 1, '']);
  assert.match(lib.svc.queryOne('SELECT body FROM sermon_text WHERE sermon_id = ?', [sermonId]).body, /Armor of God/);
  // A location left empty is Claude's to fill in; the title and date aren't
  lib.svc.run("UPDATE sermons SET title = 'Claude', preached_date = '1999-01-01', preached_location = 'Claude' WHERE id = ?", [sermonId]);
  const later = lib.shown(sermonId);
  assert.deepEqual([later.title, later.preached_date, later.preached_location], ['Grace', '2025-03-09', 'Claude']);
});

test('a sermon that was in the library before keeps its row, whether or not a run has seen it move', { skip }, async (t) => {
  for (const seen of [true, false]) {
    const lib = await library(t, { '2024/Grace.docx': 'footer' }, { index: true });
    const id = lib.svc.queryOne('SELECT id FROM sermons').id;
    const hash = require('node:crypto').createHash('md5').update(fs.readFileSync(lib.at('2024/Grace.docx'))).digest('hex');
    lib.svc.searchIndexRemove(id);
    lib.svc.run("UPDATE sermons SET file_hash = ?, summary = 'Read by Claude' WHERE id = ?", [hash, id]);
    lib.svc.searchIndexAdd(id);
    lib.svc.updateSermon(id, { preached_location: 'Mine' });
    fs.renameSync(lib.at('2024/Grace.docx'), lib.at('Inbox/Grace.docx'));
    if (seen) lib.run();
    const before = { tree: lib.tree(), rows: lib.dump() };

    const suggestion = await lib.inbox.suggest('Inbox/Grace.docx');
    assert.deepEqual([suggestion.known, suggestion.title, suggestion.location], [true, 'Grace', 'Mine']);
    // Back to the very path it had
    const filed = await lib.inbox.file(request('Inbox/Grace.docx', { date: '2024-03-10', location: '' }));
    assert.deepEqual([filed.sermonId, filed.document], [id, '2024/Grace.docx']);
    const row = lib.shown(id);
    assert.deepEqual([row.summary, row.file_hash, row.preached_location, row.preached_date], ['Read by Claude', hash, null, '2024-03-10']);
    lib.checkSearch();

    await lib.inbox.undo(filed.undoId);
    assert.deepEqual({ tree: lib.tree(), rows: lib.dump() }, before);
    lib.checkSearch();
  }
});

test('a refused filing changes nothing', { skip }, async (t) => {
  const lib = await library(t, { ...EPHESIANS, 'Inbox/draft.docx': 'plain' }, { index: true });
  const before = { tree: lib.tree(), rows: lib.dump() };
  const refused = async (changes, why) => {
    await assert.rejects(lib.inbox.destination(request('Inbox/draft.docx', changes)), why);
    await assert.rejects(lib.inbox.file(request('Inbox/draft.docx', changes)), why);
  };
  await refused({ title: ' ' }, /needs a title/);
  await refused({ title: '???' }, /title has nothing/);
  await refused({ date: '' }, /Enter the date/);
  await refused({ date: '2025-02-30' }, /isn’t a date/);
  await refused({ date: '0205-02-03' }, /isn’t a date/);
  await refused({ series: { id: 99 } }, /Choose a series/);
  await refused({ series: { name: '' } }, /Name the new series/);
  await refused({ series: { name: 'ephesians' }, date: '2024-12-01' }, /already has a series called Ephesians/);
  await refused({ series: { id: lib.seriesId('Ephesians') }, part: 0 }, /part number/);
  const release = lib.lock.acquire('indexer');
  await assert.rejects(lib.inbox.file(request('Inbox/draft.docx')), /indexer is running/);
  release();
  assert.deepEqual({ tree: lib.tree(), rows: lib.dump() }, before);
});

test('names that are taken, on disk or by a sermon whose document is gone', { skip }, async (t) => {
  const lib = await library(t, { '2025/Grace.docx': 'plain', '2025/Hope.docx': 'footer', 'Inbox/a.docx': 'heading' }, { index: true });
  fs.rmSync(lib.at('2025/Hope.docx'));
  assert.deepEqual(await lib.inbox.destination(request('Inbox/a.docx')), { document: '2025/Grace (2).docx', extras: 0, renamed: true, numbered: false });
  const filed = await lib.inbox.file(request('Inbox/a.docx', { title: 'hope' }));
  assert.equal(filed.document, '2025/hope (2).docx');
  assert.equal(lib.shown(filed.sermonId).title, 'hope');
});

test('a second sermon in the folder isn’t filed as an extra', { skip }, async (t) => {
  const lib = await library(t, { '2025/A.docx': 'plain', 'Inbox/new/b.docx': 'footer' }, { index: true });
  fs.renameSync(lib.at('2025/A.docx'), lib.at('Inbox/new/a.docx'));
  lib.svc.run("UPDATE sermons SET filepath = 'Inbox/new/a.docx'");
  await assert.rejects(lib.inbox.file(request('Inbox/new', { document: 'b.docx' })), /“a.docx” is a sermon in your library too/);
});

test('undo leaves what has changed since: more in the series, or the sermon gone', { skip }, async (t) => {
  const lib = await library(t, { 'Inbox/a.docx': 'plain', 'Inbox/b.docx': 'heading' });
  const a = await lib.inbox.file(request('Inbox/a.docx', { series: { name: 'Hope' } }));
  const hope = lib.shown(a.sermonId).series_id;
  const b = await lib.inbox.file(request('Inbox/b.docx', { title: 'Sooner', date: '2025-03-02', series: { id: hope } }));
  assert.deepEqual([a, b].map((s) => lib.shown(s.sermonId).series_order), [2, 1]);
  await lib.inbox.undo(b.undoId);
  assert.equal(lib.shown(a.sermonId).series_order, 1);
  const again = await lib.inbox.file(request('Inbox/b.docx', { title: 'Sooner', series: { id: hope } }));
  await lib.inbox.undo(a.undoId);
  assert.equal(lib.shown(again.sermonId).series, 'Hope');
  lib.svc.deleteSermon(again.sermonId);
  await assert.rejects(lib.inbox.undo(again.undoId), /can’t be undone/);
  assert.ok(lib.tree().includes('2025/Series/Hope/Sooner.docx'));
});

test('undo keeps an analysis that came in meanwhile', { skip }, async (t) => {
  const lib = await library(t, { 'Inbox/a.docx': 'plain' });
  lib.svc.run("INSERT INTO sermons (filename, filepath, file_hash, title) VALUES ('a.docx', 'Inbox/a.docx', '', 'a')");
  lib.svc.searchIndexAdd(1);
  const filed = await lib.inbox.file(request('Inbox/a.docx'));
  lib.svc.searchIndexRemove(filed.sermonId);
  lib.svc.run("UPDATE sermons SET file_hash = 'x', title = 'Claude' WHERE id = ?", [filed.sermonId]);
  lib.svc.searchIndexAdd(filed.sermonId);
  await lib.inbox.undo(filed.undoId);
  const row = lib.shown(filed.sermonId);
  assert.deepEqual([row.filepath, row.title, row.file_hash, row.edited_fields], ['Inbox/a.docx', 'Claude', 'x', null]);
  lib.checkSearch();
});

test('an archived sermon that is filed again is back in the library, and undo archives it again', { skip }, async (t) => {
  const lib = await library(t, { '2025/Hope.docx': 'plain' }, { index: true });
  lib.svc.run("UPDATE sermons SET archived = 1");
  fs.renameSync(lib.at('2025/Hope.docx'), lib.at('Inbox/Hope.docx'));
  lib.run();
  const [{ id }] = lib.svc.queryAll('SELECT id FROM sermons');
  lib.svc.searchIndexRemove(id);
  lib.svc.run("UPDATE sermons SET filepath = 'Inbox/Hope.docx' WHERE id = ?", [id]);
  lib.svc.searchIndexAdd(id);
  const suggestion = await lib.inbox.suggest('Inbox/Hope.docx');
  assert.deepEqual([suggestion.known, suggestion.archived], [true, true]);
  const filed = await lib.inbox.file(request('Inbox/Hope.docx'));
  assert.deepEqual([filed.sermonId, lib.shown(id).archived], [id, 0]);
  await lib.inbox.undo(filed.undoId);
  assert.equal(lib.shown(id).archived, 1);
  lib.checkSearch();
});

test('a sermon filed again into its own series keeps its number', { skip }, async (t) => {
  const lib = await library(t, EPHESIANS, { index: true });
  const { id } = lib.svc.queryOne("SELECT id FROM sermons WHERE filename LIKE 'Part 2%'");
  fs.renameSync(lib.at('2024/Series/Ephesians/Part 2 - Alive.docx'), lib.at('Inbox/Part 2 - Alive.docx'));
  lib.svc.searchIndexRemove(id);
  lib.svc.run("UPDATE sermons SET filepath = 'Inbox/Part 2 - Alive.docx' WHERE id = ?", [id]);
  lib.svc.searchIndexAdd(id);
  const { seriesId, series } = await lib.inbox.suggest('Inbox/Part 2 - Alive.docx');
  assert.deepEqual([seriesId, series[0].nextPart], [lib.seriesId('Ephesians'), 2]);
  const where = await lib.inbox.destination(request('Inbox/Part 2 - Alive.docx', { series: { id: seriesId }, part: 2 }));
  assert.deepEqual([where.document, where.numbered], ['2024/Series/Ephesians/Part 2 - Grace.docx', true]);
  const titled = await lib.inbox.destination(request('Inbox/Part 2 - Alive.docx', { title: '2. Alive', series: { id: seriesId }, part: 2 }));
  assert.equal(titled.numbered, false);
});

test('a document counts whatever the case of its extension', { skip }, async (t) => {
  const lib = await library(t, { 'Inbox/Hope/Hope.DOCX': 'footer', 'Inbox/Hope/handout.docx': 'plain', 'Inbox/LOUD.DOCX': 'footer' });
  const { entries } = await lib.inbox.list();
  assert.deepEqual(entries.map((e) => [e.name, e.sermon, e.documents.length, e.problem]), [['Hope', 'Hope.DOCX', 2, null], ['LOUD.DOCX', 'LOUD.DOCX', 1, null]]);
  const suggestion = await lib.inbox.suggest('Inbox/LOUD.DOCX');
  assert.deepEqual([suggestion.title, suggestion.date], ['LOUD', '2025-03-09']);
  assert.equal((await lib.inbox.file(request('Inbox/Hope', { title: 'Hope' }))).document, '2025/Hope/Hope.docx');
  assert.ok(lib.tree().includes('2025/Hope/handout.docx'));
});

test('a sermon is recognised though another file in its folder is only in the cloud', { skip }, async (t) => {
  const lib = await library(t, { '2025/Hope.docx': 'plain' }, { index: true });
  const { id } = lib.svc.queryOne('SELECT id FROM sermons');
  lib.svc.run('UPDATE sermons SET file_hash = ? WHERE id = ?', [crypto.createHash('md5').update(fs.readFileSync(lib.at('2025/Hope.docx'))).digest('hex'), id]);
  fs.mkdirSync(lib.at('Inbox/Hope'));
  fs.renameSync(lib.at('2025/Hope.docx'), lib.at('Inbox/Hope/Hope.docx'));
  fs.writeFileSync(lib.at('Inbox/Hope/Slides.pptx'), '');
  const lstat = fs.promises.lstat;
  t.mock.method(fs.promises, 'lstat', async (file) => (file.endsWith('Slides.pptx') ? { size: 100000, blocks: 0 } : lstat(file)));
  assert.equal((await lib.inbox.suggest('Inbox/Hope')).known, true);
});

const noPermissions = process.platform === 'win32' || process.getuid?.() === 0;
test('a folder that can’t be read doesn’t hide the others', { skip: skip || noPermissions }, async (t) => {
  const lib = await library(t, { 'Inbox/A.docx': 'plain', 'Inbox/Locked/B.docx': 'plain' });
  fs.chmodSync(lib.at('Inbox/Locked'), 0);
  t.mock.method(console, 'error', () => {});
  try {
    const { entries } = await lib.inbox.list();
    assert.deepEqual(entries.map((e) => [e.name, e.problem]), [['A.docx', null], ['Locked', 'unreadable']]);
  } finally {
    fs.chmodSync(lib.at('Inbox/Locked'), 0o755);
  }
});

const editFields = (lib, id) => {
  lib.svc.updateSermon(id, { title: 'My title' });
  return lib.shown(id);
};

test('a sermon that was never analysed is known again when it is moved to the inbox by hand', { skip }, async (t) => {
  const lib = await library(t, { 'Inbox/a.docx': 'plain', '2025/Hope.docx': 'footer' }, { index: true });
  // One a run has read, and one that was only just filed
  const filed = await lib.inbox.file(request('Inbox/a.docx'));
  for (const [from, name] of [['2025/Hope.docx', 'x.docx'], [filed.document, 'y.docx']]) {
    const { id } = lib.svc.queryOne('SELECT id FROM sermons WHERE filepath = ?', [from]);
    editFields(lib, id);
    fs.renameSync(lib.at(from), lib.at(`Inbox/${name}`));
    const suggestion = await lib.inbox.suggest(`Inbox/${name}`);
    assert.deepEqual([suggestion.known, suggestion.title, suggestion.editedFrom], [true, 'My title', null]);
    assert.equal((await lib.inbox.file(request(`Inbox/${name}`, { title: name }))).sermonId, id);
  }
  lib.checkSearch();
});

test('one that was edited too is known by its text, and says so', { skip }, async (t) => {
  const lib = await library(t, { '2025/Hope.docx': 'long', '2025/Other.docx': 'plain' }, { index: true });
  const { id } = lib.svc.queryOne("SELECT id FROM sermons WHERE filename = 'Hope.docx'");
  fs.unlinkSync(lib.at('2025/Other.docx'));
  lib.put('Inbox/New name.docx', 'longEdited');
  // The original is still there: a copy is a new sermon
  assert.equal((await lib.inbox.suggest('Inbox/New name.docx')).known, false);
  fs.unlinkSync(lib.at('2025/Hope.docx'));
  const suggestion = await lib.inbox.suggest('Inbox/New name.docx');
  assert.deepEqual([suggestion.known, suggestion.editedFrom], [true, { title: 'Hope', document: '2025/Hope.docx' }]);
  assert.equal((await lib.inbox.file(request('Inbox/New name.docx'))).sermonId, id);
});

test('of two sermons with the same contents, the one with the name is meant', { skip }, async (t) => {
  const lib = await library(t, { '2025/A.docx': 'plain', '2025/B.docx': 'plain' }, { index: true });
  const id = (name) => lib.svc.queryOne('SELECT id FROM sermons WHERE filename = ?', [name]).id;
  const [a, b] = [id('A.docx'), id('B.docx')];
  for (const name of ['A.docx', 'B.docx']) fs.renameSync(lib.at(`2025/${name}`), lib.at(`Inbox/${name}`));
  assert.equal((await lib.inbox.file(request('Inbox/B.docx', { title: 'B2' }))).sermonId, b);
  assert.equal((await lib.inbox.file(request('Inbox/A.docx', { title: 'A2' }))).sermonId, a);
});

test('a filing isn’t undone once a file was added to the sermon', { skip }, async (t) => {
  const lib = await library(t, { 'Inbox/new/draft.docx': 'plain', 'Inbox/new/Slides.pptx': null });
  const { undoId } = await lib.inbox.file(request('Inbox/new'));
  lib.put('2025/Grace/Notes.pdf', null);
  await assert.rejects(lib.inbox.undo(undoId), /Notes.pdf.*added/);
  fs.rmSync(lib.at('2025/Grace/Notes.pdf'));
  await lib.inbox.undo(undoId);
  assert.ok(lib.tree().includes('Inbox/new/Slides.pptx'));
});

// ------------------------------------------------------------ setting aside

test('set aside: moved as it is, never indexed or listed, and undo puts it back', { skip }, async (t) => {
  const lib = await library(t, {
    '2025/Filed.docx': 'plain', 'Inbox/Scan 1.pdf': null, 'Inbox/Letter.docx': 'footer', 'Inbox/Old notes/a.pdf': null, 'Inbox/Old notes/more/c.png': null,
  }, { index: true });
  const before = { tree: lib.tree(), rows: lib.dump() };
  assert.equal((await lib.inbox.list()).aside, false);
  const scan = await lib.inbox.setAside('Inbox/Scan 1.pdf');
  assert.equal(scan.name, 'Scan 1.pdf');
  const others = [await lib.inbox.setAside('Inbox/Letter.docx'), await lib.inbox.setAside('Inbox/Old notes')];
  const { aside, entries } = await lib.inbox.list();
  assert.deepEqual([aside, entries], [true, []]);
  for (const file of ['Scan 1.pdf', 'Letter.docx', 'Old notes/a.pdf', 'Old notes/more/c.png']) assert.ok(lib.tree().includes(`Set Aside/${file}`), file);
  assert.deepEqual(lib.dump(), before.rows);
  assert.equal(await lib.inbox.folder('aside'), lib.at('Set Aside'));

  const summary = lib.run().find((e) => e.type === 'summary').data;
  assert.deepEqual([summary.new, summary.needsChoice, summary.outside, summary.total], [0, 0, 0, 1]);

  for (const { undoId } of [...others, scan]) await lib.inbox.undo(undoId);
  assert.deepEqual(lib.tree(), before.tree);
  await assert.rejects(lib.inbox.undo(scan.undoId), /can’t be undone/);
});

test('a name that is taken there gets a number, and nothing is replaced', { skip }, async (t) => {
  const lib = await library(t, { 'set aside/scan.PDF': null, 'set aside/Notes/x.txt': null, 'Inbox/Scan.pdf': null, 'Inbox/Notes/y.txt': null });
  assert.equal((await lib.inbox.setAside('Inbox/Scan.pdf')).name, 'Scan (2).pdf');
  assert.equal((await lib.inbox.setAside('Inbox/Notes')).name, 'Notes (2)');
  assert.ok(['set aside/scan.PDF', 'set aside/Scan (2).pdf', 'set aside/Notes/x.txt', 'set aside/Notes (2)/y.txt'].every((f) => lib.tree().includes(f)));
});

test('what can’t be set aside: a sermon of the library, one still syncing, and anything not in the Inbox', { skip }, async (t) => {
  const lib = await library(t, { '2025/A.docx': 'plain', '2025/B.docx': 'heading', 'Inbox/Cloud/x.docx': 'footer', 'Inbox/Cloud/.Slides.pptx.icloud': null }, { index: true });
  fs.renameSync(lib.at('2025/A.docx'), lib.at('Inbox/A.docx')); // by hand: no run has seen it
  const before = { tree: lib.tree(), rows: lib.dump() };
  await assert.rejects(lib.inbox.setAside('Inbox/A.docx'), /is the sermon “A” in your library/);
  await assert.rejects(lib.inbox.setAside('Inbox/Cloud'), /syncing/);
  for (const id of ['2025/B.docx', 'Inbox/../2025/B.docx', 'Inbox', undefined]) await assert.rejects(lib.inbox.setAside(id), /isn’t in the Inbox/);
  const release = lib.lock.acquire('indexer');
  fs.writeFileSync(lib.at('Inbox/Scan.pdf'), 'x');
  await assert.rejects(lib.inbox.setAside('Inbox/Scan.pdf'), /indexer is running/);
  release();
  fs.rmSync(lib.at('Inbox/Scan.pdf'));
  assert.deepEqual({ tree: lib.tree(), rows: lib.dump() }, before);
});

test('one that can be a sermon whose document is missing isn’t set aside, and says why', { skip }, async (t) => {
  const lib = await library(t, { '2025/Hope.docx': 'long', '2024/A.docx': 'plain', '2025/A.docx': 'plain' }, { index: true });
  lib.put('Inbox/Draft.docx', 'longEdited');
  lib.put('Inbox/Copy/A.docx', 'plain');
  // Their documents are there: these are other files, which can go
  for (const id of ['Inbox/Draft.docx', 'Inbox/Copy']) await lib.inbox.undo((await lib.inbox.setAside(id)).undoId);

  for (const file of ['2025/Hope.docx', '2024/A.docx', '2025/A.docx']) fs.unlinkSync(lib.at(file));
  await assert.rejects(lib.inbox.setAside('Inbox/Draft.docx'), /mostly the text of “Hope”.*2025\/Hope\.docx/);
  await assert.rejects(lib.inbox.setAside('Inbox/Copy'), /one of several sermons/);
  lib.put('Inbox/Cloud.docx', 'heading');
  const lstat = fs.promises.lstat;
  t.mock.method(fs.promises, 'lstat', async (file, ...rest) => (String(file).endsWith('Cloud.docx') ? { size: 100000, blocks: 0 } : lstat(file, ...rest)));
  await assert.rejects(lib.inbox.setAside('Inbox/Cloud.docx'), /only in the cloud/);
});

// ------------------------------------------------------------ a new document

const { entriesOf, contentsOf, withContents } = require(path.join(APP, 'src/main/library/zip.js'));
const TYPES = '[Content_Types].xml';
const typesIn = (buffer) => contentsOf(entriesOf(buffer).find((e) => e.name === TYPES)).toString('utf8');
/** What Python reads in a Word document: its zip is checked whole, and python-docx takes no template */
const readByPython = (file) => spawnSync(findPython(), ['-c', `
import sys, zipfile, docx
assert zipfile.ZipFile(sys.argv[1]).testzip() is None
print("\\n".join(p.text for p in docx.Document(sys.argv[1]).paragraphs))`, file], { encoding: 'utf8' });

test('a new sermon is a copy of the template in the Inbox, and can be filed', { skip }, async (t) => {
  const lib = await library(t, { 'Inbox/grace.docx': 'footer', 'Inbox/Hope/x.docx': 'footer' });
  lib.put('../Template.docx', 'plain');
  const template = path.join(lib.dir, 'Template.docx');
  fs.utimesSync(template, new Date(2001, 1, 1), new Date(2001, 1, 1));
  fs.writeFileSync(path.join(lib.dir, '~$mplate.docx'), ''); // open in Word: it can still be used

  const made = await lib.inbox.start('  Who Am I: Part 2?  ', template);
  assert.equal(made.name, 'Who Am I - Part 2.docx');
  assert.equal(made.file, lib.at('Inbox/Who Am I - Part 2.docx'));
  assert.deepEqual(fs.readFileSync(made.file), fs.readFileSync(template));
  assert.ok(Date.now() - fs.statSync(made.file).mtimeMs < 60_000, 'it has today’s date');
  // Nothing is replaced, whatever its case; a folder's name counts too
  const before = fs.readFileSync(lib.at('Inbox/grace.docx'));
  assert.equal((await lib.inbox.start('Grace', template)).name, 'Grace (2).docx');
  assert.equal((await lib.inbox.start('Grace.DOCX', template)).name, 'Grace (3).docx');
  assert.equal((await lib.inbox.start('Hope', template)).name, 'Hope (2).docx');
  assert.deepEqual(fs.readFileSync(lib.at('Inbox/grace.docx')), before);

  lib.put('Inbox/Peace.DOCX', 'footer');
  assert.equal((await lib.inbox.start('Peace', template)).name, 'Peace (2).docx');

  const id = 'Inbox/Who Am I - Part 2.docx';
  assert.equal((await lib.inbox.list()).entries.find((e) => e.id === id).problem, null);
  assert.deepEqual(lib.dump().sermons, []); // not a sermon until it is filed
  assert.equal((await lib.inbox.suggest(id)).title, 'Who Am I - Part 2');
  assert.equal((await lib.inbox.file(request(id, { title: 'Who Am I' }))).document, '2025/Who Am I.docx');
});

test('a new document’s path is one Word on Windows can open, and a copy left behind is no failure', { skip }, async (t) => {
  const lib = await library(t);
  lib.put('../plain.docx', 'plain');
  const template = path.join(lib.dir, 'plain.docx');
  const title = 'grace '.repeat(40);
  const { name } = await lib.inbox.start(title, template);
  assert.ok(name.length <= 85, name);
  // The same library, in a folder with a long path
  const deep = path.join(lib.dir, 'd'.repeat(200 - lib.dir.length), 'Library');
  fs.mkdirSync(path.join(deep, 'Inbox'), { recursive: true });
  const { createInbox } = require(path.join(APP, 'src/main/library/inbox.js'));
  const steps = [];
  const inbox = createInbox({ database: lib.svc, library: { managedRoot: () => deep, runOperation: async (o) => steps.push(...o.steps) } });
  t.mock.method(console, 'error', () => {});
  t.mock.method(fs.promises, 'rm', async () => { throw new Error('EBUSY'); });
  const made = await inbox.start(title, template);
  assert.ok(made.file.length <= 259 && made.file.length > 235, String(made.file.length));
  assert.equal(steps.length, 1);
  t.mock.restoreAll();
  fs.rmSync(path.dirname(steps[0].source), { recursive: true });
});

test('a Word template becomes a document', { skip }, async (t) => {
  const lib = await library(t);
  lib.put('../plain.docx', 'footer');
  const document = fs.readFileSync(path.join(lib.dir, 'plain.docx'));
  const template = path.join(lib.dir, 'Sermon.DOTX');
  fs.writeFileSync(template, withContents(document, TYPES, Buffer.from(typesIn(document).replace('document.main+xml', 'template.main+xml'))));
  assert.notEqual(readByPython(template).status, 0);

  const { file } = await lib.inbox.start('Armor', template);
  assert.equal(path.basename(file), 'Armor.docx');
  const read = readByPython(file);
  assert.equal(read.status, 0, read.stderr);
  assert.match(read.stdout, /Armor of God/);
  // Everything else in it is as it was
  const rest = (buffer) => entriesOf(buffer).filter((e) => e.name !== TYPES).map((e) => [e.name, contentsOf(e).toString('base64')]);
  assert.deepEqual(rest(fs.readFileSync(file)), rest(document));
  assert.equal(typesIn(fs.readFileSync(file)), typesIn(document));
});

test('what a new sermon can’t be made from, and when', { skip }, async (t) => {
  const lib = await library(t);
  lib.put('../plain.docx', 'plain');
  const template = path.join(lib.dir, 'plain.docx');
  const notWord = path.join(lib.dir, 'Notes.docx');
  fs.writeFileSync(notWord, 'text');
  const pdf = path.join(lib.dir, 'Notes.pdf');
  fs.copyFileSync(template, pdf);
  await assert.rejects(lib.inbox.start('A', path.join(lib.dir, 'gone.dotx')), /“gone\.dotx” isn’t where it was/);
  for (const file of [notWord, pdf]) await assert.rejects(lib.inbox.start('A', file), /can’t be used as a template/);
  await assert.rejects(lib.inbox.start('  ', template), /Name the sermon/);
  await assert.rejects(lib.inbox.start('???', template), /can’t have that name/);
  const release = lib.lock.acquire('indexer');
  await assert.rejects(lib.inbox.start('A', template), /indexer is running/);
  release();
  assert.deepEqual(lib.tree(), ['Inbox/']);
});
