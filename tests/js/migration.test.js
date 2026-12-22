'use strict';

// src/main/migration: the plan for an old library (pure), and the whole way
// of one into a new folder, with the real indexer and real files.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { APP, skip, library } = require('./helpers/managed_library.js');
const { INDEXER_DIR, findPython } = require('./helpers/python_db.js');
const { buildPlan, looseKey, seriesNameOf } = require(path.join(APP, 'src/main/migration/plan.js'));

// ------------------------------------------------------------ the plan

let nextId = 1;
const sermon = (file, more = {}) => ({ id: nextId++, path: file, title: null, date: '2024-05-05', year: null, archived: false, hash: null, series: null, ...more });
const file = (name, more = {}) => ({ path: name, size: 10, online: false, document: name.endsWith('.docx'), ...more });
/** A plan for these sermons (each with its document) and other files */
const planOf = (sermons, others = [], decisions = {}, options = {}) =>
  buildPlan({ sermons, files: [...sermons.map((s) => file(s.path)), ...others.map((o) => (typeof o === 'string' ? file(o) : o))] }, decisions, options);
const places = (plan) => Object.fromEntries(plan.sermons.map((s) => [s.path, s.to]));
const extra = (plan, name) => plan.files.find((f) => f.path === name);

test('sermons go in their year, series in the year they start', () => {
  const plan = planOf([
    sermon('Hope.docx'),
    sermon('Books/Ephesians/Part 1.docx', { series: 'Books/Ephesians', date: '2024-11-03' }),
    sermon('Books/Ephesians/Part 2.docx', { series: 'Books/Ephesians', date: '2025-01-05' }),
    sermon('Books/Ephesians/Notes.docx', { series: 'Books/Ephesians', date: null }),
    sermon('Lost.docx', { date: null }), sermon('Known.docx', { date: null, year: 2019 }),
  ]);
  assert.deepEqual(places(plan), {
    'Hope.docx': '2024/Hope.docx', 'Books/Ephesians/Part 1.docx': '2024/Series/Ephesians/Part 1.docx',
    'Books/Ephesians/Part 2.docx': '2024/Series/Ephesians/Part 2.docx', 'Books/Ephesians/Notes.docx': '2024/Series/Ephesians/Notes.docx',
    'Lost.docx': 'Inbox/Lost.docx', 'Known.docx': '2019/Known.docx',
  });
  assert.deepEqual([plan.totals.sermons, plan.totals.series, plan.totals.inbox], [6, 1, 1]);
});

test('a series loses its category; one that is a year takes the name above it', () => {
  assert.equal(seriesNameOf('Holidays/Easter/2022'), 'Easter');
  assert.equal(seriesNameOf('Through Books/Ephesians'), 'Ephesians');
  assert.equal(seriesNameOf('2022'), '2022');
  const two = (folder) => ['a', 'b'].map((n) => sermon(`${folder}/${n}.docx`, { series: folder }));
  const plan = planOf([...two('Grace/Advent'), ...two('Hope/Advent')]);
  assert.deepEqual(plan.series.map((s) => [s.to, s.renamed]), [['2024/Series/Advent', false], ['2024/Series/Advent (2)', true]]);
});

test('a series of one sermon is standalone unless the user keeps it', () => {
  const one = [sermon('Topics/Israel/Clock.docx', { series: 'Topics/Israel' })];
  assert.equal(planOf(one).sermons[0].to, '2024/Clock.docx');
  assert.equal(planOf(one, [], { series: { 'Topics/Israel': { standalone: false, name: 'On: Israel', year: 2020 } } }).sermons[0].to, '2020/Series/On - Israel/Clock.docx');
  const two = ['a', 'b'].map((n) => sermon(`S/${n}.docx`, { series: 'S' }));
  assert.deepEqual(planOf(two, [], { series: { S: { standalone: true } } }).sermons.map((s) => s.to), ['2024/a.docx', '2024/b.docx']);
});

test('years the user gives: to a sermon with no date, and to a series; never against a date', () => {
  const rows = [sermon('Lost.docx', { date: null }), sermon('Dated.docx'),
    ...['a', 'b'].map((n) => sermon(`S/${n}.docx`, { series: 'S', date: null }))];
  assert.deepEqual(planOf(rows).sermons.map((s) => s.to), ['2024/Dated.docx', 'Inbox/Lost.docx', 'Inbox/a.docx', 'Inbox/b.docx']);
  const plan = planOf(rows, [], { sermons: { 'Lost.docx': { year: 2018 }, 'Dated.docx': { year: 2018 } }, series: { S: { year: 2017 } } });
  assert.deepEqual(plan.sermons.map((s) => s.to), ['2024/Dated.docx', '2018/Lost.docx', '2017/Series/S/a.docx', '2017/Series/S/b.docx']);
});

