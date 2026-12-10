const fs = require('fs');
const path = require('path');
const os = require('os');
const { app } = require('electron');

const isString = (v) => typeof v === 'string';
const isBoolean = (v) => typeof v === 'boolean';
// A relative path would resolve against the process's working directory
const isAbsolutePath = (v) => isString(v) && path.isAbsolute(v);

// Settings the renderer may change through update(), with their checks
const UPDATABLE_KEYS = {
  apiKey: isString,
  sermonFolder: isAbsolutePath,
  databaseLocation: isAbsolutePath,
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
      sermonFolder: path.join(os.homedir(), 'Documents', 'Sermons'),
      databaseLocation: path.join(this.configDir, 'sermon_index.db'),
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
    // Encrypts the API key at rest (Electron safeStorage, set by main once the
    // app is ready); until then, or where the OS offers no keychain, the key
    // stays in config.json as before
    this.secretStore = null;
    // The last key decrypted, so saving unchanged settings doesn't re-encrypt
    this.secretCache = null;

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

  /** safeStorage (or a stand-in in tests): {isEncryptionAvailable, encryptString, decryptString} */
  setSecretStore(store) {
    this.secretStore = store || null;
    this.secretCache = null;
  }

  canEncrypt() {
    try {
      return !!this.secretStore && this.secretStore.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  /** The key from its stored form, or '' if it can't be read (no keychain access) */
  decryptKey(encrypted) {
    if (this.secretCache && this.secretCache.encrypted === encrypted) return this.secretCache.plain;
    if (!this.canEncrypt()) return '';
    try {
      const plain = this.secretStore.decryptString(Buffer.from(encrypted, 'base64'));
      this.secretCache = { encrypted, plain };
      return plain;
    } catch (error) {
      console.error('Could not decrypt the API key:', error.message);
      return '';
    }
  }

  encryptKey(plain) {
    if (this.secretCache && this.secretCache.plain === plain) return this.secretCache.encrypted;
    const encrypted = this.secretStore.encryptString(plain).toString('base64');
    this.secretCache = { encrypted, plain };
    return encrypted;
  }

  /**
   * What goes into config.json: with a keychain, the key only encrypted
   * (apiKeyEncrypted); without one, as plain apiKey. An empty apiKey keeps an
   * encrypted key that couldn't be read (update({apiKey: ''}) removes it).
   */
  toDisk(config) {
    const out = { ...config };
    if (out.apiKey) {
      let encrypted = null;
      if (this.canEncrypt()) {
        try {
          encrypted = this.encryptKey(out.apiKey);
          this.encryptFailed = false;
        } catch (error) {
          // The keychain refused: keep the key as before 2.2 (plain) rather
          // than fail every save; Settings says where it is kept
          console.error('Could not encrypt the API key:', error.message);
          this.encryptFailed = true;
        }
      }
      if (encrypted) {
        out.apiKeyEncrypted = encrypted;
        delete out.apiKey;
      } else {
        delete out.apiKeyEncrypted;
      }
    } else {
      delete out.apiKey;
      if (!out.apiKeyEncrypted) delete out.apiKeyEncrypted;
    }
    return out;
  }

  /** Encrypt a key still saved in plain text, once a keychain is available */
  secureStoredKey() {
    try {
      if (!this.canEncrypt() || !fs.existsSync(this.configFile)) return false;
      const saved = JSON.parse(fs.readFileSync(this.configFile, 'utf-8'));
      if (!saved.apiKey) return false;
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
   * taken; values are type-checked. Returns the saved config, or throws.
   * Read-modify-write here (not in the renderer), so settings saved one at a
   * time never overwrite each other or what main saves (window bounds).
   */
  update(changes) {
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
        throw new Error(check === isAbsolutePath
          ? `${key === 'databaseLocation' ? 'The database location' : 'The sermon folder'} must be a full path`
          : `Invalid value for ${key}`);
      }
      config[key] = value;
      if (key === 'apiKey') {
        config.apiKey = value.trim();
        // A new key replaces the encrypted one; '' removes the key
        delete config.apiKeyEncrypted;
      }
    }
    if (!this.save(config)) {
      throw new Error('Could not save settings');
    }
    return config;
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
