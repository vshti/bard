/**
 * Plan 1.3 Task 2: the popover's CSS contract (jsdom has no layout).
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

it('.popover has position: fixed and a z-index above .sheet-backdrop', () => {
  const popover = rule('.popover');
  expect(popover).toMatch(/position:\s*fixed/);
  expect(zIndex(popover)).toBeGreaterThan(zIndex(rule('.sheet-backdrop')));
});