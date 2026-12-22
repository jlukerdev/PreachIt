'use strict';

/** An indexer run on the working database, told by its JSON lines rather than shown in the Indexing log. */

const { spawn } = require('node:child_process');

/**
 * @param {{command: string, args: string[], env: object}} how
 * @param {object} options the indexer's
 * @param {{signal: AbortSignal, progress?: (done: number, total: number, file: string|null) => void}} hooks
 * @returns {Promise<object>} its summary's counts ({} when it gives none). Rejects when it fails or is stopped
 */
function runIndexer({ command, args, env }, options, { signal, progress = () => {} }) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(command, [...args, JSON.stringify(options)], { env });
    const stop = () => child.kill();
    signal.addEventListener('abort', stop, { once: true });
    let rest = '';
    let summary = {};
    let problem = null;
    let printed = '';
    const read = (line) => {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (event?.type === 'progress') progress(event.done, event.total, event.file ?? null);
      else if (event?.type === 'summary') summary = event.data ?? {};
      else if (event?.level === 'error') problem = event.payload;
    };
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      lines.forEach(read);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { printed = (printed + chunk).slice(-4000); });
    let settled = false;
    const settle = (error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return reject(signal.reason);
      if (!error) return resolve(summary);
      if (printed) console.error('[migration] The indexer said:', printed);
      return reject(error);
    };
    child.on('error', (error) => settle(new Error(`The indexer couldn’t be started: ${error.message}`)));
    child.on('close', (code) => {
      read(rest);
      settle(code === 0 ? null : new Error(problem ?? `The indexer stopped (exit code ${code})`));
    });
  });
}

module.exports = { runIndexer };
