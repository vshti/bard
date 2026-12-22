/**
 * Plan 1.2 Task 9 (H1): jsdom has no layout, so the sheet's stacking is
 * guarded by reading the stylesheet.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src', 'ui', 'app.css'), 'utf8');

function rule(selector: string): string {
  const re = new RegExp(`(^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`);
  const m = re.exec(css);
  if (!m) throw new Error(`no rule for ${selector}`);
  return m[2]!;
}

function zIndex(body: string): number {
  return Number(/z-index:\s*(\d+)/.exec(body)?.[1] ?? NaN);
}

it('the sheet is fixed and stacked above its backdrop', () => {
  const sheet = rule('.sheet');
  expect(sheet).toMatch(/position:\s*fixed/);
  expect(zIndex(sheet)).toBeGreaterThan(zIndex(rule('.sheet-backdrop')));
});

it('the page keeps its scrollbar gutter, so locking scroll never changes its width', () => {
  expect(rule('html')).toMatch(/scrollbar-gutter:\s*stable/);
});
