'use strict';

// src/utils/config.js: settings retired with the classic interface, and the
// API key at rest.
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

test('the classic interface’s settings are dropped on load, so the next save leaves them out', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-config-'));
  try {
    const config = loadConfigManager(dir);
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ uiVersion: 'legacy', uiVersionChosen: true, theme: 'light' }));
    const loaded = config.load();
    assert.equal('uiVersion' in loaded, false);
    assert.equal('uiVersionChosen' in loaded, false);
    assert.equal(loaded.theme, 'light'); // other settings are untouched
    assert.equal('uiVersion' in config.publicConfig(), false);
    config.update({ theme: 'dark' });
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual([saved.theme, 'uiVersion' in saved, 'uiVersionChosen' in saved], ['dark', false, false]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A stand-in for Electron's safeStorage: reversible, and visibly not plain text
const fakeStore = (available = true) => ({
  isEncryptionAvailable: () => available,
  encryptString: (text) => Buffer.from(`enc:${text}`).reverse(),
  decryptString: (buffer) => {
    const text = Buffer.from(buffer).reverse().toString();
    if (!text.startsWith('enc:')) throw new Error('not ours');
    return text.slice(4);
  },
});

function withConfig(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-config-'));
  try {
    const config = loadConfigManager(dir);
    fn(config, path.join(dir, 'config.json'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const onDisk = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('API key: encrypted at rest with a keychain, never in publicConfig', () => {
  withConfig((config, file) => {
    config.setSecretStore(fakeStore());
    config.update({ apiKey: '  sk-ant-secret-1234 ' });
    const saved = onDisk(file);
    assert.equal(saved.apiKey, undefined);
    assert.ok(saved.apiKeyEncrypted);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('sk-ant-secret'));
    assert.equal(config.load().apiKey, 'sk-ant-secret-1234');

    const shown = config.publicConfig();
    assert.equal(shown.apiKey, undefined);
    assert.equal(shown.apiKeyEncrypted, undefined);
    assert.equal(shown.hasApiKey, true);
    assert.equal(shown.apiKeyHint, '1234');
    assert.equal(shown.apiKeyStorage, 'keychain');
    assert.equal(shown.apiKeyUnreadable, false);

    // Saving other settings keeps the key; '' removes it
    config.update({ theme: 'light' });
    assert.equal(config.load().apiKey, 'sk-ant-secret-1234');
    config.update({ apiKey: '' });
    assert.equal(onDisk(file).apiKeyEncrypted, undefined);
    assert.equal(config.publicConfig().hasApiKey, false);
  });
});

test('API key: a plain-text key from before is encrypted once a keychain is there', () => {
  withConfig((config, file) => {
    fs.writeFileSync(file, JSON.stringify({ apiKey: 'sk-old', theme: 'light' }));
    assert.equal(config.secureStoredKey(), false); // no keychain yet
    assert.equal(onDisk(file).apiKey, 'sk-old');
    config.setSecretStore(fakeStore());
    assert.equal(config.secureStoredKey(), true);
    assert.equal(onDisk(file).apiKey, undefined);
    assert.equal(onDisk(file).theme, 'light');
    assert.equal(config.load().apiKey, 'sk-old');
  });
});

test('API key: without a keychain it stays in the file; an unreadable one is kept', () => {
  withConfig((config, file) => {
    config.setSecretStore(fakeStore(false));
    config.update({ apiKey: 'sk-plain' });
    assert.equal(onDisk(file).apiKey, 'sk-plain');
    assert.equal(config.publicConfig().apiKeyStorage, 'file');

    // Encrypted elsewhere (or keychain access refused): kept, reported, not lost on save
    fs.writeFileSync(file, JSON.stringify({ apiKeyEncrypted: 'Zm9v', theme: 'dark' }));
    config.setSecretStore(fakeStore());
    assert.equal(config.load().apiKey, '');
    assert.equal(config.publicConfig().apiKeyUnreadable, true);
    config.update({ theme: 'light' });
    assert.equal(onDisk(file).apiKeyEncrypted, 'Zm9v');
  });
});

test('API key: a keychain that refuses to encrypt doesn\'t break saving', () => {
  withConfig((config, file) => {
    fs.writeFileSync(file, JSON.stringify({ apiKey: 'sk-old', theme: 'dark' }));
    config.setSecretStore({ ...fakeStore(), encryptString: () => { throw new Error('denied'); } });
    const error = console.error;
    console.error = () => {};
    try {
      assert.equal(config.secureStoredKey(), false);
      config.update({ theme: 'light' });
    } finally {
      console.error = error;
    }
    assert.equal(onDisk(file).theme, 'light');
    assert.equal(onDisk(file).apiKey, 'sk-old');
    assert.equal(config.publicConfig().apiKeyStorage, 'file');
  });
});

test('update: setupComplete is a boolean setting', () => {
  withConfig((config) => {
    assert.equal(config.load().setupComplete, false);
    config.update({ setupComplete: true });
    assert.equal(config.load().setupComplete, true);
    assert.throws(() => config.update({ setupComplete: 'yes' }), /Invalid value/);
  });
});

test('chat settings: off by default, Opus 5.5 for the chat, the indexer\'s model separate', () => {
  withConfig((config, file) => {
    const loaded = config.load();
    assert.equal(loaded.enableChat, false);
    assert.equal(loaded.chatModel, 'claude-opus-5-5');
    assert.equal(loaded.examineModel, 'claude-haiku-5-5');
    assert.notEqual(loaded.claudeModel, undefined);
    assert.equal(config.publicConfig().enableChat, false);
    config.update({ enableChat: true, chatModel: 'claude-sonnet-5-5', examineModel: 'claude-sonnet-5-5' });
    const saved = onDisk(file);
    assert.deepEqual([saved.enableChat, saved.chatModel, saved.examineModel], [true, 'claude-sonnet-5-5', 'claude-sonnet-5-5']);
    assert.notEqual(saved.claudeModel, 'claude-sonnet-5-5');
  });
});

test('a key that is only spaces counts as no key, as the chat\'s availability rule reads it', () => {
  withConfig((config, file) => {
    fs.writeFileSync(file, JSON.stringify({ apiKey: '   ' }));
    assert.equal(config.publicConfig().hasApiKey, false);
  });
});

test('chat settings: checked like the others', () => {
  withConfig((config) => {
    assert.throws(() => config.update({ enableChat: 'yes' }), /Invalid value for enableChat/);
    assert.throws(() => config.update({ chatModel: '' }), /Invalid value for chatModel/);
    assert.throws(() => config.update({ chatModel: 5 }), /Invalid value for chatModel/);
    assert.throws(() => config.update({ examineModel: ' ' }), /Invalid value for examineModel/);
    assert.equal(config.load().enableChat, false);
  });
});