test('a date is taken from a name only when the sermon has that date', () => {
  const to = (name, date, dateOrder = null) => planOf([sermon(name, { date })], [], {}, { dateOrder }).sermons[0].to.split('/').at(-1);
  assert.equal(to('2024-05-05 Hope.docx', '2024-05-05'), 'Hope.docx');
  assert.equal(to('Hope (05-05-2024).docx', '2024-05-05'), 'Hope.docx');
  assert.equal(to('2024-05-05 Hope.docx', '2024-05-12'), '2024-05-05 Hope.docx');
  assert.equal(to('2024-05-05 Hope.docx', null), '2024-05-05 Hope.docx');
  assert.equal(to('05-04 Hope.docx', '2024-05-04'), '05-04 Hope.docx');
  assert.equal(to('05-04 Hope.docx', '2024-05-04', 'MD'), 'Hope.docx');
  assert.equal(planOf([sermon('2024-05-05.docx', { title: 'Who: Me?' })]).sermons[0].to, '2024/Who - Me.docx');
  assert.equal(to('Part 5 - Armor.docx', '2024-05-05'), 'Part 5 - Armor.docx');
});

test('names that clash, in any case, get a number; "Series" is the year’s own', () => {
  const plan = planOf([sermon('A/Grace.docx'), sermon('B/grace.docx'), sermon('Series.docx')]);
  assert.deepEqual(plan.sermons.map((s) => s.to), ['2024/Grace.docx', '2024/grace (2).docx', '2024/Series (2).docx']);
});

test('a file with a sermon’s name beside it goes with it; one elsewhere is only suggested', () => {
  const rows = [sermon('Hope.docx'), sermon('Part 4 - The Joy.docx', { date: '2024-06-02' })];
  const plan = planOf(rows, ['Hope.pdf', 'Slides/Hope.pptx', 'Prints/The Joy (keep).pdf', 'Prints/6-2-2024.pdf', 'Prints/Unrelated.pdf']);
  assert.equal(places(plan)['Hope.docx'], '2024/Hope/Hope.docx');
  assert.deepEqual([extra(plan, 'Hope.pdf').to, extra(plan, 'Hope.pdf').reason], ['2024/Hope/Hope.pdf', 'sameName']);
  assert.deepEqual(extra(plan, 'Slides/Hope.pptx').suggestion, { to: 'sermon', sermon: 'Hope.docx' });
  assert.equal(extra(plan, 'Slides/Hope.pptx').to, null);
  for (const name of ['Prints/The Joy (keep).pdf', 'Prints/6-2-2024.pdf']) assert.equal(extra(plan, name).suggestion.sermon, 'Part 4 - The Joy.docx');
  assert.equal(extra(plan, 'Prints/Unrelated.pdf').suggestion, null);
  assert.equal(looseKey('Part 4 - The Joy (keep)'), 'thejoy');
});

test('files the user assigns, and a series’ own', () => {
  const rows = [sermon('Hope.docx'), ...['a', 'b'].map((n) => sermon(`S/${n}.docx`, { series: 'S' }))];
  const others = ['S/Overview.pdf', 'x/One.pdf', 'y/One.pdf', 'Hope.pdf', 'z/Story.docx', 'z/More.docx'];
  assert.deepEqual(extra(planOf(rows, others), 'S/Overview.pdf').suggestion, { to: 'series', series: 'S' });
  const plan = planOf(rows, others, { files: {
    'S/Overview.pdf': { to: 'series', series: 'S' }, 'x/One.pdf': { to: 'sermon', sermon: 'Hope.docx' }, 'y/One.pdf': { to: 'sermon', sermon: 'Hope.docx' },
    'Hope.pdf': { to: 'none' }, 'z/Story.docx': { to: 'inbox' }, 'z/More.docx': { to: 'series', series: 'S' },
  } });
  assert.deepEqual(plan.files.map((f) => [f.path, f.to]), [
    ['Hope.pdf', null], ['S/Overview.pdf', '2024/Series/S/Overview.pdf'], ['x/One.pdf', '2024/Hope/One.pdf'], ['y/One.pdf', '2024/Hope/One (2).pdf'],
    ['z/More.docx', null], // it would be read as a sermon of the series
    ['z/Story.docx', 'Inbox/Story.docx'],
  ]);
});

test('any file can wait in the Inbox, under its own name', () => {
  const rows = [sermon('Hope.docx'), sermon('Notes.docx', { date: null })];
  const names = ['Notes.pdf', 'x/Scan.PDF', 'y/scan.pdf', 'y/Scan.docx'];
  const plan = planOf(rows, names, { files: Object.fromEntries(names.map((n) => [n, { to: 'inbox' }])) });
  const placed = plan.files.map((f) => f.to);
  assert.equal(extra(plan, 'Notes.pdf').to, 'Inbox/Notes.pdf');
  assert.ok(placed.every((to) => /^Inbox\/[^/]+$/.test(to)), placed.join());
  const all = plan.copies.map((c) => c.to.toLowerCase());
  assert.equal(new Set(all).size, all.length, all.join());
  assert.deepEqual([plan.totals.inbox, plan.totals.left, plan.totals.extras], [5, 0, 0]);
});

