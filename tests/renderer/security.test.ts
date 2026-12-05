// Phase 2 acceptance: no HTML built from data in the new renderer, a strict
// CSP, and no native alert()/confirm().
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { APP, RENDERER } from './helpers';
import { CSP_PRODUCTION, CSP_DEV } from '../../src/Application/App/electron/vite.config.mjs';

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(svelte|ts|js|html)$/.test(entry.name) ? [full] : [];
  });
}

// Comments may name what they replace ("replaces every alert()"): drop them
const stripComments = (text: string) =>
  text.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');

const files = sourceFiles(RENDERER).map((file) => ({
  file: path.relative(RENDERER, file),
  text: stripComments(fs.readFileSync(file, 'utf8')),
}));

const offenders = (pattern: RegExp, only?: RegExp) =>
  files.filter((f) => (!only || only.test(f.file)) && pattern.test(f.text)).map((f) => f.file);

describe('renderer source', () => {
  it('has files to check', () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it('never assigns HTML (innerHTML, outerHTML, insertAdjacentHTML, document.write)', () => {
    expect(offenders(/\b(innerHTML|outerHTML|insertAdjacentHTML)\b|document\.write\s*\(/)).toEqual([]);
  });

  it('never renders raw HTML in Svelte ({@html})', () => {
    expect(offenders(/\{@html\b/)).toEqual([]);
  });

  it('never evaluates strings as code', () => {
    expect(offenders(/\beval\s*\(|new Function\s*\(/)).toEqual([]);
  });

  it('has no style attributes, which the CSP blocks (use style: directives)', () => {
    expect(offenders(/<[a-zA-Z][^>]*\sstyle\s*=/, /\.svelte$|\.html$/)).toEqual([]);
  });

  it('uses toasts and dialogs, never alert() / confirm() / prompt()', () => {
    expect(offenders(/(window\.|globalThis\.|[^.\w])(alert|prompt)\s*\(/)).toEqual([]);
    expect(offenders(/(window|globalThis)\.confirm\s*\(/)).toEqual([]);
    // Every confirm( call is the dialog store's
    const confirmUsers = files.filter((f) => /[^.\w]confirm\s*\(/.test(f.text) && !f.file.endsWith('dialogs.svelte.ts'));
    for (const f of confirmUsers) expect(f.text, f.file).toMatch(/import \{[^}]*\bconfirm\b[^}]*\} from '[./]+(lib\/)?(stores\/)?dialogs\.svelte'/);
  });
});

describe('content security policy', () => {
  const html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');

  it('index.html carries the policy placeholder the build fills in', () => {
    expect(html).toContain('http-equiv="Content-Security-Policy" content="__CONTENT_SECURITY_POLICY__"');
  });

  it('production allows nothing inline and nothing remote', () => {
    expect(CSP_PRODUCTION).toContain("default-src 'self'");
    expect(CSP_PRODUCTION).toContain("style-src 'self'");
    expect(CSP_PRODUCTION).toContain("img-src 'self' data:");
    expect(CSP_PRODUCTION).not.toMatch(/unsafe-inline|unsafe-eval|https?:|ws:/);
  });

  it('dev relaxes only styles and the local websocket', () => {
    expect(CSP_DEV).toContain("style-src 'self' 'unsafe-inline'");
    expect(CSP_DEV).not.toMatch(/script-src[^;]*unsafe/);
  });

  it('the built renderer, when present, has the production policy', () => {
    const built = path.join(APP, 'renderer-dist/index.html');
    if (!fs.existsSync(built)) return;
    expect(fs.readFileSync(built, 'utf8')).toContain(`content="${CSP_PRODUCTION}"`);
  });
});

describe('reduced motion', () => {
  it('every animation not timed by a motion token has a prefers-reduced-motion rule beside it', () => {
    const animated = files.filter(
      (f) => /\.svelte$/.test(f.file) && /animation:\s*(?!none)[a-z][^;]*\d+(\.\d+)?m?s/.test(f.text),
    );
    expect(animated.length).toBeGreaterThan(0);
    expect(animated.filter((f) => !/prefers-reduced-motion:\s*reduce/.test(f.text)).map((f) => f.file)).toEqual([]);
  });

  it('transitions use the motion tokens (zeroed for reduced motion)', () => {
    const tokens = fs.readFileSync(path.join(RENDERER, 'styles/tokens.css'), 'utf8');
    expect(tokens).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{\s*--motion-fast: 0ms;\s*--motion-base: 0ms;/);
    const literal = files.filter((f) => /transition:[^;]*\d+m?s/.test(f.text.replace(/var\(--motion-[a-z]+\)/g, '')));
    expect(literal.map((f) => f.file)).toEqual([]);
  });
});
