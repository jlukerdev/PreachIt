'use strict';

// Runs the whole test suite: the JS tests with node --test and the Python
// tests with pytest. Used by `npm test` (src/Application/App/electron).
// Set PREACHIT_PYTHON to choose the Python; otherwise the repo's .venv is
// preferred. Exits non-zero if either suite fails or pytest is missing.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function findPython() {
  const candidates = [
    process.env.PREACHIT_PYTHON,
    path.join(ROOT, '.venv/bin/python'),
    path.join(ROOT, '.venv/Scripts/python.exe'),
    'python3',
    'python',
  ].filter(Boolean);
  return candidates.find((p) => spawnSync(p, ['-c', 'import pytest']).status === 0) || null;
}

function run(label, command, args) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit' });
  return result.status === 0;
}

const jsDir = path.join(ROOT, 'tests', 'js');
// node --test doesn't accept a directory on every Node version; pass files
const jsFiles = fs.readdirSync(jsDir)
  .filter((name) => name.endsWith('.test.js'))
  .map((name) => path.join('tests', 'js', name));

let ok = run('JS tests (node --test)', process.execPath, ['--test', ...jsFiles]);

const python = findPython();
if (!python) {
  console.error('\nNo Python with pytest found. Install src/Application/requirements-dev.txt into .venv, or set PREACHIT_PYTHON.');
  ok = false;
} else {
  ok = run(`Python tests (${python} -m pytest)`, python, ['-m', 'pytest', 'tests', '-q']) && ok;
}

process.exit(ok ? 0 : 1);