test('identical documents: both come unless one is left, never neither', () => {
  const rows = [sermon('A/Day.docx', { hash: 'x' }), sermon('B/Day.docx', { hash: 'x' })];
  assert.equal(planOf(rows).totals.sermons, 2);
  const left = planOf(rows, [], { sermons: { 'B/Day.docx': { leave: true } } });
  assert.deepEqual([left.sermons.map((s) => s.path), left.leftSermons.map((s) => s.reason)], [['A/Day.docx'], ['duplicate']]);
  const none = planOf(rows, [], { sermons: { 'A/Day.docx': { leave: true }, 'B/Day.docx': { leave: true } } });
  assert.equal(none.totals.sermons, 1);
  // One that isn't there twice can't be left by a decision that no longer applies
  assert.equal(planOf([sermon('Only.docx', { hash: 'y' })], [], { sermons: { 'Only.docx': { leave: true } } }).totals.sermons, 1);
});

test('missing documents are listed, and paths match in any accent form', () => {
  const gone = sermon('Gone.docx');
  const cafe = sermon('Café.docx'.normalize('NFC'));
  const plan = buildPlan({ sermons: [gone, cafe], files: [file('Café.docx'.normalize('NFD'))] });
  assert.deepEqual([plan.missing.map((m) => m.path), plan.sermons.length, plan.files.length], [['Gone.docx'], 1, 0]);
  assert.equal(plan.sermons[0].file, 'Café.docx'.normalize('NFD'));
});

test('another plan has another signature; the same library the same', () => {
  const rows = [sermon('Hope.docx'), sermon('Lost.docx', { date: null })];
  assert.equal(planOf(rows).signature, planOf([...rows].reverse()).signature);
  assert.notEqual(planOf(rows).signature, planOf(rows, [], { sermons: { 'Lost.docx': { year: 2018 } } }).signature);
});

// ------------------------------------------------------------ the whole way

const LEVELS = { version: 1, mode: 'levels', levels: ['location', 'series'], notSeries: [], seriesName: 'folder', filename: { date: 'YMD', title: true } };
const OLD = {
  'Grace/Romans/2024-03-03 Called.docx': 'plain', 'Grace/Romans/2024-03-10 Justified.docx': 'heading',
  'Grace/Romans/2024-03-10 Justified.pdf': null, 'Welcome.docx': 'footer', 'Grace/2023-01-01 New Year.docx': 'twice', 'notes.txt': null,
};

/** An old library, indexed unless told otherwise, and a migration of it */
async function start(t, { files = OLD, indexed = true, runs } = {}) {
  const lib = await library(t);
  const { createMigration } = require(path.join(APP, 'src/main/migration'));
  const { runIndexer } = require(path.join(APP, 'src/main/migration/run-indexer.js'));
  const DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
  const { createLibraryLock } = require(path.join(APP, 'src/main/library/lock.js'));
  const made = (name) => {
    const folder = path.join(lib.dir, name);
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  };
  const old = made('Old');
  const target = made('New');
  for (const [name, from] of Object.entries(files)) {
    lib.put(path.join('..', 'Old', name), from);
  }
  const database = path.join(made('config-old'), 'sermon_index.db');
  const how = { command: findPython(), args: [path.join(INDEXER_DIR, 'sermon_indexer.py')], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } };
  const index = (options) => runIndexer(how, options, { signal: new AbortController().signal });
  if (indexed) await index({ sermonFolder: old, databaseLocation: database, libraryLayout: LEVELS });
  const opened = [];
  const lock = createLibraryLock();
  const deps = {
    configDir: path.join(lib.dir, 'config'), lock,
    current: () => ({ folder: indexed ? old : null, database: indexed ? database : null, old: indexed }),
    runIndexer: async (options, hooks) => {
      runs?.(options, hooks);
      return runIndexer(how, options, hooks);
    },
    openLibrary: async (folder) => { opened.push(folder); },
  };
  const migration = createMigration(deps);
  /** Wait for a step that was started; its failure, or null */
  const finished = async (started) => {
    await started;
    await migration.idle();
    return migration.status().failure;
  };
  const using = async (file, action) => {
    const svc = new DatabaseService(file, target);
    await svc.open();
    try {
      return action(svc);
    } finally {
      svc.close();
    }
  };
  const list = (folder) => fs.readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => path.relative(folder, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
  /** To the review, with a target chosen */
  const review = async () => {
    await migration.begin(indexed ? null : old);
    if (!indexed) await migration.setLayout(LEVELS);
    assert.equal(await finished(migration.prepare()), null);
    await migration.plan();
    return (await migration.setTarget(target)).plan;
  };
  return { ...lib, old, target, database, migration, finished, using, list, review, opened, lock, deps, createMigration, index };
}
const quietly = (fn) => async (t) => {
  const { error, log } = console;
  console.log = () => {};
  console.error = () => {};
  try {
    await fn(t);
  } finally {
    console.log = log;
    console.error = error;
  }
};

