const fs = require('fs');
const path = require('path');
const os = require('os');
const { app } = require('electron');
const { DATABASE_NAME } = require('../main/library/paths');

const isString = (v) => typeof v === 'string';
const isBoolean = (v) => typeof v === 'boolean';
// A relative path would resolve against the process's working directory
const isAbsolutePath = (v) => isString(v) && path.isAbsolute(v);

// Settings the renderer may change through update(), with their checks
const UPDATABLE_KEYS = {
  apiKey: isString,
  sermonFolder: isAbsolutePath,
  enableClaudeIntegration: isBoolean,
  claudeModel: isString,
  libraryFolders: (v) => Array.isArray(v) && v.every(isString),
  theme: (v) => ['dark', 'light', 'system'].includes(v),
  setupComplete: isBoolean,
  // Ask your library (src/main/chat): on only when the user turns it on
  enableChat: isBoolean,
  chatModel: (v) => isString(v) && v.trim() !== '',
  // examine_sermons: reads each candidate sermon for the chat
  examineModel: (v) => isString(v) && v.trim() !== ''
};

// Keys the renderer never sees (publicConfig): the API key, and its
// encrypted form on disk
const SECRET_KEYS = ['apiKey', 'apiKeyEncrypted'];

// Settings of the classic interface (removed in 2.3): dropped when the
// config is read, so the next save leaves them out
const RETIRED_KEYS = ['uiVersion', 'uiVersionChosen'];

class ConfigManager {
  constructor() {
    // PREACHIT_CONFIG_DIR points a run at another config (and so another
    // database), for development and for checking a build against a copy of
    // the library; otherwise ~/.sermon-index
    this.configDir = process.env.PREACHIT_CONFIG_DIR
      ? path.resolve(process.env.PREACHIT_CONFIG_DIR)
      : path.join(os.homedir(), '.sermon-index');
    this.configFile = path.join(this.configDir, 'config.json');
    this.userPromptFile = path.join(this.configDir, 'prompt_template.txt');
    
    // Set default prompt file path based on dev or prod environment
    if (app.isPackaged) {
      // Production: load from bundled resources
      this.defaultPromptFile = path.join(process.resourcesPath, 'default_prompt_template.txt');
    } else {
      // Development: load from build directory
      this.defaultPromptFile = path.join(__dirname, '../../resources/default_prompt_template.txt');
    }
    
    this.defaultConfig = {
      apiKey: '',
      // The library folder; its database is in it (databasePath())
      sermonFolder: '',
      // Only a library from before the managed structure has its own database
      // location: openLibrary() drops it
      databaseLocation: null,
      // The older library left for a managed one, to go back to: {sermonFolder, databaseLocation}
      olderLibrary: null,
      lastIndexTime: null,
      version: '1.0.0',
      enableClaudeIntegration: false,
      claudeModel: 'claude-haiku-4-5',
      libraryFolders: [],
      // 'dark' | 'light' | 'system'
      theme: 'dark',
      // Set once the first-run setup is done (or a library was already open)
      setupComplete: false,
      // Ask your library: the chat (needs Claude and an API key as well)
      enableChat: false,
      chatModel: 'claude-opus-5-5',
      examineModel: 'claude-haiku-5-5'
    };
    // Encrypts the API key at rest (Electron safeStorage's async API, set by
    // main once the app is ready); until then, or where the OS offers no
    // keychain, the key stays in config.json as before
    this.secretStore = null;
    this.encryptionAvailable = false;
    // The key decrypted (or encrypted) last: load() and save() stay
    // synchronous by reading the key from here, filled in by setSecretStore()
    // and update() before they're needed
    this.secretCache = null;
    this.decrypting = null;

    this.ensureConfigDir();
  }

  ensureConfigDir() {
    if (!fs.existsSync(this.configDir)) {
      fs.mkdirSync(this.configDir, { recursive: true });
    }
  }

  load() {
    try {
      if (fs.existsSync(this.configFile)) {
        const data = fs.readFileSync(this.configFile, 'utf-8');
        const saved = JSON.parse(data);
        const config = { ...this.defaultConfig, ...saved };
        for (const key of RETIRED_KEYS) delete config[key];
        // Before 3.0 every save wrote these paths, chosen or not. That database
        // is on this computer, so one that isn't there was never made
        if (config.databaseLocation === path.join(this.configDir, DATABASE_NAME) && !fs.existsSync(config.databaseLocation)) {
          config.databaseLocation = null;
          config.sermonFolder = '';
        }
        if (config.apiKeyEncrypted) {
          config.apiKey = this.decryptKey(config.apiKeyEncrypted);
        }
        return config;
      }
    } catch (error) {
      console.error('Error loading config:', error);
    }
    return { ...this.defaultConfig };
  }

  save(config) {
    try {
      this.ensureConfigDir();
      fs.writeFileSync(this.configFile, JSON.stringify(this.toDisk(config), null, 2));
      return true;
    } catch (error) {
      console.error('Error saving config:', error);
      return false;
    }
  }

