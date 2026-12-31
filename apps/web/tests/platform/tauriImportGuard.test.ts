import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { expect, it } from 'vitest';

const root = join(__dirname, '../..');
const sources = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.(ts|svelte)$/.test(file))
  .map((file) => [relative(root, join(root, 'src', file)).split(sep).join('/'), readFileSync(join(root, 'src', file), 'utf8')] as const);

it('only bridge.ts imports Tauri', () => {
  expect(sources.filter(([, text]) => text.includes('@tauri-apps/')).map(([file]) => file)).toEqual(['src/platform/tauri/bridge.ts']);
});

it('only the Windows builds load platform/tauri', () => {
  const users = sources.filter(([file, text]) => !file.startsWith('src/platform/tauri/') && /['"][^'"]*\/tauri\//.test(text));
  expect(users.map(([file]) => file).sort()).toEqual(['src/app/web.ts', 'src/dev/desktopDemo.ts', 'src/main.ts']);
  for (const [file, text] of users) expect(text, file).not.toMatch(/^import [^;]*\/tauri\//m);
});

it('every call of the page is a command of the Rust part, by the same name', () => {
  const names = (text: string, like: RegExp) => [...text.matchAll(like)].map((m) => m[1]!);
  const asked = names(readFileSync(join(root, 'src/platform/tauri/bridge.ts'), 'utf8'), /invoke\('(\w+)'/g);
  const lib = readFileSync(join(root, '../windows/src/lib.rs'), 'utf8');
  expect(asked.length).toBeGreaterThan(10);
  for (const name of asked) expect(lib, name).toMatch(new RegExp(`(shell|update)::${name}\\b`));
});