test('an indexed library: copied, with every edit, and what its names said kept as the user’s', { skip }, quietly(async (t) => {
  const lib = await start(t);
  await lib.using(lib.database, (svc) => {
    const id = svc.queryOne("SELECT id FROM sermons WHERE filename LIKE '%Called%'").id;
    svc.updateSermon(id, { title: 'Mine', summary: 'About it' });
  });
  const before = [lib.list(lib.old), fs.readFileSync(lib.database)];
  const plan = await lib.review();
  assert.equal(await lib.finished(lib.migration.copy(plan.signature)), null);
  const { step, report } = lib.migration.status();
  assert.equal(step, 'done');
  assert.deepEqual(lib.opened, [lib.target]);
  assert.deepEqual(report.leftFiles, ['notes.txt']);
  assert.deepEqual(lib.list(lib.target), [
    '2023/New Year.docx', '2024/Series/Romans/Called.docx', '2024/Series/Romans/Justified/Justified.docx', '2024/Series/Romans/Justified/Justified.pdf',
    'Inbox/Welcome.docx', 'sermon_index.db',
  ]);
  assert.deepEqual([lib.list(lib.old), fs.readFileSync(lib.database)], before);
  assert.equal(lib.lock.holder(), null);

  await lib.using(path.join(lib.target, 'sermon_index.db'), (svc) => {
    const rows = svc.queryAll(`SELECT s.filepath, s.title, s.summary, s.preached_date AS date, s.preached_location AS place, s.series_order AS part,
      series.name AS series FROM v_sermons s LEFT JOIN series ON series.id = s.series_id ORDER BY s.filepath`);
    assert.deepEqual(rows, [
      { filepath: '2023/New Year.docx', title: 'New Year', summary: '', date: '2023-01-01', place: 'Grace', part: null, series: null },
      { filepath: '2024/Series/Romans/Called.docx', title: 'Mine', summary: 'About it', date: '2024-03-03', place: 'Grace', part: 1, series: 'Romans' },
      { filepath: '2024/Series/Romans/Justified/Justified.docx', title: 'Justified', summary: '', date: '2024-03-10', place: 'Grace', part: 2, series: 'Romans' },
      { filepath: 'Inbox/Welcome.docx', title: 'Welcome', summary: '', date: null, place: null, part: null, series: null },
    ]);
    // The new path says neither the date nor the place: they are kept as the user's
    assert.deepEqual(svc.queryAll("SELECT field, value FROM sermon_overrides JOIN sermons ON id = sermon_id WHERE filepath LIKE '%Justified.docx' ORDER BY field"),
      [{ field: 'preached_date', value: '2024-03-10' }, { field: 'preached_location', value: 'Grace' }, { field: 'title', value: 'Justified' }]);
  });
  const summary = await lib.index({ sermonFolder: lib.target, databaseLocation: path.join(lib.target, 'sermon_index.db') });
  assert.deepEqual([summary.new, summary.updated, summary.missing], [0, 0, 0]);
  await lib.migration.discard();
  assert.equal(lib.migration.status(), null);
  assert.ok(fs.existsSync(path.join(lib.target, 'sermon_index.db')));
}));

test('a folder that was never indexed: asked how it is organized, and read only once', { skip }, quietly(async (t) => {
  const runs = [];
  const lib = await start(t, { indexed: false, runs: (options) => runs.push(options) });
  const before = lib.list(lib.old);
  const began = await lib.migration.begin(lib.old);
  assert.deepEqual([began.step, began.indexed], ['layout', false]);
  await assert.rejects(lib.migration.setLayout({ version: 1, mode: 'managed' }), /organized now/);
  assert.equal((await lib.migration.setLayout({ ...LEVELS, levels: ['group', 'series'] })).counts.toRead, 4);
  assert.equal(await lib.finished(lib.migration.prepare()), null);
  // Another layout: applied to what was read
  await lib.migration.back();
  await lib.migration.back();
  assert.equal(lib.migration.status().step, 'layout');
  // (without Claude: that is still to do)
  assert.deepEqual((await lib.migration.setLayout(LEVELS)).counts, { sermons: 4, toRead: 0, toAnalyze: 4 });
  runs.length = 0;
  assert.equal(await lib.finished(lib.migration.prepare()), null);
  assert.equal(runs[0].reapplyLayout, true);
  assert.deepEqual(lib.migration.status().prepared, { read: 0, errors: 0, claude: false });
  await lib.migration.plan();
  const { plan } = await lib.migration.setTarget(lib.target);
  assert.equal(await lib.finished(lib.migration.copy(plan.signature)), null);
  await lib.using(path.join(lib.target, 'sermon_index.db'), (svc) => {
    assert.equal(svc.queryOne("SELECT preached_location AS p FROM v_sermons WHERE filename = 'Called.docx'").p, 'Grace');
  });
  assert.deepEqual(lib.list(lib.old), before);
}));

