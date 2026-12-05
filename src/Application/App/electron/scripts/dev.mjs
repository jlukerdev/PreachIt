// `npm run dev`: serve the Svelte renderer with Vite (hot reload) and start
// Electron pointed at it, showing the new UI whatever the saved setting.
// Extra arguments go to Electron (`npm run dev -- --legacy-ui` for the old UI).
import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = await createServer({ configFile: path.join(root, 'vite.config.mjs') });
await server.listen();
const url = server.resolvedUrls.local[0];
console.log(`[dev] renderer served at ${url}`);

const args = process.argv.slice(2);
if (!args.includes('--legacy-ui')) args.push('--new-ui');
const child = spawn(electronPath, ['.', '--dev', ...args], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, VITE_DEV_SERVER_URL: url },
});
const stop = async (code) => {
  await server.close();
  process.exit(code ?? 0);
};
child.on('close', (code) => stop(code));
process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
