'use strict';

// Runs the whole test suite: the JS tests with node --test, the renderer
// tests with vitest, the renderer type check with svelte-check, and the
// Python tests with pytest. Used by `npm test` (src/Application/App/electron).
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

const ELECTRON_DIR = path.join(ROOT, 'src', 'Application', 'App', 'electron');

function run(label, command, args, cwd = ROOT) {
  console.log(`\n=== ${label} ===`);
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  return result.status === 0;
}

// Runs a package binary from the electron app's node_modules (no npx, so it
// behaves the same on every platform).
function runBin(label, pkg, bin, args) {
  let entry;
  try {
    const pkgJson = require.resolve(`${pkg}/package.json`, { paths: [ELECTRON_DIR] });
    const meta = JSON.parse(fs.readFileSync(pkgJson, 'utf8'));
    const rel = typeof meta.bin === 'string' ? meta.bin : meta.bin[bin];
    entry = path.join(path.dirname(pkgJson), rel);
  } catch {
    console.error(`\n${pkg} is not installed. Run npm install in src/Application/App/electron.`);
    return false;
  }
  return run(label, process.execPath, [entry, ...args], ELECTRON_DIR);
}

const jsDir = path.join(ROOT, 'tests', 'js');
// node --test doesn't accept a directory on every Node version; pass files
const jsFiles = fs.readdirSync(jsDir)
  .filter((name) => name.endsWith('.test.js'))
  .map((name) => path.join('tests', 'js', name));

let ok = run('JS tests (node --test)', process.execPath, ['--test', ...jsFiles]);
ok = runBin('Renderer tests (vitest)', 'vitest', 'vitest', ['run']) && ok;
ok = runBin('Renderer type check (svelte-check)', 'svelte-check', 'svelte-check', ['--fail-on-warnings']) && ok;

const python = findPython();
if (!python) {
  console.error('\nNo Python with pytest found. Install src/Application/requirements-dev.txt into .venv, or set PREACHIT_PYTHON.');
  ok = false;
} else {
  ok = run(`Python tests (${python} -m pytest)`, python, ['-m', 'pytest', 'tests', '-q']) && ok;
}

process.exit(ok ? 0 : 1);
