import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { expect, it } from 'vitest';

it('only bridge.ts imports Capacitor', () => {
  const root = join(__dirname, '../..');
  const files = ['src', 'dev'].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' }).map((file) => join(root, dir, file)),
  );
  const importers = files
    .filter((file) => /\.(ts|svelte)$/.test(file) && readFileSync(file, 'utf8').includes('@capacitor/'))
    .map((file) => relative(root, file).split(sep).join('/'));
  expect(importers).toEqual(['src/platform/capacitor/bridge.ts']);
});
