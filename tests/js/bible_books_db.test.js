'use strict';

// The JS scripture parser built from a database made by the indexer's
// migrations (bible_books + book_aliases, migration 3) must behave exactly like
// one built from bible_books.json. Runs Python to build the database; skipped
// when no Python with the indexer's requirements is found (set PREACHIT_PYTHON
// to choose one). Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const INDEXER_DIR = path.join(ROOT, 'src/Application/Indexer');
const { createParser, normalizeAlias } = require(
  path.join(ROOT, 'src/Application/App/electron/src/main/db/scripture.js')
);
const books = JSON.parse(fs.readFileSync(path.join(INDEXER_DIR, 'data/bible_books.json'), 'utf8'));
const CASES = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/scripture_cases.json'), 'utf8'));

let sqlite = null;
try {
  sqlite = require('node:sqlite');
} catch {
  // Node < 22.5
}

function findPython() {
  const candidates = [
    process.env.PREACHIT_PYTHON,
    path.join(ROOT, '.venv/bin/python'),
    path.join(ROOT, '.venv/Scripts/python.exe'),
    'python3',
    'python',
  ].filter(Boolean);
  return candidates.find((p) => spawnSync(p, ['--version']).status === 0) || null;
}

/**
 * Build a fresh database with the indexer's migrations.
 * @returns {{dbPath: string|null, reason: string|null}} reason says why not
 */
function buildDatabase() {
  const python = findPython();
  if (!python) return { dbPath: null, reason: 'no Python found' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-books-'));
  const dbPath = path.join(dir, 'sermon_index.db');
  const code = [
    'import sqlite3, sys',
    'from migrations import run_migrations',
    'c = sqlite3.connect(sys.argv[1])',
    'run_migrations(c, None)',
    'c.close()',
  ].join('\n');
  const result = spawnSync(python, ['-c', code, dbPath], {
    cwd: INDEXER_DIR,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    fs.rmSync(dir, { recursive: true, force: true });
    const detail = (result.stderr || String(result.error || '')).trim().split('\n').slice(-3).join(' | ');
    return { dbPath: null, reason: `${python} could not build the database: ${detail}` };
  }
  return { dbPath, reason: null };
}

const { dbPath, reason } = sqlite
  ? buildDatabase()
  : { dbPath: null, reason: 'node:sqlite not available' };
const skip = reason || false;

function readDb() {
  const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
  try {
    return {
      books: db.prepare('SELECT * FROM bible_books ORDER BY id').all().map((r) => ({ ...r })),
      aliases: db.prepare('SELECT alias, book_id FROM book_aliases').all().map((r) => ({ ...r })),
    };
  } finally {
    db.close();
  }
}

test('parser from bible_books + book_aliases rows matches parser from JSON', { skip }, async (t) => {
  const rows = readDb();
  assert.equal(rows.books.length, 66);
  assert.ok(rows.aliases.length >= 400);
  for (const { alias } of rows.aliases) assert.equal(normalizeAlias(alias), alias, 'stored normalised');

  const fromDb = createParser({ books: rows.books, aliases: rows.aliases });
  const fromJson = createParser({ books });

  assert.deepEqual([...fromDb.books.entries()], [...fromJson.books.entries()]);

  for (const book of books) {
    for (const alias of [book.name, ...book.aliases]) {
      assert.equal(fromDb.lookupBook(alias)?.id, book.id, alias);
    }
  }

  await t.test('parse cases', () => {
    for (const c of CASES.cases) {
      assert.deepEqual(fromDb.parse(c.input), fromJson.parse(c.input), c.input);
    }
  });
  await t.test('prefix cases', () => {
    for (const c of CASES.prefix_cases) {
      assert.deepEqual(fromDb.findReferencePrefix(c.input), fromJson.findReferencePrefix(c.input), c.input);
    }
  });
  assert.equal(fromDb.parse('Ps 23').refs[0].display, 'Psalm 23');
});

test.after(() => {
  if (dbPath) fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
});
