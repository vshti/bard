/**
 * Owner rule (2026-12-22): every button and badge uses the Bard icons. Symbol
 * characters (⏸, ☁, ✕ …) are drawn by the device's fonts: iPads and Android
 * phones show many of them as emoji. This reads the sources of all screens.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const SYMBOL = /[\u2039\u203a\u2190-\u21ff\u2300-\u23ff\u2460-\u24ff\u25a0-\u27bf\u2900-\u2bff\ufe0f\u{1f000}-\u{1faff}]/u;
/** Written text that quotes another app's menu path. */
const ALLOWED = ['<b>Advanced → Go to {APP_NAME}</b>'];

it('no screen or component uses a symbol character as an icon', () => {
  const found: string[] = [];
  for (const file of readdirSync('src/ui', { recursive: true, encoding: 'utf8' })) {
    if (!/\.(svelte|ts|css)$/.test(file)) continue;
    const text = readFileSync(join('src/ui', file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ''))
      .replace(/(?<!:)\/\/.*/g, '');
    text.split('\n').forEach((line, i) => {
      if (SYMBOL.test(line) && !ALLOWED.some((a) => line.includes(a))) found.push(`${file}:${i + 1} ${line.trim()}`);
    });
  }
  expect(found).toEqual([]);
});
