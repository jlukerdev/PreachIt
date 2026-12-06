// Phase 2 acceptance: both themes pass WCAG AA on their token pairs.
// Reads the hex values straight from tokens.css.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { RENDERER } from './helpers';

const css = fs.readFileSync(path.join(RENDERER, 'styles/tokens.css'), 'utf8');

function themeTokens(theme: 'dark' | 'light'): Record<string, string> {
  const block = new RegExp(`\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`).exec(css);
  if (!block) throw new Error(`no ${theme} block`);
  const tokens: Record<string, string> = {};
  for (const [, name, value] of block[1].matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) tokens[name] = value;
  return tokens;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES = ['bg-app', 'bg-surface', 'bg-raised', 'bg-hover', 'bg-selected', 'bg-field'];
// [foreground, background(s), minimum ratio]
const PAIRS: Array<[string, string[], number]> = [
  ['text-primary', SURFACES, 4.5],
  ['text-secondary', SURFACES, 4.5],
  ['text-tertiary', ['bg-app', 'bg-surface', 'bg-raised', 'bg-field'], 4.5],
  ['accent-fg', ['bg-app', 'bg-surface', 'bg-raised', 'accent-subtle'], 4.5],
  ['text-on-accent', ['accent', 'accent-hover'], 4.5],
  ['success-fg', ['success-bg', 'bg-surface'], 4.5],
  ['warning-fg', ['warning-bg', 'bg-surface'], 4.5],
  ['danger-fg', ['danger-bg', 'bg-surface', 'bg-raised'], 4.5],
  ['info-fg', ['info-bg', 'bg-surface'], 4.5],
  ['scripture', ['scripture-bg', 'bg-surface', 'bg-raised', 'bg-selected'], 4.5],
  ['topic', ['topic-bg', 'bg-surface'], 4.5],
  ['series', ['series-bg', 'bg-surface'], 4.5],
  ['location', ['location-bg', 'bg-surface'], 4.5],
  // Non-text: control borders and the focus ring need 3:1 (WCAG 1.4.11)
  ['border-control', ['bg-surface', 'bg-app'], 3],
  ['focus-ring', ['bg-app', 'bg-surface', 'bg-raised'], 3],
];

describe.each(['dark', 'light'] as const)('%s theme', (theme) => {
  const tokens = themeTokens(theme);

  it('defines every semantic token the other theme defines', () => {
    const other = themeTokens(theme === 'dark' ? 'light' : 'dark');
    const missing = Object.keys(other).filter((name) => !(name in tokens));
    expect(missing).toEqual([]);
  });

  for (const [fg, bgs, min] of PAIRS) {
    for (const bg of bgs) {
      it(`${fg} on ${bg} ≥ ${min}:1`, () => {
        expect(tokens[fg], fg).toBeDefined();
        expect(tokens[bg], bg).toBeDefined();
        expect(contrast(tokens[fg], tokens[bg])).toBeGreaterThanOrEqual(min);
      });
    }
  }
});

// Heat cells (HeatCell.svelte) mix the accent into bg-surface up to the
// theme's --heat-max; text-primary must pass AA on every shade up to it.
describe.each(['dark', 'light'] as const)('%s theme heat cells', (theme) => {
  const tokens = themeTokens(theme);
  const block = new RegExp(`\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`).exec(css)![1];
  const heatMax = Number(/--heat-max:\s*(\d+(?:\.\d+)?)%/.exec(block)?.[1]);
  const mix = (a: string, b: string, p: number) =>
    '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * p + parseInt(b.slice(i, i + 2), 16) * (1 - p)).toString(16).padStart(2, '0')).join('');

  it('defines --heat-max', () => expect(heatMax).toBeGreaterThan(0));

  it('text-primary on every shade up to --heat-max ≥ 4.5:1', () => {
    for (let level = 0.12; level <= 1.0001; level += 0.02) {
      const shade = mix(tokens['accent'], tokens['bg-surface'], (level * heatMax) / 100);
      expect(contrast(tokens['text-primary'], shade), `${Math.round(level * heatMax)}%`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
