// Vite build for the Svelte renderer (src/renderer → renderer-dist/).
// Dev: `npm run dev` (scripts/dev.mjs) serves it and points Electron at the
// server; production loads renderer-dist/index.html from disk.
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// Content Security Policy, injected into index.html (§2.2 of the plan).
// Production: everything from the app bundle only; no inline script or style
// (style attributes are blocked too: dynamic styles go through Svelte's
// style: directive, which sets them via the CSSOM).
// Dev: Vite injects <style> tags and talks to its server over a websocket.
export const CSP_PRODUCTION = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
export const CSP_DEV = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' ws://localhost:* ws://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function contentSecurityPolicy() {
  return {
    name: 'preachit-csp',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        const policy = ctx.server ? CSP_DEV : CSP_PRODUCTION;
        return html.replace('__CONTENT_SECURITY_POLICY__', policy);
      },
    },
  };
}

export default defineConfig({
  root: path.join(here, 'src/renderer'),
  base: './',
  plugins: [svelte({ configFile: path.join(here, 'svelte.config.mjs') }), contentSecurityPolicy()],
  build: {
    outDir: path.join(here, 'renderer-dist'),
    emptyOutDir: true,
    // Electron 45 ships a current Chromium
    target: 'chrome130',
    // Keep the CSS in files (style-src 'self'), never inlined
    assetsInlineLimit: 0,
    cssCodeSplit: false,
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
