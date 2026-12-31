/** Plan 7: what a book's details say. */
import { describe, expect, it } from 'vitest';
import { fileFacts, lengthText, pathIn, placeText, relatedBooks } from '../../src/ui/bookFacts';
import { FROST, LANTERN, nestedIndex, nestedLibrary, rec } from './nestedFixture';

const facts = (...args: Parameters<typeof fileFacts>): Record<string, string> => Object.fromEntries(fileFacts(...args));

describe('book facts', () => {
  it('where the reader is: what is left for the button, how much of it, and the day it was finished', () => {
    const { frost } = nestedIndex();
    expect(placeText(FROST, frost, undefined)).toEqual({ left: '', text: 'Not started · 6h 10m' });
    expect(placeText(FROST, frost, rec('frost', 11_100_000))).toEqual({ left: '3h 5m left', text: '50% of 6h 10m' });
    expect(placeText(FROST, undefined, rec('frost', 11_100_000))).toEqual({ left: '', text: 'Started' });
    const [day, now] = [Date.parse('2026-12-12T12:00:00') / 1000, Date.parse('2026-12-31T12:00:00')];
    expect(placeText(FROST, frost, rec('frost', 0, true), day, now)).toEqual({ left: '', text: 'Finished December 12 · 6h 10m' });
    expect(placeText(FROST, frost, rec('frost', 0, true))).toEqual({ left: '', text: 'Finished · 6h 10m' });
  });

  it('names its files, their size and where they are, and leaves out what is not known', () => {
    const book = { ...LANTERN, parts: [{ ...LANTERN.parts[0]!, createdTime: '2026-12-05T12:00:00Z' }, { ...LANTERN.parts[0]!, name: 'b.mp3', createdTime: '2026-12-06T12:00:00Z' }] };
    expect(facts(book, nestedIndex().lantern, 'Audiobooks / The Lantern Road')).toEqual({
      Kind: 'Audiobook',
      Files: '2 files, M4B, MP3',
      Size: '2 KB',
      Added: 'December 5, 2026',
      'In Drive': 'Audiobooks / The Lantern Road',
      'Details from': 'the files',
    });
  });

  it("a day that is only the file's own is not called the day it was added", () => {
    const book = { ...LANTERN, parts: [{ ...LANTERN.parts[0]!, modifiedTime: '2019-03-02T12:00:00Z' }] };
    expect(facts(book, undefined, '')).toMatchObject({ 'File from': 'March 2, 2019' });
  });

  it('a guessed length is not told', () => {
    const { frost } = nestedIndex();
    expect(lengthText(frost)).toBe('6h 10m');
    expect(lengthText({ ...frost!, unread: true })).toBe('');
    expect(lengthText({ ...frost!, ebook: { narrated: true, narrationMs: 3_600_000 } })).toBe('1h 0m of narration');
    expect(lengthText({ ...frost!, ebook: { narrated: false } })).toBe('');
  });

  it('the other books of the series, then those of the author that are not among them', () => {
    const state = { library: nestedLibrary(), index: nestedIndex() };
    state.index.lantern!.meta.author = ' ingrid vale ';
    const { series, author } = relatedBooks(state, FROST);
    expect(series.map((b) => b.id)).toEqual(['thaw']);
    expect(author.map((b) => b.id)).toEqual(['lantern']);
    state.index = {};
    expect(relatedBooks(state, LANTERN)).toEqual({ series: [], author: [] }); // nobody is known to have written them
  });

  it('of a long series, the nearest', () => {
    const library = nestedLibrary();
    const ids = Array.from({ length: 100 }, (_, i) => `n${i}`);
    library.books = Object.fromEntries(ids.map((id, i) => [id, { ...FROST, id, seriesId: 'long', seriesIndex: i }]));
    library.series = { long: { ...Object.values(library.series)[0]!, id: 'long', bookIds: ids } };
    const near = (i: number): string[] => relatedBooks({ library, index: {} }, library.books[`n${i}`]!).series.map((b) => b.id);
    for (const [i, first, last] of [[0, 1, 30], [60, 45, 75], [99, 69, 98]] as const) {
      expect([near(i).length, near(i)[0], near(i).at(-1)]).toEqual([30, `n${first}`, `n${last}`]);
    }
  });

  it('the way to a book through the folders', () => {
    const node = (id: string, ...children: object[]): never => ({ id, name: id.toUpperCase(), children }) as never;
    expect(pathIn(node('a', node('b'), node('c', node('d'))), 'd')).toEqual(['A', 'C', 'D']);
    expect(pathIn(node('a'), 'x')).toBeNull();
  });
});
