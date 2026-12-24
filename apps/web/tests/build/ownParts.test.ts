import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { ANDROID_ONLY, strayParts, WEB_ONLY } from '../../build/ownParts';

const sources = (dir: string): Array<[string, string]> =>
  readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => [f, readFileSync(`${dir}/${f}`, 'utf8')]);

test('finds the parts of the other app, and names file and word', () => {
  expect(strayParts([['a.js', 'x.registerPlugin("Bard")'], ['b.js', 'code_verifier']], false)).toEqual(['a.js: registerPlugin']);
  expect(strayParts([['a.js', 'x.registerPlugin("Bard")'], ['b.js', 'code_verifier']], true)).toEqual(['b.js: code_verifier']);
});

/** A word that nobody uses any more would let everything through. */
test('the sources of each side trip the check of the other', () => {
  const found = (dir: string, android: boolean) => new Set(strayParts(sources(dir), android).map((s) => s.split(': ')[1]));
  const web = found('src/platform/web', true);
  for (const word of WEB_ONLY.filter((w) => !/register/i.test(w))) expect(web, word).toContain(word);
  const android = found('src/platform/capacitor', false);
  for (const word of ANDROID_ONLY.filter((w) => w !== 'androidBridge')) expect(android, word).toContain(word);
});
