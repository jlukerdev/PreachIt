'use strict';

// src/main/library/refile.js: the extra files of a filed sermon or a series,
// adding one, moving a sermon and renaming a series, on real libraries.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { APP, skip, library } = require('./helpers/managed_library.js');

const FILES = {
  '2025/Hope.docx': 'plain', '2025/Grace/Grace.docx': 'footer', '2025/Grace/Slides.pptx': null, '2025/Grace/pics/one.png': null,
  '2024/Series/Ephesians/Part 1 - Chosen.docx': 'heading', '2024/Series/Ephesians/Part 2 - Alive/Part 2 - Alive.docx': 'twice',
  '2024/Series/Ephesians/Part 2 - Alive/Handout.pdf': null, '2024/Series/Ephesians/Overview.pdf': null, '2024/Series/Ephesians/art/logo.png': null,
};

/** A library with things the user did to one sermon that has to keep them */
async function start(t, files = FILES) {
  const lib = await library(t, files, { index: true });
  const id = (document) => lib.svc.queryOne('SELECT id FROM sermons WHERE filepath = ?', [document])?.id;
  /** Everything of a sermon but where it is */
  const kept = (sermon) => ({
    row: lib.svc.queryOne('SELECT id, file_hash, summary, archived, last_modified, indexed_at FROM sermons WHERE id = ?', [sermon]),
    overrides: lib.svc.queryAll('SELECT field, value FROM sermon_overrides WHERE sermon_id = ? ORDER BY field', [sermon]),
    topics: lib.svc.queryAll('SELECT topic_id, source FROM sermon_topics WHERE sermon_id = ?', [sermon]),
    refs: lib.svc.queryAll('SELECT raw FROM scripture_refs WHERE sermon_id = ?', [sermon]),
    body: lib.svc.queryOne('SELECT body FROM sermon_text WHERE sermon_id = ?', [sermon]),
  });
  const enrich = (sermon) => {
    lib.svc.updateSermon(sermon, { preached_location: 'OGBC', summary: 'About it' });
    lib.svc.searchIndexRemove(sermon);
    lib.svc.run("UPDATE sermons SET file_hash = 'analysed' WHERE id = ?", [sermon]);
    const topic = lib.svc.run("INSERT INTO topics (name, slug) VALUES ('Hope', 'hope')").lastInsertRowid;
    lib.svc.run("INSERT INTO sermon_topics (sermon_id, topic_id, rank, source) VALUES (?, ?, 0, 'user')", [sermon, topic]);
    lib.svc.run("INSERT INTO scripture_refs (sermon_id, ordinal, raw, role) VALUES (?, 0, 'John 3:16', 'main')", [sermon]);
    lib.svc.searchIndexAdd(sermon);
  };
  return { ...lib, id, kept, enrich };
}
const move = (id, changes = {}) => ({ id, title: 'Hope', date: '2025-03-09', series: null, part: null, ...changes });
const names = (result) => result.files.map((f) => f.name);

// ------------------------------------------------------------ extra files

test('the extra files of a sermon and of a series', { skip }, async (t) => {
  const lib = await start(t);
  fs.writeFileSync(lib.at('2025/Grace/~$Grace.docx'), '');
  fs.writeFileSync(lib.at('2025/Grace/.DS_Store'), '');
  const grace = await lib.refile.files('sermon', lib.id('2025/Grace/Grace.docx'));
  assert.deepEqual([grace.available, grace.canAdd], [true, true]);
  assert.deepEqual(grace.files, [
    { name: 'pics/one.png', type: 'png', size: '2025/Grace/pics/one.png'.length }, { name: 'Slides.pptx', type: 'pptx', size: '2025/Grace/Slides.pptx'.length },
  ]);
  assert.deepEqual(names(await lib.refile.files('sermon', lib.id('2025/Hope.docx'))), []);
  const series = await lib.refile.files('series', lib.seriesId('Ephesians'));
  assert.deepEqual([names(series), series.canAdd], [['art/logo.png', 'Overview.pdf'], false]);
  assert.ok(!JSON.stringify([grace, series]).includes(lib.root));
});

