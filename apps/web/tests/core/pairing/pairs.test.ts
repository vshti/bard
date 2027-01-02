import { expect, test } from 'vitest';
import { changePair, joinPairs, mergePairs, NO_PAIRS, parsePairs, readyPairs, settlePair, soundBytesOf, soundKeyOf, type AllPairs } from '../../../src/core/pairing/pairs';
import { pairedTable, withLengths } from '../../../src/core/pairing/table';
import { Narration } from '../../../src/core/reading/narration';
import type { Book, Library } from '../../../src/core/types';
import { range, said } from '../../fixtures/pairBook';

const at = (s: number) => new Date(Date.UTC(2027, 0, 1, 12, 0, s));
const audio = (id: string, over: Partial<Book> = {}): Book => ({ id, kind: 'file', title: id, seriesId: null, seriesIndex: null, sidecars: {}, parts: [{ fileId: id, name: id, ext: 'mp3', size: 70 }], ...over }) as Book;
const ebook = (id: string, over: Partial<Book> = {}): Book => audio(id, { parts: [], epub: { fileId: id, name: id, size: 9 } as Book['epub'], ...over });
const libraryOf = (books: Book[], over: Partial<Library> = {}): Library => ({ rootId: 'r', books: Object.fromEntries(books.map((b) => [b.id, b])), series: {}, top: books.map((b) => ({ type: 'book', id: b.id })), ...over }) as Library;
const key = (id: string) => `key of ${id}`;
const ready = (all: AllPairs, e: string, a: string) => settlePair(all, e, a, { key: key(a), is: 'ready' });

test('the later word counts, on every device, whichever comes first', () => {
  const one = changePair(NO_PAIRS, 'e', 'a', at(1));
  const two = changePair(one, 'e', 'b', at(2));
  const none = changePair(one, 'e', null, at(3));
  expect(mergePairs(one, two)).toEqual(mergePairs(two, one));
  expect(mergePairs(none, two).books.e).toEqual({ at: at(3).toISOString(), to: null });
  // A clock that is behind.
  expect(changePair(none, 'e', 'a', at(0)).books.e!.at > none.books.e!.at).toBe(true);
  expect(changePair(NO_PAIRS, 'e', null, at(0))).toBe(NO_PAIRS);
});

test('what came of it is kept over the pair alone, but not over a later word', () => {
  const one = changePair(NO_PAIRS, 'e', 'a', at(1));
  const done = ready(one, 'e', 'a');
  expect(mergePairs(one, done)).toEqual(done);
  expect(mergePairs(done, one)).toEqual(done);
  expect(mergePairs(done, changePair(one, 'e', 'b', at(2))).books.e!.to).toBe('b');
  expect(ready(done, 'e', 'a')).toBe(done);
  expect(ready(one, 'e', 'b')).toBe(one);
});

test('a file is read back, a broken line in it left out, and a newer one never', () => {
  const all = ready(changePair(changePair(NO_PAIRS, 'e', 'a', at(1)), 'f', null, at(2)), 'e', 'a');
  expect(parsePairs(JSON.stringify(all))).toEqual(all);
  expect(parsePairs(JSON.stringify({ schemaVersion: 1, books: { ...all.books, x: { at: 'never', to: 'a' }, y: null, z: { at: at(1).toISOString(), to: 4 } } }))).toEqual(all);
  expect(parsePairs('{"schemaVersion":2}')).toBe('newer');
  expect(parsePairs('{')).toBeNull();
});

test('only what is settled for these files is one book, and an audiobook is the voice of one', () => {
  const lib = libraryOf([ebook('e'), ebook('f'), audio('a'), audio('b')]);
  let all = changePair(NO_PAIRS, 'e', 'a', at(1));
  expect(readyPairs(all, lib, key).size).toBe(0);
  all = ready(all, 'e', 'a');
  expect([...readyPairs(all, lib, key)]).toEqual([['e', 'a']]);
  expect(readyPairs(all, lib, (id) => `${key(id)} newer`).size).toBe(0);
  expect(readyPairs(all, libraryOf([ebook('e')]), key).size).toBe(0);
  expect(readyPairs(all, libraryOf([ebook('e'), ebook('a')]), key).size).toBe(0);
  expect([...readyPairs(ready(changePair(all, 'f', 'a', at(5)), 'f', 'a'), lib, key)]).toEqual([['f', 'a']]);
  expect(readyPairs(settlePair(all, 'e', 'a', { key: key('a'), is: 'other' }), lib, key).size).toBe(0);
});

test('the ebook stands in the series of its audiobook, and the series of the audiobook stays', () => {
  const lib = libraryOf([ebook('e'), audio('a', { seriesId: 's', seriesIndex: 2 }), audio('b', { seriesId: 's', seriesIndex: 3 })], {
    series: { s: { id: 's', title: 'S', bookIds: ['a', 'b'] } } as unknown as Library['series'],
    top: [{ type: 'series', id: 's' }, { type: 'book', id: 'e' }] as Library['top'],
  });
  const got = joinPairs(lib, new Map([['e', 'a']]));
  expect(got.books.e).toMatchObject({ seriesId: 's', seriesIndex: 2 });
  expect(got.series.s!.bookIds).toEqual(['a', 'e', 'b']);
  expect(got.top).toEqual([{ type: 'series', id: 's' }]);
  expect(joinPairs(lib, new Map())).toBe(lib);
  expect([soundBytesOf(lib.books.e!, lib, new Map([['e', 'a']])), soundBytesOf(lib.books.e!, lib, new Map())]).toEqual([70, 9]);
});

test('other files have another key', () => {
  const keys = ['a:1', 'a:2', 'b:1', 'a:1|b:1'].map(soundKeyOf);
  expect(new Set(keys).size).toBe(4);
  expect(soundKeyOf('a:1')).toBe(keys[0]);
});

test('the table has every file of the audiobook, and its lengths can be put right later', () => {
  const text = `\n${range(0, 20).join(' ')}\n`;
  const chapters = [{ path: 'c.xhtml', units: text.length }];
  const sound = (fileId: string, from: number, to: number) => ({ fileId, size: 5, ext: 'mp3', durationMs: 50_000, lines: said(range(from, to)) });
  const make = (sounds: Array<ReturnType<typeof sound>>) =>
    pairedTable({ chapters, texts: [{ text, units: Array.from(text, (_, i) => i) }], sounds, toc: [{ title: 'One', place: { chapter: 0, unit: 0 } }], of: 'k' });
  const table = make([{ ...sound('zero', 0, 0), lines: said(['thank you for listening to this']) }, sound('one', 0, 10), sound('two', 10, 20)])!;
  expect(table.audio.map((a) => a.fileId)).toEqual(['zero', 'one', 'two']);
  expect(table.of).toBe('k');
  expect([...table.file]).toEqual([...Array<number>(10).fill(1), ...Array<number>(10).fill(2)]);
  const n = new Narration('E', withLengths(table, [{ fileId: 'two', durationMs: 77_000 }]));
  expect(n.parts.parts.map((p) => [p.fileId, p.durationMs])).toEqual([['E!paired/zero.mp3', 50_000], ['E!paired/one.mp3', 50_000], ['E!paired/two.mp3', 77_000]]);
  expect(make([{ ...sound('one', 0, 0), lines: said(Array.from({ length: 20 }, (_, i) => `nothing of number ${i} is anywhere in that ebook at all`)) }])).toBeNull();
});
