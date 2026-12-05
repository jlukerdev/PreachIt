// Renderer unit and component tests: tests/renderer/*.test.ts at the repo
// root (with the other suites), run in jsdom through the same Svelte plugin.
// Run: npx vitest run (from here), or npm test (all suites).
import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../../..');
const modules = path.join(here, 'node_modules');

export default defineConfig({
  // Keep Vite's cache in this package (it would otherwise land in a
  // node_modules folder next to the test files, at the repo root)
  cacheDir: path.join(modules, '.vite'),
  plugins: [svelte({ configFile: path.join(here, 'svelte.config.mjs'), compilerOptions: { hmr: false } })],
  server: { fs: { allow: [repo] } },
  resolve: {
    // Test files live outside this package: resolve their imports from here
    alias: [
      { find: /^@testing-library\/svelte$/, replacement: path.join(modules, '@testing-library/svelte/src/index.js') },
      { find: /^svelte$/, replacement: path.join(modules, 'svelte/src/index-client.js') },
    ],
    conditions: ['browser'],
  },
  test: {
    dir: path.join(repo, 'tests/renderer'),
    include: ['**/*.test.ts'],
    environment: 'jsdom',
    setupFiles: [path.join(repo, 'tests/renderer/setup.ts')],
    globals: false,
    server: { deps: { inline: [/svelte/, /@lucide/] } },
  },
});
