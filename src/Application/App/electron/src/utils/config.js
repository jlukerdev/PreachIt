const fs = require('fs');
const path = require('path');
const os = require('os');
const { app } = require('electron');

class ConfigManager {
  constructor() {
    this.configDir = path.join(os.homedir(), '.sermon-index');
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
