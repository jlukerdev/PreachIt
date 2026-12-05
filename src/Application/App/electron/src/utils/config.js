const fs = require('fs');
const path = require('path');
const os = require('os');
const { app } = require('electron');

const isString = (v) => typeof v === 'string';
const isBoolean = (v) => typeof v === 'boolean';
// A relative path would resolve against the process's working directory
const isAbsolutePath = (v) => isString(v) && path.isAbsolute(v);

// Settings the renderer may change through update(), with their checks.
// uiVersion is not here: main changes it through switch-ui, which reloads.
const UPDATABLE_KEYS = {
  apiKey: isString,
  sermonFolder: isAbsolutePath,
  databaseLocation: isAbsolutePath,
  enableClaudeIntegration: isBoolean,
  claudeModel: isString,
  libraryFolders: (v) => Array.isArray(v) && v.every(isString),
  theme: (v) => ['dark', 'light', 'system'].includes(v)
};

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
      // 'legacy' (the original renderer) | 'v2' (the Svelte renderer).
      // The legacy UI stays the default until the new one covers search and
      // scripture (Phase 3); --legacy-ui / --new-ui override this per launch.
      uiVersion: 'legacy'
    };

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
        return { ...this.defaultConfig, ...JSON.parse(data) };
      }
    } catch (error) {
      console.error('Error loading config:', error);
    }
    return { ...this.defaultConfig };
  }

  save(config) {
    try {
      this.ensureConfigDir();
      fs.writeFileSync(this.configFile, JSON.stringify(config, null, 2));
      return true;
    } catch (error) {
      console.error('Error saving config:', error);
      return false;
    }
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
