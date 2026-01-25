const fs = require('fs');
const path = require('path');
const os = require('os');

class Logger {
  constructor(logDir = null) {
    this.logDir = logDir || path.join(os.homedir(), '.sermon-index', 'logs');
    this.ensureLogDir();
    this.currentLogFile = path.join(this.logDir, `app-${Date.now()}.log`);
  }

  ensureLogDir() {
    if (!fs.existsSync(this.logDir)) {
      fs.mkdirSync(this.logDir, { recursive: true });
    }
  }

  getTimestamp() {
    return new Date().toISOString();
  }

  log(level, message, data = null) {
    const timestamp = this.getTimestamp();
    const logMessage = `[${timestamp}] [${level.toUpperCase()}] ${message}`;
    const fullMessage = data ? `${logMessage} ${JSON.stringify(data)}` : logMessage;

    // Log to file
    try {
      fs.appendFileSync(this.currentLogFile, fullMessage + '\n');
    } catch (error) {
      console.error('Error writing to log file:', error);
    }

    // Log to console
    if (level === 'error') {
      console.error(logMessage, data || '');
    } else if (level === 'warn') {
      console.warn(logMessage, data || '');
    } else {
      console.log(logMessage, data || '');
    }
  }

  info(message, data) {
    this.log('info', message, data);
  }

  error(message, data) {
    this.log('error', message, data);
  }

  warn(message, data) {
    this.log('warn', message, data);
  }

  debug(message, data) {
    this.log('debug', message, data);
  }

  // Clean old logs (keep last 7 days)
  cleanOldLogs(days = 7) {
    try {
      const files = fs.readdirSync(this.logDir);
      const now = Date.now();
      const maxAge = days * 24 * 60 * 60 * 1000;

      files.forEach(file => {
        const filePath = path.join(this.logDir, file);
        const stat = fs.statSync(filePath);
        if (now - stat.mtime.getTime() > maxAge) {
          fs.unlinkSync(filePath);
          this.info(`Deleted old log file: ${file}`);
        }
      });
    } catch (error) {
      this.error('Error cleaning old logs:', error);
    }
  }
}

module.exports = new Logger();
