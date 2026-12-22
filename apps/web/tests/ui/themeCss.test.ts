/**
 * Plan 1.4 Task 1: the near-black theme's tokens. jsdom does no layout, so
 * this reads the stylesheet; tests/e2e/theme.spec.ts checks real pixels.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const read = (...p: string[]) => readFileSync(join(process.cwd(), ...p), 'utf8').replace(/\r\n/g, '\n');
const css = read('src', 'ui', 'app.css').replace(/\/\*[\s\S]*?\*\//g, '');

/** Every `selector { body }` with no nested block, media queries included. */
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));
const bodyOf = (selector: string) =>
  rules.filter((r) => r.selector === selector).map((r) => r.body).join('\n');
const initial = (name: string) => /initial-value:\s*([^;]+);/.exec(bodyOf(`@property ${name}`))?.[1];

it.each([
  ['--bg', '#0b0b0d'],
  ['--surface', '#141417'],
  ['--surface-solid', '#17171b'],
  ['--text', '#ededf0'],
  ['--text-dim', 'rgba(237, 237, 240, 0.62)'],
  ['--glass', 'rgba(255, 255, 255, 0.05)'],
  ['--glass-strong', 'rgba(255, 255, 255, 0.1)'],
  ['--glass-border', 'rgba(255, 255, 255, 0.07)'],
  ['color-scheme', 'dark'],
])(':root has %s: %s', (name, value) => {
  expect(bodyOf(':root')).toContain(`\n  ${name}: ${value};`);
});

it('the app accent is gold and the book colours keep their defaults', () => {
  expect(initial('--tint-accent')).toBe('#f0d68e');
  expect(initial('--book-tint-1')).toBe('#3d3267');
  expect(initial('--book-tint-2')).toBe('#295470');
  expect(initial('--book-accent')).toBe('#8376ef');
});

it('no page background is a gradient', () => {
  const html = rules.filter((r) => /^html\b/.test(r.selector));
  expect(html.length).toBeGreaterThan(0);
  for (const r of html) expect(r.body, r.selector).not.toMatch(/gradient/);
  expect(bodyOf('html')).toMatch(/background:\s*var\(--bg\)/);
});

it('nothing is written in the dark tint, and nothing is frosted', () => {
  for (const r of rules) {
    expect(r.body, r.selector).not.toMatch(/(^|[\s;])color:\s*var\(--tint-1\)/);
    expect(r.body, r.selector).not.toMatch(/backdrop-filter/);
  }
});

it('the browser and the installed app use the page colour', () => {
  for (const file of ['index.html', 'vite.config.ts']) {
    expect(read(file), file).toContain('#0b0b0d');
    expect(read(file), file).not.toContain('#14121f');
  }
});
