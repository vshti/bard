// @vitest-environment jsdom
/** Plan 4.4: StarDict files, made here byte by byte. */
import { describe, expect, it } from 'vitest';
import { formsOf, lookUp, readInfo, type StarDict } from '../../src/core/dictionary/starDict';

const utf = (s: string): number[] => [...new TextEncoder().encode(s)];
const u32 = (n: number): number[] => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];

function dict(entries: Array<[string, number[]]>, { kinds = 'm', wide = 4 as 4 | 8, synonyms = [] as Array<[string, number]> } = {}): StarDict {
  const index: number[] = [];
  const texts: number[] = [];
  for (const [word, text] of entries) {
    index.push(...utf(word), 0, ...(wide === 8 ? u32(0) : []), ...u32(texts.length), ...u32(text.length));
    texts.push(...text);
  }
  return {
    info: { name: 'Test', words: entries.length, wide, kinds },
    index: new Uint8Array(index),
    synonyms: synonyms.length ? new Uint8Array(synonyms.flatMap(([w, n]) => [...utf(w), 0, ...u32(n)])) : null,
    texts: new Blob([new Uint8Array(texts)]),
  };
}
const texts = async (d: StarDict, ...words: string[]): Promise<string[]> => (await lookUp(d, words)).map((f) => f.text);

describe('what a dictionary says of itself', () => {
  it('is read', () => {
    expect(readInfo("StarDict's dict ifo file\r\nversion=3.0.0\r\nbookname=Oxford = small\r\nwordcount=12\r\nidxoffsetbits=64\r\nsametypesequence=tm\r\n")).toEqual({ name: 'Oxford = small', words: 12, wide: 8, kinds: 'tm' });
    expect(readInfo("StarDict's dict ifo file\n")).toEqual({ name: 'Dictionary', words: 0, wide: 4, kinds: '' });
  });
  it('or it is none', () => expect(readInfo('<html>')).toBeNull());
});

describe('looking up', () => {
  it('32 and 64 bits', async () => {
    for (const wide of [4, 8] as const) {
      const d = dict([['boat', utf('it floats')], ['harbour', utf('a place for boats')]], { wide });
      expect(await texts(d, 'harbour')).toEqual(['a place for boats']);
      expect(await texts(d, 'harb')).toEqual([]);
    }
  });
  it('the same spelling before one in capitals; the first word that is there; an order that is wrong', async () => {
    const d = dict([['zebra', utf('z')], ['Polish', utf('of Poland')], ['polish', utf('to rub')], ['Apple', utf('a')]]);
    expect(await texts(d, 'polish')).toEqual(['to rub']);
    expect(await texts(d, 'Polish')).toEqual(['of Poland']);
    expect(await texts(d, 'POLISH')).toEqual(['of Poland', 'to rub']);
    expect(await texts(d, 'nothing', 'apple', 'zebra')).toEqual(['a']);
  });
  it('several entries of one word, letters of others, other words for it', async () => {
    const d = dict([['bank', utf('of a river')], ['bank', utf('for money')], ['café', utf('coffee')]], { synonyms: [['shore', 0], ['CAFÉS', 2]] });
    expect(await texts(d, 'bank')).toEqual(['of a river', 'for money']);
    expect(await texts(d, 'café')).toEqual(['coffee']);
    expect(await lookUp(d, ['shore'])).toEqual([{ word: 'bank', text: 'of a river' }]);
  });
  it.each<[string, string, number[], string]>([
    ['said once, the last without an end', 'tm', [...utf('ˈhɑːbə'), 0, ...utf('a place')], 'ˈhɑːbə\na place'],
    ['said by each', '', [...utf('ma place'), 0, ...utf('W'), ...u32(3), 9, 9, 9, ...utf('hin <b>bold</b>'), 0], 'a place\nin bold'],
    ['HTML', 'h', utf('<div>one<br>two</div><script>x</script>'), 'one\ntwo'],
    ['XDXF', 'x', utf('<k>boat</k>\n<def>it <i>floats</i></def>'), 'boat\nit floats'],
    ['a sound alone', 'W', [1, 2, 3], ''],
    ['a size that is a lie', '', [...utf('W'), 255, 255, 255, 255, 1], ''],
  ])('kinds of text: %s', async (_, kinds, bytes, wanted) => {
    expect((await texts(dict([['w', bytes]], { kinds }), 'w')).join('')).toBe(wanted);
  });
  it('damaged: what is whole is found, the rest is nothing', async () => {
    const d = dict([['boat', utf('floats')], ['harbour', utf('place')]]);
    expect(await texts({ ...d, index: d.index.subarray(0, d.index.length - 3) }, 'boat')).toEqual(['floats']);
    expect(await texts({ ...d, index: d.index.subarray(0, d.index.length - 3) }, 'harbour')).toEqual([]);
    expect(await texts({ ...d, texts: new Blob(['x']) }, 'harbour')).toEqual([]);
    expect(await texts({ ...d, index: new Uint8Array(0) }, 'harbour')).toEqual([]);
  });
  it('a large one takes a moment only', async () => {
    const d = dict(Array.from({ length: 100_000 }, (_, i) => [`word${i}`, []] as [string, number[]]).concat([['last', utf('x')]]));
    const from = performance.now();
    expect(await texts(d, ...formsOf('lasted', 'en'), 'last')).toEqual(['x']);
    expect(performance.now() - from).toBeLessThan(500);
  });
});

it.each([
  ['Harbours', 'harbour'], ['running', 'run'], ['making', 'make'], ['tried', 'try'], ['stopped', 'stop'], ['boxes', 'box'], ['wolves', 'wolf'], ['happily', 'happy'], ['happier', 'happy'], ['captain’s', 'captain'], ['quickly', 'quick'],
])('%s can be a form of %s', (word, base) => expect(formsOf(word, 'en-US')).toContain(base));
it('other languages, and short words, are not taken apart', () => {
  expect(formsOf('Häuser', 'de')).toEqual(['Häuser', 'häuser']);
  expect(formsOf('bus', 'en')).toEqual(['bus', 'bu']);
  expect(formsOf('glass', 'en')).toEqual(['glass']);
});