test('only a listed file is opened, and one that may run something says so', { skip }, async (t) => {
  const lib = await start(t, { ...FILES, '2025/Grace/setup.command': null, '2025/Grace/noext': null });
  const id = lib.id('2025/Grace/Grace.docx');
  assert.deepEqual(await lib.refile.fileOf('sermon', id, 'pics/one.png'), { file: lib.at('2025/Grace/pics/one.png'), mayRun: false });
  assert.equal((await lib.refile.fileOf('sermon', id, 'setup.command')).mayRun, true);
  assert.equal((await lib.refile.fileOf('sermon', id, 'noext')).mayRun, true);
  for (const name of ['../Hope.docx', '../../sermon_index.db', 'Grace.docx', lib.at('2025/Grace/Slides.pptx'), '', undefined]) {
    await assert.rejects(lib.refile.fileOf('sermon', id, name), /isn’t there/);
  }
  await assert.rejects(lib.refile.fileOf('folder', id, 'Slides.pptx'), /Not a sermon or a series/);
  if (process.platform !== 'win32') {
    fs.symlinkSync('/etc/hosts', lib.at('2025/Grace/hosts.txt'));
    await assert.rejects(lib.refile.fileOf('sermon', id, 'hosts.txt'), /link/);
  }
});

test('another layout’s library has no list and is never changed', { skip }, async (t) => {
  const lib = await start(t);
  const id = lib.id('2025/Hope.docx');
  const before = lib.tree();
  lib.svc.run("UPDATE index_metadata SET value = '{\"version\":1,\"mode\":\"markers\"}' WHERE key = 'library_layout'");
  assert.equal((await lib.refile.files('sermon', id)).available, false);
  for (const action of [lib.refile.add(id, []), lib.refile.move(move(id)), lib.refile.renameSeries(1, 'X')]) await assert.rejects(action, /manages/);
  assert.deepEqual(lib.tree(), before);
});

// ------------------------------------------------------------ adding files

test('a file added to a loose sermon gives it a folder, and the next goes in it', { skip }, async (t) => {
  const lib = await start(t);
  const id = lib.id('2025/Hope.docx');
  lib.enrich(id);
  const before = lib.kept(id);
  const source = path.join(lib.dir, 'Notes.pdf');
  fs.writeFileSync(source, 'notes');
  assert.deepEqual(await lib.refile.add(id, [source]), { document: '2025/Hope/Hope.docx', added: 1 });
  assert.deepEqual(await lib.refile.add(id, [source, source]), { document: '2025/Hope/Hope.docx', added: 2 });
  assert.deepEqual(names(await lib.refile.files('sermon', id)), ['Notes (2).pdf', 'Notes (3).pdf', 'Notes.pdf']);
  assert.equal(fs.readFileSync(source, 'utf8'), 'notes');
  assert.deepEqual([lib.kept(id), lib.shown(id).title], [before, 'Hope']);
  lib.checkSearch();
  // In a series, inside its folder
  const chosen = lib.id('2024/Series/Ephesians/Part 1 - Chosen.docx');
  const added = await lib.refile.add(chosen, [source]);
  assert.equal(added.document, '2024/Series/Ephesians/Part 1 - Chosen/Part 1 - Chosen.docx');
  assert.equal(lib.shown(chosen).series, 'Ephesians');
  assert.deepEqual([lib.run().find((m) => m.type === 'summary')?.data?.new], [0]);
});

test('a document that would make the sermon unclear isn’t added', { skip }, async (t) => {
  const lib = await start(t, { '2025/Hope/draft.docx': 'plain', '2025/Grace/Grace.docx': 'footer' });
  const source = path.join(lib.dir, 'Study.docx');
  fs.copyFileSync(lib.at('2025/Grace/Grace.docx'), source);
  await assert.rejects(lib.refile.add(lib.id('2025/Hope/draft.docx'), [source]), /which one is the sermon/);
  assert.deepEqual(lib.tree(), ['2025/', '2025/Grace/', '2025/Grace/Grace.docx', '2025/Hope/', '2025/Hope/draft.docx', 'Inbox/']);
  assert.equal((await lib.refile.add(lib.id('2025/Grace/Grace.docx'), [source])).added, 1);
});