test('decisions are kept when the app is closed', { skip }, quietly(async (t) => {
  const lib = await start(t);
  await lib.review();
  const plan = await lib.migration.decide({ sermons: { 'Welcome.docx': { year: 2020 } }, series: { 'Grace/Romans': { name: 'Letter to Rome' } } });
  assert.deepEqual(plan.sermons.map((s) => s.to).sort()[0], '2020/Welcome.docx');
  const again = lib.createMigration(lib.deps);
  assert.equal((await again.plan()).signature, plan.signature);
  const undone = await again.decide({ sermons: { 'Welcome.docx': null } });
  assert.ok(undone.sermons.some((s) => s.to === 'Inbox/Welcome.docx'));
  for (const bad of [{ sermons: { x: { year: 20 } } }, { files: { x: { to: '/etc' } } }, { other: {} }, { series: { x: { path: 'y' } } }]) {
    await assert.rejects(again.decide(bad), /1900|Not a decision/);
  }
}));

test('stopped while copying: goes on from there, also after a restart', { skip }, quietly(async (t) => {
  const lib = await start(t);
  const plan = await lib.review();
  let stopping = false;
  const migration = lib.createMigration({ ...lib.deps, emit: (s) => {
    if (s?.progress?.phase !== 'copy' || s.progress.done < 2 || stopping) return;
    stopping = true;
    void migration.stop();
  } });
  // (progress is told at most every 100 ms: make the files slow enough to be told of)
  const { copyFile } = fs.promises;
  t.mock.method(fs.promises, 'copyFile', async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 120));
    return copyFile.call(fs.promises, ...args);
  });
  await migration.copy(plan.signature);
  await migration.idle();
  assert.deepEqual([migration.status().step, migration.status().failure], ['copy', 'Stopped']);
  const some = lib.list(lib.target);
  assert.ok(some.length >= 3 && !some.includes('sermon_index.db'), some.join());
  assert.equal(lib.opened.length, 0);

  const again = lib.createMigration(lib.deps);
  await again.copy();
  await again.idle();
  assert.deepEqual([again.status().step, again.status().failure], ['done', null]);
  assert.ok(lib.list(lib.target).includes('sermon_index.db'));
}));

test('going back from a stopped copy removes what was copied, and nothing else', { skip }, quietly(async (t) => {
  const lib = await start(t);
  const plan = await lib.review();
  const failing = lib.createMigration({ ...lib.deps, openLibrary: async () => {} });
  const { copyFile } = fs.promises;
  let copied = 0;
  const mocked = t.mock.method(fs.promises, 'copyFile', async (...args) => {
    copied += 1;
    if (copied === 3) throw Object.assign(new Error('The disk went away'), { code: 'EIO' });
    return copyFile.call(fs.promises, ...args);
  });
  await failing.copy(plan.signature);
  await failing.idle();
  assert.match(failing.status().failure, /disk went away/);
  mocked.mock.restore();
  fs.writeFileSync(path.join(lib.target, '2024.txt'), 'mine');
  assert.equal((await failing.back()).step, 'review');
  assert.deepEqual(lib.list(lib.target), ['2024.txt']);
  assert.deepEqual(fs.readdirSync(lib.target), ['2024.txt']);
  await failing.discard();
  assert.deepEqual([failing.status(), fs.existsSync(path.join(lib.dir, 'config/migration'))], [null, false]);
}));

/** To a copy that failed at its third file */
const cutShort = async (t, lib, plan) => {
  const { copyFile } = fs.promises;
  let copied = 0;
  const mocked = t.mock.method(fs.promises, 'copyFile', async (...args) => {
    copied += 1;
    if (copied === 3) throw Object.assign(new Error('Cut short'), { code: 'EIO' });
    return copyFile.call(fs.promises, ...args);
  });
  assert.match(await lib.finished(lib.migration.copy(plan.signature)), /Cut short/);
  mocked.mock.restore();
};

test('an edit in the old library while the copy is stopped isn’t lost', { skip }, quietly(async (t) => {
  const lib = await start(t);
  await cutShort(t, lib, await lib.review());
  await lib.using(lib.database, (svc) => svc.updateSermon(1, { summary: 'Later' }));
  assert.match(await lib.finished(lib.migration.copy()), /was changed after the copying started/);
  assert.deepEqual([lib.migration.status().step, lib.opened], ['copy', []]);
  assert.equal((await lib.migration.back()).failure, null);
  assert.deepEqual(lib.list(lib.target), []);
  // The changes are noticed again, read, and copied
  await lib.migration.setTarget(lib.target);
  assert.match(await lib.finished(lib.migration.copy('any')), /has to be read again/);
  assert.equal(await lib.finished(lib.migration.prepare()), null);
  const plan = await lib.migration.plan();
  await lib.migration.setTarget(lib.target);
  assert.equal(await lib.finished(lib.migration.copy(plan.signature)), null);
  await lib.using(path.join(lib.target, 'sermon_index.db'), (svc) => assert.equal(svc.queryOne('SELECT summary FROM v_sermons WHERE id = 1').summary, 'Later'));
}));

