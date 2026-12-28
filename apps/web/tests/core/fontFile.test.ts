/** Plan 4.3.1: what a font file says of itself. The files are made here, table by table. */
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readFont } from '../../src/core/reading/fontFile';
import { font, wide } from '../fakes/fonts';

describe('a TTF, OTF or WOFF', () => {
  it('family, weight, italic, variable', async () => {
    expect(await readFont(font({ names: [[3, 0x409, 1, 'Bookerly']] }), 'x.ttf')).toEqual({ family: 'Bookerly', weight: 400, italic: false, variable: false });
    expect(await readFont(font({ names: [[3, 0x409, 1, 'Bookerly']], weight: 700, italic: true, variable: true }), 'x.ttf')).toEqual({ family: 'Bookerly', weight: 700, italic: true, variable: true });
  });
  it('the family of all weights before that of four, and English before others', async () => {
    expect((await readFont(font({ names: [[3, 0x409, 1, 'Garamond Light'], [3, 0x409, 16, 'Garamond']] }), ''))?.family).toBe('Garamond');
    expect((await readFont(font({ names: [[3, 0x407, 1, 'Deutsch'], [3, 0x409, 1, 'English']] }), ''))?.family).toBe('English');
    expect((await readFont(font({ names: [[1, 0, 1, 'Old Mac']] }), ''))?.family).toBe('Old Mac');
  });
  it('a WOFF, whose tables are packed', async () => {
    expect(await readFont(font({ names: [[3, 0x409, 1, 'Bookerly Display Family']], weight: 300, pack: (b) => new Uint8Array(deflateSync(b)) }), '')).toMatchObject({ family: 'Bookerly Display Family', weight: 300 });
  });
  it('no name, no font, cut off anywhere: nothing, and no error', async () => {
    expect(await readFont(font({ names: [] }), 'a.ttf')).toBeNull();
    expect(await readFont(new TextEncoder().encode('<!doctype html>'.repeat(20)), 'a.ttf')).toBeNull();
    const whole = font({ names: [[3, 0x409, 1, 'Bookerly']] });
    for (let n = 0; n < whole.length; n += 3) await expect(readFont(whole.subarray(0, n), 'a.ttf')).resolves.toSatisfy((f) => f === null || (f as { family: string }).family === 'Bookerly');
  });
  it('random damage never throws', async () => {
    const whole = font({ names: [[3, 0x409, 1, 'Bookerly']], pack: (b) => new Uint8Array(deflateSync(b)) });
    let seed = 7;
    const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 400; i += 1) {
      const bad = whole.slice();
      for (let k = 0; k < 4; k += 1) bad[4 + random(bad.length - 4)] = random(256);
      await readFont(bad, 'a.woff');
    }
  });
  it('control characters and long names', async () => {
    expect((await readFont(font({ names: [[3, 0x409, 1, `A\u0000B\n${'c'.repeat(200)}`]] }), ''))?.family).toBe(`AB${'c'.repeat(58)}`);
    expect(wide('A')).toEqual([0, 65]);
  });
});

it.each([
  ['Bookerly-Regular.woff2', 'Bookerly', 400, false, false],
  ['Bookerly-BoldItalic.woff2', 'Bookerly', 700, true, false],
  ['EB_Garamond-SemiBold.woff2', 'EB Garamond', 600, false, false],
  ['Literata[opsz,wght].woff2', 'Literata', 400, false, true],
  ['Bookerly.woff2', 'Bookerly', 400, false, false],
  ['Bookerly-700.woff2', 'Bookerly', 700, false, false],
  ['bitter-latin-700-normal.woff2', 'bitter-latin', 700, false, false],
  ['BookerlyBoldItalic.woff2', 'Bookerly', 700, true, false],
  ['Bookerly Bold.woff2', 'Bookerly', 700, false, false],
  ['Bookerly-LightItalic.woff2', 'Bookerly', 300, true, false],
])('a WOFF2 by its file name: %s', async (name, family, weight, italic, variable) => {
  const bytes = new Uint8Array(100);
  bytes.set([...'wOF2'].map((c) => c.charCodeAt(0)));
  expect(await readFont(bytes, name)).toEqual({ family, weight, italic, variable });
});
