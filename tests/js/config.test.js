'use strict';

// src/utils/config.js: the 2.0 move to the new UI. Before 2.0 every save
// wrote the then-default uiVersion 'legacy', so only a choice made through
// switch-ui (uiVersionChosen) keeps the legacy UI.
// Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const CONFIG = path.resolve(__dirname, '../../src/Application/App/electron/src/utils/config.js');

function loadConfigManager(dir) {
  const original = Module._load;
  const env = process.env.PREACHIT_CONFIG_DIR;
  Module._load = function load(request, ...rest) {
    if (request === 'electron') return { app: { isPackaged: false } };
    return original.call(this, request, ...rest);
  };
  process.env.PREACHIT_CONFIG_DIR = dir;
  try {
    delete require.cache[CONFIG];
    return require(CONFIG);
  } finally {
    Module._load = original;
    if (env === undefined) delete process.env.PREACHIT_CONFIG_DIR;
    else process.env.PREACHIT_CONFIG_DIR = env;
    delete require.cache[CONFIG];
  }
}

test('uiVersion: the new UI unless the user chose the legacy one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-config-'));
  try {
    const config = loadConfigManager(dir);
    const file = path.join(dir, 'config.json');
    const loaded = (saved) => {
      fs.writeFileSync(file, JSON.stringify(saved));
      return config.load().uiVersion;
    };
    assert.equal(config.load().uiVersion, 'v2'); // no config file yet
    assert.equal(loaded({}), 'v2');
    assert.equal(loaded({ uiVersion: 'legacy' }), 'v2'); // written by a 1.x save
    assert.equal(loaded({ uiVersion: 'legacy', uiVersionChosen: true }), 'legacy');
    assert.equal(loaded({ uiVersion: 'v2', uiVersionChosen: true }), 'v2');
    // Other settings are untouched
    fs.writeFileSync(file, JSON.stringify({ uiVersion: 'legacy', theme: 'light' }));
    assert.equal(config.load().theme, 'light');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