test('copies left because the new folder can’t be read are told of; without its mark they are removed', { skip }, quietly(async (t) => {
  const lib = await start(t);
  await cutShort(t, lib, await lib.review());
  const kept = path.join(lib.dir, 'config/migration');
  fs.cpSync(kept, `${kept}-kept`, { recursive: true });
  const mark = path.join(lib.target, '.preachit/migration.json');
  fs.rmSync(mark);
  fs.mkdirSync(mark); // can't be read
  const { left } = await lib.migration.discard();
  assert.equal(left.length, 1);
  assert.match(left[0], /couldn’t be removed/);
  assert.ok(lib.list(lib.target).length);

  fs.rmdirSync(mark);
  fs.cpSync(`${kept}-kept`, kept, { recursive: true });
  assert.deepEqual(await lib.createMigration(lib.deps).discard(), { left: [] });
  assert.deepEqual(lib.list(lib.target), []);
}));

test('a library whose layout can’t be used is reorganized with the one its folders suggest', { skip }, quietly(async (t) => {
  const lib = await start(t);
  await lib.using(lib.database, (svc) => svc.db.prepare("UPDATE index_metadata SET value = '{' WHERE key = 'library_layout'").run());
  const before = fs.readFileSync(lib.database);
  const plan = await lib.review();
  assert.equal(await lib.finished(lib.migration.copy(plan.signature)), null);
  assert.equal(lib.migration.status().step, 'done');
  assert.ok(lib.list(lib.target).includes('2024/Series/Romans/Called.docx'));
  assert.deepEqual(fs.readFileSync(lib.database), before);
}));

test('a sermon with only a year keeps it in a series that started earlier', { skip }, quietly(async (t) => {
  const lib = await start(t, { files: { 'Grace/Romans/2024-03-03 Called.docx': 'plain', 'Grace/Romans/Later.docx': 'heading' } });
  const meta = JSON.stringify({ preached_document: { date: '2025', location: null }, preached_source: { date: null, location: 'folder', year: 'document', title: 'filename' } });
  await lib.using(lib.database, (svc) => svc.db.prepare("UPDATE sermons SET preached_year = 2025, additional_metadata = ? WHERE filename = 'Later.docx'").run(meta));
  const plan = await lib.review();
  assert.equal(await lib.finished(lib.migration.copy(plan.signature)), null);
  await lib.using(path.join(lib.target, 'sermon_index.db'), (svc) => assert.deepEqual(
    svc.queryOne("SELECT filepath, preached_year AS year FROM v_sermons WHERE filename = 'Later.docx'"), { filepath: '2024/Series/Romans/Later.docx', year: 2025 },
  ));
}));

test('nothing is copied after the library changed: read again, with what was decided kept', { skip }, quietly(async (t) => {
  const lib = await start(t);
  let plan = await lib.review();
  // A new file: another plan
  lib.put('../Old/Welcome.pdf', null);
  assert.match(await lib.finished(lib.migration.copy(plan.signature)), /changed since you looked/);
  assert.equal(lib.migration.status().step, 'review');
  await lib.migration.decide({ sermons: { 'Welcome.docx': { year: 2020 } } });
  plan = await lib.migration.plan();
  // An edit in the old library
  await lib.using(lib.database, (svc) => svc.updateSermon(1, { summary: 'Later' }));
  assert.match(await lib.finished(lib.migration.copy(plan.signature)), /was changed since it was read/);
  assert.equal(lib.migration.status().step, 'prepare');
  assert.equal(await lib.finished(lib.migration.prepare()), null);
  plan = await lib.migration.plan();
  assert.equal(plan.sermons.find((s) => s.path === 'Welcome.docx').to, '2020/Welcome/Welcome.docx');
  assert.equal(await lib.finished(lib.migration.copy(plan.signature)), null);
  await lib.using(path.join(lib.target, 'sermon_index.db'), (svc) => assert.equal(svc.queryOne('SELECT summary FROM v_sermons WHERE id = 1').summary, 'Later'));
}));

test('Claude reads no more documents than the user was told', { skip }, quietly(async (t) => {
  const runs = [];
  const lib = await start(t, { runs: (options, hooks) => runs.push(hooks.claude) });
  await lib.migration.begin();
  const { toAnalyze } = lib.migration.status().counts;
  lib.put('../Old/Another.docx', 'long');
  assert.match(await lib.finished(lib.migration.prepare({ claude: true })), new RegExp(`now ${toAnalyze + 1} documents to analyze`));
  assert.deepEqual(runs, []);
  assert.equal(lib.migration.status().counts.toAnalyze, toAnalyze + 1);
  // Also when they were indexed in the old library meanwhile, which has its database copied again
  lib.put('../Old/Third.docx', 'plain');
  await lib.index({ sermonFolder: lib.old, databaseLocation: lib.database });
  assert.match(await lib.finished(lib.migration.prepare({ claude: true })), new RegExp(`now ${toAnalyze + 2} documents`));
  assert.deepEqual(runs, []);
}));