  // ----- the API key at rest

  /**
   * safeStorage (or a stand-in in tests): {isAsyncEncryptionAvailable,
   * encryptStringAsync, decryptStringAsync}. Resolves once the stored key is
   * decrypted, so load() can give it; a key the keychain asks to be
   * re-encrypted (rotated) is saved again.
   */
  async setSecretStore(store) {
    this.secretStore = store || null;
    this.secretCache = null;
    this.decrypting = null;
    this.encryptionAvailable = false;
    if (!this.secretStore) return;
    try {
      this.encryptionAvailable = !!(await this.secretStore.isAsyncEncryptionAvailable());
    } catch {
      this.encryptionAvailable = false;
    }
    const encrypted = this.savedField('apiKeyEncrypted');
    if (!encrypted || !this.encryptionAvailable) return;
    const shouldReEncrypt = await this.decryptKeyAsync(encrypted);
    if (shouldReEncrypt && this.secretCache) {
      const plain = this.secretCache.plain;
      if (await this.encryptKeyAsync(plain)) this.save(this.load());
    }
  }

  canEncrypt() {
    return !!this.secretStore && this.encryptionAvailable;
  }

  /** One field as saved in config.json, or undefined */
  savedField(key) {
    try {
      if (!fs.existsSync(this.configFile)) return undefined;
      return JSON.parse(fs.readFileSync(this.configFile, 'utf-8'))[key];
    } catch {
      return undefined;
    }
  }

  /**
   * Decrypt a stored key into the cache. Resolves with whether the keychain
   * asks for it to be re-encrypted; on failure the cache stays empty.
   */
  async decryptKeyAsync(encrypted) {
    try {
      const { result, shouldReEncrypt } = await this.secretStore.decryptStringAsync(Buffer.from(encrypted, 'base64'));
      this.secretCache = { encrypted, plain: result };
      return !!shouldReEncrypt;
    } catch (error) {
      console.error('Could not decrypt the API key:', error.message);
      return false;
    }
  }

  /** Encrypt a key into the cache, ready for save(); false if the keychain refused */
  async encryptKeyAsync(plain) {
    try {
      const encrypted = (await this.secretStore.encryptStringAsync(plain)).toString('base64');
      this.secretCache = { encrypted, plain };
      return true;
    } catch (error) {
      console.error('Could not encrypt the API key:', error.message);
      return false;
    }
  }

  /**
   * The key from its stored form, or '' if it can't be read (no keychain
   * access). Only the decrypted cache is used; a stored key that isn't in it
   * (config.json changed outside the app) is decrypted in the background for
   * the next load.
   */
  decryptKey(encrypted) {
    if (this.secretCache && this.secretCache.encrypted === encrypted) return this.secretCache.plain;
    if (this.canEncrypt() && (!this.decrypting || this.decrypting.encrypted !== encrypted)) {
      const pending = { encrypted };
      pending.done = this.decryptKeyAsync(encrypted).finally(() => {
        if (this.decrypting === pending) this.decrypting = null;
      });
      this.decrypting = pending;
    }
    return '';
  }

  /**
   * What goes into config.json: with a keychain, the key only encrypted
   * (apiKeyEncrypted); without one, or if it refused to encrypt this key, as
   * plain apiKey. An empty apiKey keeps an encrypted key that couldn't be
   * read (update({apiKey: ''}) removes it).
   */
  toDisk(config) {
    const out = { ...config };
    if (!out.databaseLocation) delete out.databaseLocation;
    if (!out.olderLibrary) delete out.olderLibrary;
    if (out.apiKey) {
      const cached = this.secretCache && this.secretCache.plain === out.apiKey ? this.secretCache.encrypted : null;
      if (this.canEncrypt() && cached) {
        out.apiKeyEncrypted = cached;
        delete out.apiKey;
        this.encryptFailed = false;
      } else {
        // The keychain refused (encryptKeyAsync said why): keep the key as
        // before 2.2 (plain) rather than fail every save; Settings says where
        // it is kept
        if (this.canEncrypt()) this.encryptFailed = true;
        delete out.apiKeyEncrypted;
      }
    } else {
      delete out.apiKey;
      if (!out.apiKeyEncrypted) delete out.apiKeyEncrypted;
    }
    return out;
  }

  /** Encrypt a key still saved in plain text, once a keychain is available */
  async secureStoredKey() {
    try {
      if (!this.canEncrypt()) return false;
      const plain = this.savedField('apiKey');
      if (!plain) return false;
      await this.encryptKeyAsync(plain);
      return this.save(this.load()) && !this.encryptFailed;
    } catch (error) {
      console.error('Could not encrypt the stored API key:', error.message);
      return false;
    }
  }