// ------------------------------------------------------------ moving

const MOVES = {
  'another year': { from: '2025/Hope.docx', to: { date: '2026-01-04' }, document: '2026/Hope.docx' },
  'another title, with extras': {
    from: '2025/Grace/Grace.docx', to: { title: 'Mercy: Part 2' }, document: '2025/Mercy - Part 2/Mercy - Part 2.docx',
    also: ['2025/Mercy - Part 2/Slides.pptx', '2025/Mercy - Part 2/pics/one.png'], gone: ['2025/Grace/'],
  },
  'only letter case': { from: '2025/Hope.docx', to: { title: 'HOPE' }, document: '2025/HOPE.docx' },
  'into a series that numbers its files': {
    from: '2025/Hope.docx', to: { series: 'Ephesians', part: 3 }, document: '2024/Series/Ephesians/Part 3 - Hope.docx', series: 'Ephesians',
  },
  'into a new series': { from: '2025/Hope.docx', to: { newSeries: 'Easter' }, document: '2025/Series/Easter/Hope.docx', series: 'Easter' },
  'out of a series': {
    from: '2024/Series/Ephesians/Part 2 - Alive/Part 2 - Alive.docx', to: { title: 'Alive' }, document: '2025/Alive/Alive.docx', also: ['2025/Alive/Handout.pdf'],
  },
};

for (const [name, c] of Object.entries(MOVES)) {
  test(`moving a sermon: ${name}`, { skip }, async (t) => {
    const lib = await start(t);
    const id = lib.id(c.from);
    lib.enrich(id);
    const { series, newSeries, ...changes } = c.to;
    const asked = move(id, { ...changes, series: series ? { id: lib.seriesId(series) } : newSeries ? { name: newSeries } : null });
    const before = { kept: lib.kept(id), tree: lib.tree() };
    const where = await lib.refile.destination(asked);
    assert.deepEqual([where.from, where.document, where.moves, where.renamed], [c.from, c.document, true, false]);
    assert.deepEqual(lib.tree(), before.tree);

    await lib.refile.move(asked);
    const files = lib.tree();
    for (const file of [c.document, ...(c.also ?? [])]) assert.ok(files.includes(file), `${file} in ${files}`);
    for (const file of [c.from, ...(c.gone ?? [])]) assert.ok(!files.includes(file), file);
    const row = lib.shown(id);
    assert.deepEqual([row.filepath, row.title, row.preached_date, row.series], [c.document, asked.title, asked.date, c.series ?? null]);
    const { overrides, ...rest } = lib.kept(id);
    const { overrides: _, ...restBefore } = before.kept;
    assert.deepEqual(rest, restBefore);
    assert.ok(overrides.some((o) => o.field === 'preached_location' && o.value === 'OGBC'));
    lib.checkSearch();
    const summary = lib.run().find((m) => m.type === 'summary').data;
    assert.deepEqual([summary.new, summary.missing, summary.needsChoice], [0, 0, 0]);
  });
}

test('a move that changes no path saves the details', { skip }, async (t) => {
  const lib = await start(t);
  const id = lib.id('2025/Hope.docx');
  const before = lib.tree();
  assert.equal((await lib.refile.destination(move(id))).moves, false);
  await lib.refile.move(move(id));
  assert.deepEqual([lib.tree(), lib.shown(id).preached_date], [before, '2025-03-09']);
  // One with no date stays in its year
  await lib.refile.move(move(id, { title: 'Joy', date: '' }));
  assert.deepEqual([lib.shown(id).filepath, lib.shown(id).preached_date, lib.shown(id).preached_year], ['2025/Joy.docx', null, 2025]);
});

test('a sermon in a series stays in its folder and keeps its number', { skip }, async (t) => {
  const lib = await start(t);
  const id = lib.id('2024/Series/Ephesians/Part 2 - Alive/Part 2 - Alive.docx');
  const form = await lib.refile.form(id);
  assert.deepEqual([form.seriesId, form.series[0].nextPart, form.extras], [lib.seriesId('Ephesians'), 2, 1]);
  const where = await lib.refile.destination(move(id, { title: 'Alive', date: '2026-01-04', series: { id: form.seriesId }, part: 2 }));
  assert.deepEqual([where.moves, where.numbered, where.renamed], [false, true, false]);
});