test('Claude reads no more of a folder that was never indexed than the user was told', { skip }, quietly(async (t) => {
  const runs = [];
  const lib = await start(t, { indexed: false, runs: (options, hooks) => runs.push(hooks.claude) });
  await lib.migration.begin(lib.old);
  await lib.migration.setLayout(LEVELS);
  lib.put('../Old/Another.docx', 'long');
  assert.match(await lib.finished(lib.migration.prepare({ claude: true })), /now 5 documents to analyze, not 4/);
  assert.deepEqual(runs, []);
}));

test('what Claude analyzed here isn’t thrown away unasked when the old library changes', { skip }, quietly(async (t) => {
  const lib = await start(t);
  const plan = await lib.review();
  // As if Claude had analyzed one here: it has a hash the old library's lacks
  const working = path.join(lib.dir, 'config/migration/sermon_index.db');
  const paid = () => lib.using(working, (svc) => svc.queryOne("SELECT COUNT(*) AS n FROM sermons WHERE file_hash = 'paid'").n);
  await lib.using(working, (svc) => svc.db.prepare("UPDATE sermons SET file_hash = 'paid' WHERE id = 1").run());
  await lib.using(lib.database, (svc) => svc.updateSermon(2, { summary: 'Later' }));
  assert.match(await lib.finished(lib.migration.copy(plan.signature)), /was changed since it was read/);
  assert.deepEqual([lib.migration.status().step, lib.migration.status().changed, await paid()], ['review', 1, 1]);
  await lib.migration.back();
  assert.match(await lib.finished(lib.migration.prepare()), /was changed since it was read/);
  assert.equal(await paid(), 1);
  assert.equal((await lib.migration.refresh(true)).changed, null);
  assert.equal(await lib.finished(lib.migration.prepare()), null);
  assert.equal(await paid(), 1);
  // Or read again
  const again = await lib.migration.refresh(false);
  assert.deepEqual([again.step, again.changed, await paid()], ['prepare', null, 0]);
}));

test('a database cut short while it is made is not taken for the library’s', { skip }, quietly(async (t) => {
  let cut = true;
  const lib = await start(t, { indexed: false, runs: (options) => {
    if (!options.createDatabase || !cut) return;
    cut = false;
    fs.writeFileSync(options.databaseLocation, '');
    throw new Error('The disk is full');
  } });
  await lib.migration.begin(lib.old);
  await lib.migration.setLayout(LEVELS);
  assert.match(await lib.finished(lib.migration.prepare()), /disk is full/);
  assert.equal(await lib.finished(lib.migration.prepare()), null);
  assert.equal(lib.migration.status().prepared.read, 4);
}));

test('one that ended before the old library was read was never started', { skip }, quietly(async (t) => {
  const lib = await start(t);
  fs.writeFileSync(lib.database, 'not a database');
  await assert.rejects(lib.migration.begin());
  assert.deepEqual([lib.migration.status(), fs.existsSync(path.join(lib.dir, 'config/migration'))], [null, false]);
}));

test('a finished library that couldn’t be opened can be used, and opened or left later', { skip }, quietly(async (t) => {
  const lib = await start(t);
  const plan = await lib.review();
  const failing = lib.createMigration({ ...lib.deps, openLibrary: async () => { throw new Error('locked'); } });
  await failing.copy(plan.signature);
  await failing.idle();
  assert.deepEqual([failing.status().failure, failing.status().finished], ['locked', true]);
  const database = path.join(lib.target, 'sermon_index.db');
  await lib.using(database, (svc) => svc.updateSermon(1, { summary: 'Used' }));
  await assert.rejects(failing.back(), /finished/);
  const summary = () => lib.using(database, (svc) => svc.queryOne('SELECT summary FROM v_sermons WHERE id = 1').summary);
  const state = path.join(lib.dir, 'config/migration');
  fs.cpSync(state, `${state}-kept`, { recursive: true });
  assert.deepEqual(await failing.discard(), { left: [] });
  assert.equal(await summary(), 'Used');
  fs.cpSync(`${state}-kept`, state, { recursive: true });
  const again = lib.createMigration(lib.deps);
  await again.copy();
  await again.idle();
  assert.deepEqual([again.status().step, await summary()], ['done', 'Used']);
}));

test('copies are removed without their originals, and what is left is told', { skip }, quietly(async (t) => {
  const lib = await start(t);
  const plan = await lib.review();
  const { copyFile } = fs.promises;
  let copied = 0;
  const mocked = t.mock.method(fs.promises, 'copyFile', async (...args) => {
    copied += 1;
    if (copied === 4) throw Object.assign(new Error('Stopped here'), { code: 'EIO' });
    return copyFile.call(fs.promises, ...args);
  });
  assert.match(await lib.finished(lib.migration.copy(plan.signature)), /Stopped here/);
  mocked.mock.restore();
  const [changed] = lib.list(lib.target).filter((f) => f.endsWith('.docx'));
  fs.appendFileSync(path.join(lib.target, changed), 'mine now');
  fs.renameSync(lib.old, `${lib.old}-unplugged`);
  const { left } = await lib.migration.discard();
  assert.equal(left.length, 1);
  assert.match(left[0], /was changed after it was copied/);
  assert.deepEqual(lib.list(lib.target), [changed]);
}));