  /**
   * The config as the new UI sees it: never the key itself, only whether
   * one is saved, its last four characters, and where it is kept.
   */
  publicConfig(config = this.load()) {
    const out = { ...config };
    for (const key of SECRET_KEYS) delete out[key];
    out.databaseLocation = this.databasePath(config) ?? '';
    // As the chat's availability rule (src/main/chat/availability.js) reads it
    out.hasApiKey = typeof config.apiKey === 'string' && config.apiKey.trim() !== '';
    out.apiKeyHint = out.hasApiKey ? config.apiKey.trim().slice(-4) : null;
    out.apiKeyStorage = this.canEncrypt() && !this.encryptFailed ? 'keychain' : 'file';
    // Saved encrypted but not readable here (keychain access refused)
    out.apiKeyUnreadable = !config.apiKey && !!config.apiKeyEncrypted;
    return out;
  }

  get(key) {
    const config = this.load();
    return config[key];
  }

  set(key, value) {
    const config = this.load();
    config[key] = value;
    return this.save(config);
  }

  /**
   * Merge `changes` into the saved config. Only keys in UPDATABLE_KEYS are
   * taken; values are type-checked. Resolves with the saved config, or rejects.
   * Read-modify-write here (not in the renderer), so settings saved one at a
   * time never overwrite each other or what main saves (window bounds).
   */
  async update(changes) {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
      throw new Error('Invalid settings');
    }
    const config = this.load();
    for (const [key, value] of Object.entries(changes)) {
      const check = Object.hasOwn(UPDATABLE_KEYS, key) ? UPDATABLE_KEYS[key] : null;
      if (!check) {
        throw new Error(`Unknown setting: ${key}`);
      }
      if (!check(value)) {
        throw new Error(check === isAbsolutePath ? 'The sermon folder must be a full path' : `Invalid value for ${key}`);
      }
      // Another folder is another library, unless the database is kept apart from it
      if (key === 'sermonFolder' && !config.databaseLocation) {
        throw new Error('The library folder is changed by opening another library');
      }
      config[key] = value;
      if (key === 'apiKey') {
        config.apiKey = value.trim();
        // A new key replaces the encrypted one; '' removes the key
        delete config.apiKeyEncrypted;
      }
    }
    // A new key is encrypted before the save, which then writes it encrypted
    if ('apiKey' in changes && config.apiKey && this.canEncrypt()) {
      await this.encryptKeyAsync(config.apiKey);
    }
    if (!this.save(config)) {
      throw new Error('Could not save settings');
    }
    return config;
  }

  /** The library's database: in the library folder, unless one from before that says otherwise. null: no library chosen */
  databasePath(config = this.load()) {
    if (config.databaseLocation) return config.databaseLocation;
    return config.sermonFolder ? path.join(config.sermonFolder, DATABASE_NAME) : null;
  }

  /** Make a managed library's folder the library. Throws if it can't be saved. */
  openLibrary(folder) {
    if (!isAbsolutePath(folder)) throw new Error('The library folder must be a full path');
    const config = this.load();
    const { sermonFolder, databaseLocation } = config;
    const olderLibrary = databaseLocation ? { sermonFolder, databaseLocation } : config.olderLibrary;
    if (!this.save({ ...config, sermonFolder: path.resolve(folder), databaseLocation: null, olderLibrary })) {
      throw new Error('Could not save settings');
    }
  }

  /** Go back to the older library openLibrary() left */
  reopenOlderLibrary() {
    const config = this.load();
    if (!config.olderLibrary) throw new Error('There is no older library to go back to');
    if (!this.save({ ...config, ...config.olderLibrary, olderLibrary: null })) throw new Error('Could not save settings');
  }

  getPromptTemplate() {
    try {
      // Check if user has a custom prompt
      if (fs.existsSync(this.userPromptFile)) {
        return fs.readFileSync(this.userPromptFile, 'utf-8');
      }
      
      // Fall back to default prompt
      return this.getDefaultPromptTemplate();
    } catch (error) {
      console.error('Error loading prompt template:', error);
      return null;
    }
  }

  getDefaultPromptTemplate() {
    try {
      if (fs.existsSync(this.defaultPromptFile)) {
        return fs.readFileSync(this.defaultPromptFile, 'utf-8');
      }
      return null;
    } catch (error) {
      console.error('Error loading default prompt template:', error);
      return null;
    }
  }

  savePromptTemplate(promptText) {
    try {
      this.ensureConfigDir();
      fs.writeFileSync(this.userPromptFile, promptText, 'utf-8');
      return true;
    } catch (error) {
      console.error('Error saving prompt template:', error);
      return false;
    }
  }

  resetPromptTemplate() {
    try {
      if (fs.existsSync(this.userPromptFile)) {
        fs.unlinkSync(this.userPromptFile);
      }
      return true;
    } catch (error) {
      console.error('Error resetting prompt template:', error);
      return false;
    }
  }
}

module.exports = new ConfigManager();
