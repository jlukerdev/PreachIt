'use strict';

// Build test databases with the Python indexer's migrations (see
// tests/fixtures/make_scripture_db.py). Set PREACHIT_PYTHON to choose the
// Python; tests skip (with the reason) when none can build the database.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const INDEXER_DIR = path.join(ROOT, 'src/Application/Indexer');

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
 * Run Python with `args` plus the new database's path appended, from the
 * indexer folder.
 * @param {string[]} args e.g. ['-c', code] or [scriptPath]
 * @returns {{dbPath: string|null, reason: string|null, cleanup: () => void}}
 */
function buildDatabase(args) {
  const python = findPython();
  const none = { dbPath: null, cleanup: () => {} };
  if (!python) return { ...none, reason: 'no Python found' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-db-'));
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  const dbPath = path.join(dir, 'sermon_index.db');
  const result = spawnSync(python, [...args, dbPath], {
    cwd: INDEXER_DIR,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    cleanup();
    const detail = (result.stderr || String(result.error || '')).trim().split('\n').slice(-3).join(' | ');
    return { ...none, reason: `${python} could not build the database: ${detail}` };
  }
  return { dbPath, reason: null, cleanup };
}

module.exports = { ROOT, INDEXER_DIR, buildDatabase, findPython };
