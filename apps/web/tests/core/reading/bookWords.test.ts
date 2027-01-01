// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { mayHold, plainText, searchBook, wantedIn } from '../../../src/core/reading/bookText';
import { jumpsOf, readWords, searchWords, unitAt } from '../../../src/core/reading/bookWords';
import type { EbookFiles } from '../../../src/core/reading/ebookFiles';

const page = (body: string): string => `<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`;
const TEXTS: Record<string, string> = {
  a: page('<h1>The  Lamp</h1>\n\n<p>A <b>lamp</b> by the <img src="x.png"/> sea.</p>'),
  b: page('<p>Señora Álvarez’s lamp, and  a\n lamp-lit page.</p><p>Λόγος</p>'),
};
const files = { text: async (path: string) => TEXTS[path]! };
const list = Object.keys(TEXTS).map((path) => ({ path, units: 1 }));
const words = async () => ({ v: 1 as const, key: 'k', toc: [], chapters: await readWords(files, list, async () => {}, () => false) });

it('knows the unit of every letter from where they jump', () => {
  const { text, units } = plainText(new DOMParser().parseFromString(TEXTS.a!, 'application/xhtml+xml').querySelector('body')!);
  const jumps = jumpsOf(units);
  expect(jumps.length).toBeLessThan(text.length / 2);
  expect(Array.from(text, (_, i) => unitAt(jumps, i))).toEqual(units);
});

it.each(['lamp', 'senora alvarez\'s', 'LAMP, and a', 'by the sea', 'λογος'])('finds %s at the same places as the search in an open book', async (query) => {
  const there = [];
  for await (const { hits } of searchBook(files as EbookFiles, list, query, new AbortController().signal)) there.push(...hits);
  const here = searchWords(await words(), query, 50);
  expect(here.length).toBeGreaterThan(0);
  expect(here.map(({ place, units, match }) => ({ place, units, match }))).toEqual(there.map(({ place, units, match }) => ({ place, units, match })));
});

it('no more than asked for, and nothing without words', async () => {
  expect(searchWords(await words(), 'lamp', 2)).toHaveLength(2);
  expect(searchWords(await words(), '  ', 9)).toEqual([]);
  expect(mayHold('The sea', wantedIn('lamp'))).toBe(false);
});
