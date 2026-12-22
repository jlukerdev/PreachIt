'use strict';

/**
 * Managed libraries to test on: real ones, made by the indexer, with real Word
 * documents. `skip` is why they can't be made here, else false.
 */

const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { INDEXER_DIR, findPython } = require('./python_db.js');

const APP = path.resolve(__dirname, '../../../src/Application/App/electron');
const MANAGED = { version: 1, mode: 'managed' };

let DatabaseService = null;
let L = null;
let S = null;
let paragraphs = null;
let made = null; // a folder with an empty library database and the documents
let skip = false;

// name -> [body lines, footer lines]
const LONG = 'the cat sat on the mat while the preacher read from the letter to the church at ephesus about grace and mercy and the hope that we have in christ who loved us before the world began'.split(' ');
const DOCUMENTS = {
  footer: [['Armor of God', 'Ephesians 6:10'], ['Oak Grove, March 9, 2025']],
  heading: [['Hope', 'April 6th, 2025', `On December 7, 1941, ${'many words '.repeat(20)}`], []],
  twice: [['Hope'], ['March 9, 2025 and again May 4, 2025']],
  plain: [['Plain words'], []],
  long: [[LONG.join(' ')], []],
  longEdited: [[`${LONG.join(' ')} and so we give thanks to him today`], []],
};

const indexer = (options) => {
  const result = spawnSync(findPython(), ['sermon_indexer.py', JSON.stringify(options)], {
    cwd: INDEXER_DIR, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (result.status !== 0) throw new Error(result.stdout + result.stderr);
  return result.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
};

try {
  const Database = require(path.join(APP, 'node_modules/better-sqlite3'));
  new Database(':memory:').close();
  DatabaseService = require(path.join(APP, 'src/utils/databaseService.js'));
  L = {
    ...require(path.join(APP, 'src/main/library')), ...require(path.join(APP, 'src/main/library/lock.js')),
    ...require(path.join(APP, 'src/main/library/inbox.js')), ...require(path.join(APP, 'src/main/library/refile.js')),
  };
  S = require(path.join(APP, 'src/main/library/suggestions.js'));
  ({ paragraphs } = require(path.join(APP, 'src/main/library/document-text.js')));
  made = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-inbox-made-'));
  indexer({ databaseLocation: path.join(made, 'sermon_index.db'), migrateOnly: true, createDatabase: true, libraryLayout: MANAGED });
  const docs = spawnSync(findPython(), ['-c', `
import sys, json, docx
for name, (body, footer) in json.loads(sys.argv[2]).items():
    d = docx.Document()
    for line in body: d.add_paragraph(line)
    for line in footer: d.sections[0].footer.add_paragraph(line)
    d.save(f"{sys.argv[1]}/{name}.docx")`, made, JSON.stringify(DOCUMENTS)], { encoding: 'utf8' });
  if (docs.status !== 0) skip = `python-docx unavailable: ${docs.stderr.trim().split('\n').at(-1)}`;
} catch (error) {
  skip = error.message.split('\n')[0];
}
test.after(() => made && fs.rmSync(made, { recursive: true, force: true }));

const log = console.log;
async function quiet(fn) {
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
  }
}

/** A library; files: path -> a DOCUMENTS name, or null for one that isn't a Word document */
async function library(t, files = {}, { index = false, dateOrder } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-inbox-')));
  const root = path.join(dir, 'Library');
  fs.mkdirSync(path.join(root, 'Inbox'), { recursive: true });
  fs.copyFileSync(path.join(made, 'sermon_index.db'), path.join(root, 'sermon_index.db'));
  const at = (relative) => path.join(root, relative);
  const put = (relative, from = 'plain') => {
    fs.mkdirSync(path.dirname(at(relative)), { recursive: true });
    if (from) fs.copyFileSync(path.join(made, `${from}.docx`), at(relative));
    else fs.writeFileSync(at(relative), relative);
  };
  for (const [relative, from] of Object.entries(files)) put(relative, from);
  const dbPath = at('sermon_index.db');
  const run = (options = {}) => indexer({ sermonFolder: root, databaseLocation: dbPath, ...options });
  if (index) run();
  const svc = new DatabaseService(dbPath, root);
  await quiet(() => svc.open());
  t.after(() => {
    svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const lock = L.createLibraryLock();
  const managed = L.createLibrary({ database: svc, lock, configDir: path.join(dir, 'config') });
  const inbox = L.createInbox({ database: svc, dateOrder, library: managed });
  const refile = L.createRefile({ database: svc, library: managed });
  /** The user's files, and folders ("/" at the end) */
  const tree = () => {
    const found = [];
    const walk = (folder) => {
      for (const e of fs.readdirSync(at(folder), { withFileTypes: true })) {
        const relative = folder ? `${folder}/${e.name}` : e.name;
        if (e.name === '.preachit' || relative.startsWith('sermon_index.db')) continue;
        found.push(e.isDirectory() ? `${relative}/` : relative);
        if (e.isDirectory()) walk(relative);
      }
    };
    walk('');
    return found.sort();
  };
  const shown = (id) => svc.queryOne(`SELECT s.*, series.name AS series, series.folder_path FROM v_sermons s
    LEFT JOIN series ON series.id = s.series_id WHERE s.id = ?`, [id]);
  /** Everything the database holds about sermons and series */
  const dump = () => Object.fromEntries(['sermons', 'series', 'sermon_overrides', 'sermon_text'].map((table) => [table, svc.queryAll(`SELECT * FROM ${table}`)]));
  const checkSearch = () => svc.run("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)");
  const seriesId = (name) => svc.queryOne('SELECT id FROM series WHERE name = ?', [name]).id;
  return { root, dir, at, put, svc, lock, inbox, refile, tree, run, shown, dump, checkSearch, seriesId };
}

module.exports = { APP, S, paragraphs, skip, library, quiet };
