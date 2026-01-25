const { spawn } = require('child_process');
const path = require('path');

class ProcessManager {
  constructor() {
    this.processes = {};
  }

  // Spawn a Python process
  spawn(name, script, args = [], options = {}) {
    return new Promise((resolve, reject) => {
      try {
        const pythonProcess = spawn('python', [script, ...args], {
          cwd: options.cwd || path.dirname(script),
          env: { ...process.env, ...options.env },
          stdio: ['pipe', 'pipe', 'pipe'],
          ...options
        });

        this.processes[name] = {
          process: pythonProcess,
          startTime: Date.now(),
          output: [],
          errors: []
        };

        pythonProcess.stdout.on('data', (data) => {
          const message = data.toString();
          this.processes[name].output.push(message);
          if (options.onStdout) options.onStdout(message);
        });

        pythonProcess.stderr.on('data', (data) => {
          const message = data.toString();
          this.processes[name].errors.push(message);
          if (options.onStderr) options.onStderr(message);
        });

        pythonProcess.on('close', (code) => {
          if (options.onClose) options.onClose(code);
          delete this.processes[name];
        });

        pythonProcess.on('error', (error) => {
          reject(error);
        });

        resolve(pythonProcess);
      } catch (error) {
        reject(error);
      }
    });
  }

  // Kill a process
  kill(name) {
    if (this.processes[name]) {
      this.processes[name].process.kill();
      delete this.processes[name];
      return true;
    }
    return false;
  }

  // Get process info
  getInfo(name) {
    if (this.processes[name]) {
      const proc = this.processes[name];
      return {
        running: true,
        uptime: Date.now() - proc.startTime,
        outputLines: proc.output.length,
        errorLines: proc.errors.length,
        lastOutput: proc.output[proc.output.length - 1] || null
      };
    }
    return { running: false };
  }

  // Kill all processes
  killAll() {
    Object.keys(this.processes).forEach(name => {
      this.kill(name);
    });
  }

  // Is process running
  isRunning(name) {
    return this.processes[name] && this.processes[name].process.exitCode === null;
  }
}

module.exports = new ProcessManager();