test('only the app’s own files beside the database are passed over', async (t) => {
  const { listFiles } = require(path.join(APP, 'src/main/migration/scan.js'));
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'preachit-scan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const own = ['Sermons.db', 'Sermons.db-journal', 'Sermons.db.backup', 'Sermons.db.pre-v9.backup', 'Sermons.topic_proposal.json', 'sermon_index.db.backup'];
  const users = ['Sermons.docx', 'Sermons.pdf', 'Sermons.db.docx', 'sermon_index.txt'];
  for (const name of [...own, ...users]) fs.writeFileSync(path.join(root, name), 'x');
  const { files } = await listFiles(root, path.join(root, 'Sermons.db'));
  assert.deepEqual(files.map((f) => f.path).sort(), [...users].sort());
});

test('where the new library can go', { skip }, quietly(async (t) => {
  const lib = await start(t);
  await lib.review();
  const inside = path.join(lib.old, 'New');
  fs.mkdirSync(inside);
  await assert.rejects(lib.migration.setTarget(inside), /inside a library/);
  await assert.rejects(lib.migration.setTarget(lib.dir), /empty folder/);
  await assert.rejects(lib.migration.setTarget(path.join(lib.dir, 'nowhere')), /isn’t there/);
  await assert.rejects(lib.migration.setTarget('New'), /full path/);
  const { space } = await lib.migration.setTarget(lib.target);
  assert.ok(space > 0);
}));

test('a library that fails its checks is not put in place', { skip }, quietly(async (t) => {
  const lib = await start(t);
  const plan = await lib.review();
  // A sermon document the plan knows nothing of arrives in the new folder
  const migration = lib.createMigration({ ...lib.deps, emit: (s) => {
    if (s?.progress?.phase === 'copy' && !fs.existsSync(path.join(lib.target, '2024/Stray.docx'))) {
      fs.mkdirSync(path.join(lib.target, '2024'), { recursive: true });
      fs.copyFileSync(path.join(lib.old, 'Welcome.docx'), path.join(lib.target, '2024/Stray.docx'));
    }
  } });
  await migration.copy(plan.signature);
  await migration.idle();
  assert.match(migration.status().failure, /didn’t pass its checks.*Stray/);
  assert.equal(fs.existsSync(path.join(lib.target, 'sermon_index.db')), false);
  assert.equal(lib.opened.length, 0);
}));

test('what can be started, and one step at a time', { skip }, quietly(async (t) => {
  const lib = await start(t);
  const empty = path.join(lib.dir, 'Photos');
  fs.mkdirSync(empty);
  fs.writeFileSync(path.join(empty, 'a.jpg'), 'x');
  await assert.rejects(lib.migration.begin(empty), /no Word documents/);
  await assert.rejects(lib.migration.begin(lib.root), /can’t be reorganized/); // a managed library
  assert.equal(lib.migration.status(), null);
  await assert.rejects(lib.migration.plan(), /no library being reorganized/);
  await lib.migration.begin();
  await assert.rejects(lib.migration.begin(), /Another library/);
  await assert.rejects(lib.migration.copy('x'), /at this step/);
  const release = lib.lock.acquire('indexer');
  await assert.rejects(lib.migration.prepare(), /indexer is running/);
  release();
  await lib.migration.prepare();
  assert.match(lib.lock.busy(), /reorganized copy/);
  await assert.rejects(lib.migration.discard(), /finished, or stop/);
  await lib.migration.stop();
  assert.deepEqual([lib.migration.status().step, lib.migration.status().failure, lib.lock.holder()], ['prepare', 'Stopped', null]);
}));

test('a copy has the time the index has for its original', { skip }, async (t) => {
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const { createFileOps, hashFile } = require(path.join(APP, 'src/main/library/file-ops.js'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-times-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const library = path.join(root, 'library');
  fs.mkdirSync(library);
  const count = 60;
  const python = (code) => execFileSync(findPython(), ['-c', code, root], { encoding: 'utf8' });
  // Nanoseconds all through the microsecond
  python(`import os, sys
for i in range(${count}):
    p = os.path.join(sys.argv[1], f"{i}.txt")
    open(p, "w").close()
    ns = 1797900000123456000 + i * 7919017
    os.utime(p, ns=(ns, ns))`);
  const files = createFileOps(library);
  for (let i = 0; i < count; i += 1) {
    const source = path.join(root, `${i}.txt`);
    await files.apply({ op: 'copy', source, to: `${i}.txt`, size: 0, sha256: await hashFile(source) }, `t${i}`);
  }
  assert.equal(python(`import os, sys
from datetime import datetime
stored = lambda *p: datetime.fromtimestamp(os.stat(os.path.join(sys.argv[1], *p)).st_mtime).isoformat()
print([i for i in range(${count}) if stored(f"{i}.txt") != stored("library", f"{i}.txt")])`).trim(), '[]');
});