test('the folders of a series are removed with its last sermon, not with files left in them', { skip }, async (t) => {
  const lib = await start(t, { '2024/Series/One/A.docx': 'plain', '2023/Series/Two/B.docx': 'footer', '2023/Series/Two/Overview.pdf': null });
  await lib.refile.move(move(lib.id('2024/Series/One/A.docx'), { title: 'A' }));
  await lib.refile.move(move(lib.id('2023/Series/Two/B.docx'), { title: 'B' }));
  assert.deepEqual(lib.tree(), ['2023/', '2023/Series/', '2023/Series/Two/', '2023/Series/Two/Overview.pdf', '2025/', '2025/A.docx', '2025/B.docx', 'Inbox/']);
  assert.deepEqual(lib.svc.queryAll('SELECT name FROM series').map((s) => s.name), ['Two']);
});

test('a refused move changes nothing', { skip }, async (t) => {
  const lib = await start(t, { ...FILES, '2025/Mercy.docx': 'long' });
  const id = lib.id('2025/Hope.docx');
  const before = { tree: lib.tree(), rows: lib.dump() };
  assert.deepEqual((await lib.refile.destination(move(id, { title: 'mercy' }))).document, '2025/mercy (2).docx');
  await assert.rejects(lib.refile.move(move(id, { title: ' ' })), /title/);
  await assert.rejects(lib.refile.move(move(id, { date: '2025-02-30' })), /date/);
  await assert.rejects(lib.refile.move(move(id, { series: { id: 99 } })), /Choose a series/);
  await assert.rejects(lib.refile.move(move(99)), /isn’t in the library/);
  const release = lib.lock.acquire('indexer');
  await assert.rejects(lib.refile.move(move(id, { title: 'New' })));
  release();
  fs.writeFileSync(lib.at('2025/~$Hope.docx'), '');
  await assert.rejects(lib.refile.move(move(id, { title: 'New' })), /open in another program/);
  fs.rmSync(lib.at('2025/~$Hope.docx'));
  t.mock.method(lib.svc, 'searchIndexAdd', () => { throw new Error('disk full'); });
  await assert.rejects(lib.refile.move(move(id, { title: 'New', date: '2027-01-03' })), /disk full/);
  assert.deepEqual({ tree: lib.tree(), rows: lib.dump() }, before);
});

test('two sermons with the same contents each keep what is theirs', { skip }, async (t) => {
  const lib = await start(t, { '2025/A.docx': 'plain', '2025/B.docx': 'plain' });
  const [a, b] = [lib.id('2025/A.docx'), lib.id('2025/B.docx')];
  lib.enrich(a);
  const before = [lib.kept(a), lib.kept(b)];
  await lib.refile.move(move(a, { title: 'A', date: '2026-01-04' }));
  await lib.refile.move(move(b, { title: 'B', date: '2024-01-07' }));
  lib.run();
  assert.deepEqual([lib.shown(a).filepath, lib.shown(b).filepath], ['2026/A.docx', '2024/B.docx']);
  assert.deepEqual([lib.kept(a).topics, lib.kept(b).topics], [before[0].topics, before[1].topics]);
});

test('a sermon without a number in a numbered series isn’t given one', { skip }, async (t) => {
  const lib = await start(t, { ...FILES, '2024/Series/Ephesians/Introduction.docx': 'long' });
  const id = lib.id('2024/Series/Ephesians/Introduction.docx');
  const { seriesId, series } = await lib.refile.form(id);
  assert.deepEqual([series[0].numbered, series[0].nextPart], [true, null]);
  assert.equal((await lib.refile.destination(move(id, { title: 'Introduction', series: { id: seriesId } }))).moves, false);
});

