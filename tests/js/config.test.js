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

test('the classic interface’s settings are dropped on load, so the next save leaves them out', async () => {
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
    await config.update({ theme: 'dark' });
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual([saved.theme, 'uiVersion' in saved, 'uiVersionChosen' in saved], ['dark', false, false]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A stand-in for Electron's safeStorage (its async API): reversible, and
// visibly not plain text. rotated: decrypting asks for the key to be encrypted again.
const fakeStore = (available = true, { rotated = false } = {}) => ({
  isAsyncEncryptionAvailable: async () => available,
  encryptStringAsync: async (text) => Buffer.from(`enc:${text}`).reverse(),
  decryptStringAsync: async (buffer) => {
    const text = Buffer.from(buffer).reverse().toString();
    if (!text.startsWith('enc:')) throw new Error('not ours');
    return { result: text.slice(4), shouldReEncrypt: rotated };
  },
});

async function withConfig(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preachit-config-'));
  try {
    const config = loadConfigManager(dir);
    await fn(config, path.join(dir, 'config.json'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const onDisk = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('API key: encrypted at rest with a keychain, never in publicConfig', async () => {
  await withConfig(async (config, file) => {
    await config.setSecretStore(fakeStore());
    await config.update({ apiKey: '  sk-ant-secret-1234 ' });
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
    await config.update({ theme: 'light' });
    assert.equal(config.load().apiKey, 'sk-ant-secret-1234');
    await config.update({ apiKey: '' });
    assert.equal(onDisk(file).apiKeyEncrypted, undefined);
    assert.equal(config.publicConfig().hasApiKey, false);
  });
});

test('API key: a plain-text key from before is encrypted once a keychain is there', async () => {
  await withConfig(async (config, file) => {
    fs.writeFileSync(file, JSON.stringify({ apiKey: 'sk-old', theme: 'light' }));
    assert.equal(await config.secureStoredKey(), false); // no keychain yet
    assert.equal(onDisk(file).apiKey, 'sk-old');
    await config.setSecretStore(fakeStore());
    assert.equal(await config.secureStoredKey(), true);
    assert.equal(onDisk(file).apiKey, undefined);
    assert.equal(onDisk(file).theme, 'light');
    assert.equal(config.load().apiKey, 'sk-old');
  });
});

test('API key: without a keychain it stays in the file; an unreadable one is kept', async () => {
  await withConfig(async (config, file) => {
    await config.setSecretStore(fakeStore(false));
    await config.update({ apiKey: 'sk-plain' });
    assert.equal(onDisk(file).apiKey, 'sk-plain');
    assert.equal(config.publicConfig().apiKeyStorage, 'file');

    // Encrypted elsewhere (or keychain access refused): kept, reported, not lost on save
    fs.writeFileSync(file, JSON.stringify({ apiKeyEncrypted: 'Zm9v', theme: 'dark' }));
    await config.setSecretStore(fakeStore());
    assert.equal(config.load().apiKey, '');
    assert.equal(config.publicConfig().apiKeyUnreadable, true);
    await config.update({ theme: 'light' });
    assert.equal(onDisk(file).apiKeyEncrypted, 'Zm9v');
  });
});

test('API key: a keychain that refuses to encrypt doesn\'t break saving', async () => {
  await withConfig(async (config, file) => {
    fs.writeFileSync(file, JSON.stringify({ apiKey: 'sk-old', theme: 'dark' }));
    await config.setSecretStore({ ...fakeStore(), encryptStringAsync: async () => { throw new Error('denied'); } });
    const error = console.error;
    console.error = () => {};
    try {
      assert.equal(await config.secureStoredKey(), false);
      await config.update({ theme: 'light' });
    } finally {
      console.error = error;
    }
    assert.equal(onDisk(file).theme, 'light');
    assert.equal(onDisk(file).apiKey, 'sk-old');
    assert.equal(config.publicConfig().apiKeyStorage, 'file');
  });
});

test('API key: decrypted once at startup, so load() stays synchronous; a rotated key is saved again', async () => {
  await withConfig(async (config, file) => {
    const encrypted = Buffer.from('enc:sk-start-9876').reverse().toString('base64');
    fs.writeFileSync(file, JSON.stringify({ apiKeyEncrypted: encrypted, theme: 'dark' }));
    assert.equal(config.load().apiKey, ''); // no keychain yet
    await config.setSecretStore(fakeStore(true, { rotated: true }));
    assert.equal(config.load().apiKey, 'sk-start-9876');
    // Asked to re-encrypt: written again (the same key, its new encrypted form)
    assert.equal(onDisk(file).theme, 'dark');
    assert.ok(onDisk(file).apiKeyEncrypted);
    assert.equal(onDisk(file).apiKey, undefined);
  });
});

test('API key: one stored outside the app is decrypted in the background for the next load', async () => {
  await withConfig(async (config, file) => {
    await config.setSecretStore(fakeStore());
    const encrypted = Buffer.from('enc:sk-elsewhere').reverse().toString('base64');
    fs.writeFileSync(file, JSON.stringify({ apiKeyEncrypted: encrypted }));
    assert.equal(config.load().apiKey, '');
    await config.decrypting.done;
    assert.equal(config.load().apiKey, 'sk-elsewhere');
  });
});

test('update: setupComplete is a boolean setting', async () => {
  await withConfig(async (config) => {
    assert.equal(config.load().setupComplete, false);
    await config.update({ setupComplete: true });
    assert.equal(config.load().setupComplete, true);
    await assert.rejects(() => config.update({ setupComplete: 'yes' }), /Invalid value/);
  });
});

test('chat settings: off by default, Opus 5.5 for the chat, the indexer\'s model separate', async () => {
  await withConfig(async (config, file) => {
    const loaded = config.load();
    assert.equal(loaded.enableChat, false);
    assert.equal(loaded.chatModel, 'claude-opus-5-5');
    assert.equal(loaded.examineModel, 'claude-haiku-5-5');
    assert.notEqual(loaded.claudeModel, undefined);
    assert.equal(config.publicConfig().enableChat, false);
    await config.update({ enableChat: true, chatModel: 'claude-sonnet-5-5', examineModel: 'claude-sonnet-5-5' });
    const saved = onDisk(file);
    assert.deepEqual([saved.enableChat, saved.chatModel, saved.examineModel], [true, 'claude-sonnet-5-5', 'claude-sonnet-5-5']);
    assert.notEqual(saved.claudeModel, 'claude-sonnet-5-5');
  });
});

test('a key that is only spaces counts as no key, as the chat\'s availability rule reads it', async () => {
  await withConfig(async (config, file) => {
    fs.writeFileSync(file, JSON.stringify({ apiKey: '   ' }));
    assert.equal(config.publicConfig().hasApiKey, false);
  });
});

test('chat settings: checked like the others', async () => {
  await withConfig(async (config) => {
    await assert.rejects(() => config.update({ enableChat: 'yes' }), /Invalid value for enableChat/);
    await assert.rejects(() => config.update({ chatModel: '' }), /Invalid value for chatModel/);
    await assert.rejects(() => config.update({ chatModel: 5 }), /Invalid value for chatModel/);
    await assert.rejects(() => config.update({ examineModel: ' ' }), /Invalid value for examineModel/);
    assert.equal(config.load().enableChat, false);
  });
});

test('the library is one folder with its database in it; an older one keeps its own database location', async () => {
  await withConfig(async (config, file) => {
    // Nothing chosen: no folder is guessed at
    assert.deepEqual([config.load().sermonFolder, config.databasePath(), config.publicConfig().databaseLocation], ['', null, '']);

    // From before: opened from where it was saved, and its documents' folder can change
    const database = path.join(path.dirname(file), 'elsewhere', 'mine.db');
    fs.writeFileSync(file, JSON.stringify({ sermonFolder: path.resolve('/old'), databaseLocation: database, theme: 'light' }));
    assert.equal(config.databasePath(), database);
    await config.update({ theme: 'dark', sermonFolder: path.resolve('/moved') });
    assert.deepEqual([onDisk(file).sermonFolder, onDisk(file).databaseLocation], [path.resolve('/moved'), database]);
    await assert.rejects(config.update({ databaseLocation: path.resolve('/x.db') }), /Unknown setting/);

    const folder = path.resolve('/Library');
    config.openLibrary(folder);
    assert.equal(config.databasePath(), path.join(folder, 'sermon_index.db'));
    assert.equal(config.publicConfig().databaseLocation, path.join(folder, 'sermon_index.db'));
    // Only the folder is saved, and saving other settings doesn't pin the database's path
    await config.update({ theme: 'light' });
    assert.deepEqual([onDisk(file).sermonFolder, 'databaseLocation' in onDisk(file), onDisk(file).theme], [folder, false, 'light']);
    await assert.rejects(config.update({ sermonFolder: path.resolve('/other') }), /opening another library/);
    assert.throws(() => config.openLibrary('Library'), /full path/);

    // The older library can be gone back to, also after opening a second managed one
    config.openLibrary(path.resolve('/Second'));
    config.reopenOlderLibrary();
    assert.deepEqual([config.load().sermonFolder, config.databasePath()], [path.resolve('/moved'), database]);
    assert.throws(() => config.reopenOlderLibrary(), /no older library/);

    // Paths an earlier version saved without a library ever being made: nothing is chosen
    const never = path.join(path.dirname(file), 'sermon_index.db');
    fs.writeFileSync(file, JSON.stringify({ sermonFolder: path.resolve('/Documents/Sermons'), databaseLocation: never }));
    assert.deepEqual([config.load().sermonFolder, config.databasePath()], ['', null]);
    fs.writeFileSync(never, '');
    assert.equal(config.databasePath(), never);
  });
});
