const fs = require('fs');
const path = require('path');
const os = require('os');

class ConfigManager {
  constructor() {
    this.configDir = path.join(os.homedir(), '.sermon-index');
    this.configFile = path.join(this.configDir, 'config.json');
    this.defaultConfig = {
      apiKey: '',
      sermonFolder: path.join(os.homedir(), 'Documents', 'Sermons'),
      databaseLocation: path.join(this.configDir, 'sermon_index.db'),
      serverPort: 5000,
      debugLogging: false,
      autoStartServer: false,
      lastIndexTime: null,
      version: '1.0.0',
      enableClaudeIntegration: false,
      libraryFolders: []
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
    return this.defaultConfig;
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
}

module.exports = new ConfigManager();
