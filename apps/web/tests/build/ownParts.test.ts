import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { ANDROID_ONLY, strayParts, WEB_ONLY, WINDOWS_ONLY, type Kind } from '../../build/ownParts';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'own-parts-'))));
afterEach(() => rmSync(dir, { recursive: true }));
const write = (name: string, content: string | Uint8Array): void => writeFileSync(join(dir, name), content);

test('finds the parts of the other app, and names file and word', () => {
  mkdirSync(join(dir, 'assets'));
  write('assets/a.js', 'x.registerPlugin("Bard")');
  write('b.js', 'code_verifier');
  expect(strayParts(dir, 'web')).toEqual(['assets/a.js: registerPlugin']);
  expect(strayParts(dir, 'android')).toEqual(['b.js: code_verifier']);
});

test('looks into every file, also one that is not text', () => {
  write('data.bin', new Uint8Array([0, 0xff, 0xfe, ...new TextEncoder().encode('putHandoff'), 0xc3]));
  expect(strayParts(dir, 'web')).toEqual(['data.bin: putHandoff']);
});

/** The names in a file are shortened, but the address must be there. */
test('finds a service worker by its address', () => {
  write('index.js', "navigator.serviceWorker.register('/bard/sw.js',{scope:'/bard/'})");
  expect(strayParts(dir, 'android')).toEqual(['index.js: /sw.js']);
  expect(readFileSync('vite.config.ts', 'utf8')).toContain("filename: 'sw.ts'");
});

/** A word that nobody uses any more would let everything through. */
test('the sources of each side trip the check of the other', () => {
  const found = (from: string, kind: Kind) => {
    for (const f of readdirSync(from).filter((f) => f.endsWith('.ts'))) write(f, readFileSync(`${from}/${f}`));
    return new Set(strayParts(dir, kind).map((s) => s.split(': ')[1]));
  };
  const web = found('src/platform/web', 'android');
  for (const word of WEB_ONLY.filter((w) => w !== '/sw.js')) expect(web, word).toContain(word);
  const android = found('src/platform/capacitor', 'web');
  for (const word of ANDROID_ONLY.filter((w) => w !== 'androidBridge')) expect(android, word).toContain(word);
  const windows = found('src/platform/tauri', 'web');
  expect(windows).toContain('media_names');
  expect(WINDOWS_ONLY).toContain('media_names');
});