test('a date that isn’t a full one stays, and doesn’t stop a move', { skip }, async (t) => {
  const lib = await start(t);
  const id = lib.id('2025/Hope.docx');
  lib.svc.run('UPDATE sermons SET preached_date = ?, additional_metadata = ? WHERE id = ?',
    ['March 2025', JSON.stringify({ preached_document: { date: 'March 2025', location: null }, preached_source: { date: 'document' } }), id]);
  assert.equal((await lib.refile.form(id)).date, null);
  await lib.refile.move(move(id, { title: 'Joy', date: '' }));
  assert.deepEqual([lib.shown(id).filepath, lib.shown(id).preached_date], ['2025/Joy.docx', 'March 2025']);
});

test('another sermon kept in the folder goes along, out of the series too', { skip }, async (t) => {
  const lib = await start(t, { '2025/Series/Hope/Grace/Old.docx': 'plain' });
  const old = lib.id('2025/Series/Hope/Grace/Old.docx');
  lib.put('2025/Series/Hope/Grace/Grace.docx', 'footer');
  lib.run();
  await lib.refile.move(move(lib.id('2025/Series/Hope/Grace/Grace.docx'), { title: 'Grace' }));
  assert.deepEqual([lib.shown(old).filepath, lib.shown(old).series], ['2025/Grace/Old.docx', null]);
  assert.deepEqual(lib.svc.queryAll('SELECT * FROM series'), []);
  lib.checkSearch();
});

// ------------------------------------------------------------ renaming a series

test('renaming a series moves its folder and every path in it', { skip }, async (t) => {
  const lib = await start(t);
  const series = lib.seriesId('Ephesians');
  const id = lib.id('2024/Series/Ephesians/Part 2 - Alive/Part 2 - Alive.docx');
  lib.enrich(id);
  const before = lib.kept(id);
  assert.deepEqual(await lib.refile.renameDestination(series, 'Who Are We?'), {
    from: '2024/Series/Ephesians', to: '2024/Series/Who Are We', name: 'Who Are We', moves: true, sermons: 2,
  });
  assert.deepEqual(await lib.refile.renameSeries(series, 'Who Are We?'), { name: 'Who Are We' });
  assert.equal(lib.shown(id).filepath, '2024/Series/Who Are We/Part 2 - Alive/Part 2 - Alive.docx');
  assert.deepEqual([lib.shown(id).series, lib.kept(id)], ['Who Are We', before]);
  assert.ok(lib.tree().includes('2024/Series/Who Are We/Overview.pdf') && !lib.tree().some((f) => f.includes('Ephesians')));
  assert.ok(fs.readdirSync(lib.at('.preachit/backups')).length);
  lib.checkSearch();
  // Only the case
  await lib.refile.renameSeries(series, 'who are we');
  assert.ok(lib.tree().includes('2024/Series/who are we/'));
  const summary = lib.run().find((m) => m.type === 'summary').data;
  assert.deepEqual([summary.new, summary.missing, lib.seriesId('who are we')], [0, 0, series]);
});

test('a series can’t take a name that is taken or empty', { skip }, async (t) => {
  const lib = await start(t, { ...FILES, '2024/Series/Easter/E.docx': 'long' });
  const before = lib.tree();
  const id = lib.seriesId('Ephesians');
  await assert.rejects(lib.refile.renameSeries(id, 'easter'), /already has a series/);
  await assert.rejects(lib.refile.renameSeries(id, '  '), /needs a name/);
  await assert.rejects(lib.refile.renameSeries(id, '???'), /nothing in it/);
  await assert.rejects(lib.refile.renameSeries(99, 'X'), /isn’t in the library/);
  assert.deepEqual(lib.tree(), before);
});

test('what is opened without asking', { skip }, () => {
  const { mayRun } = require(path.join(APP, 'src/main/library/refile.js'));
  assert.deepEqual(['a.pdf', 'b.PPTX', 'x/c.png'].map(mayRun), [false, false, false]);
  assert.deepEqual(['a.exe', 'b.pdf.js', 'c.lnk', 'd', '.pdf', 'e.pdf ', 'f.pptm', 'g.svg', 'h.doc', 'i.XLS', 'j.ppt', 'k.pps'].map(mayRun), Array(12).fill(true));
});
