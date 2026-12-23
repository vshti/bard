import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { expect, it } from 'vitest';

const root = join(__dirname, '../..');
/** Path and text of each source file. */
const sources = ['src', 'dev']
  .flatMap((dir) => readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' }).map((file) => join(root, dir, file)))
  .filter((file) => /\.(ts|svelte)$/.test(file))
  .map((file) => [relative(root, file).split(sep).join('/'), readFileSync(file, 'utf8')] as const);

it('only bridge.ts imports Capacitor', () => {
  const importers = sources.filter(([, text]) => text.includes('@capacitor/')).map(([file]) => file);
  expect(importers).toEqual(['src/platform/capacitor/bridge.ts']);
});

it('the rest of the app takes only types from platform/capacitor', () => {
  const app = sources.filter(([file]) => file.startsWith('src/') && !file.startsWith('src/platform/capacitor/'));
  const users = app.filter(([, text]) => /from '[^']*\/capacitor\//.test(text));
  expect(users.map(([file]) => file)).toContain('src/core/player/controller.ts');
  for (const [file, text] of users) {
    for (const [line] of text.matchAll(/^import[^;]*\/capacitor\/[^;]*;/gm)) expect(line, file).toMatch(/^import type /);
  }
});
