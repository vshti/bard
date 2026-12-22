/**
 * Plan 1.2 Task 13 polish (M13, L7, L8, L12). jsdom does no layout, so these
 * read the stylesheets.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src', 'ui', 'app.css'), 'utf8').replace(/\r\n/g, '\n');
const setup = readFileSync(join(process.cwd(), 'src', 'ui', 'screens', 'Setup.svelte'), 'utf8').replace(/\r\n/g, '\n');

function rule(selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(^|\\n)${esc}\\s*\\{([^}]*)\\}`).exec(css);
  if (!m) throw new Error(`no rule for ${selector}`);
  return m[2]!;
}

it('links use the contrast-checked text colour and are underlined (M13)', () => {
  const a = rule('a');
  expect(a).toMatch(/color:\s*var\(--tint-on\)/);
  expect(a).toMatch(/text-decoration:\s*underline/);
});

it('a focus-visible ring in the glass style (L12)', () => {
  expect(rule(':focus-visible')).toMatch(/outline:\s*2px solid/);
});

it.each(['.player-collapse,\n.player-chapters,\n.player-more', '.chip', '.sheet-close', '.back', 'button.link', '.sheet-tabs button'])('%s is at least 44 px (L8)', (sel) => {
  const body = rule(sel);
  expect(body).toMatch(/min-height:\s*44px/);
  expect(body).toMatch(/min-width:\s*44px/);
});

it('reduced motion stops the scan-bar animation (L7)', () => {
  expect(setup).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.scan-bar span\s*\{[^}]*animation:\s*none/);
});

it('placeholder covers draw a serif drop cap (plan 1.2 Task 15)', () => {
  const body = rule('.cover.placeholder::before');
  expect(body).toMatch(/content:\s*attr\(data-initial\)/);
  expect(body).toMatch(/font-family:[^;]*serif/);
});
