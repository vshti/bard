import { describe, expect, test } from 'vitest';
import { doublesIn, holesIn, lacksCover, notOwned, numbersText, problemsIn, troubleWith, type Shelves } from '../../../src/core/library/checkup';
import type { IndexEntry } from '../../../src/core/library/index';
import type { HardcoverSeries } from '../../../src/core/hardcover/series';
import type { Book, Library } from '../../../src/core/types';

const TODAY = '2026-12-31';
const book = (id: string, title: string, at: number | null = null, more: Partial<Book> = {}): Book =>
  ({ id, kind: 'file', title, parts: [{ fileId: id, name: `${id}.m4b`, ext: 'm4b', size: 8000 }], seriesId: 's', seriesIndex: at, sidecars: {}, ...more }) as Book;
const shelves = (books: Book[], matches: Record<string, number> = {}, authors: Record<string, string> = {}): Shelves => ({
  library: { rootId: 'r', top: [], books: Object.fromEntries(books.map((b) => [b.id, b])), series: { s: { id: 's', title: 'S', parentSeriesId: null, bookIds: books.filter((b) => b.seriesId === 's').map((b) => b.id), childSeriesIds: [] } } } as Library,
  index: Object.fromEntries(Object.entries(authors).map(([id, author]) => [id, { bookId: id, meta: { title: '', author } } as IndexEntry])),
  matchOf: (id) => matches[id],
});
const there: HardcoverSeries = {
  id: 1,
  name: 'S',
  books: [
    { id: 11, title: 'One', at: 1, date: '2010-01-05' },
    { id: 19, title: 'One and Two', at: 1, to: 2, isBox: true, date: '2015-01-05' },
    { id: 12, title: 'Two', at: 2, date: '2012-01-05' },
    { id: 22, title: 'Zwei', at: 2, date: '2013-01-05' },
    { id: 13, title: 'Between', at: 2.5, date: '2013-06-05' },
    { id: 14, title: 'Three', at: 3, date: '2014-01-05' },
    { id: 24, title: 'Three, first half', at: 3.1, isPart: true, date: '2014-01-05' },
    { id: 15, title: 'Four', at: 4, date: '2016-01-05' },
    { id: 17, title: 'Six', at: 6 },
    { id: 16, title: 'Five', at: 5, date: '2027-03-09' },
    { id: 18, title: 'A box set' },
  ],
};
const ofSeries = (s: Shelves) => {
  const { missing, coming } = notOwned(s, s.library.series.s!, there, TODAY);
  return [missing, coming].map((l) => l.map((b) => b.title));
};
const holes = (s: Shelves, known: HardcoverSeries | null = there) => holesIn(s, s.library.series.s!, known, TODAY);

describe('the books of a series that are not in the library', () => {
  test('one of each number, without box sets and parts, and those to come by their day', () => {
    expect(ofSeries(shelves([book('a', 'One', 1)], { a: 11 }))).toEqual([['Two', 'Between', 'Three', 'Four'], ['Five', 'Six']]);
  });
  test('it is there by its match wherever it lies, by its number, and by its title', () => {
    const books = [book('a', 'x'), book('b', 'y', null, { seriesId: null }), book('c', 'Unmatched', 3), book('d', 'Between')];
    expect(ofSeries(shelves(books, { a: 11, b: 22 }))[0]).toEqual(['Four']);
  });
  test('the match counts more than a number of its own', () => {
    expect(ofSeries(shelves([book('a', 'x', 4)], { a: 11 }))[0]).toEqual(['Two', 'Between', 'Three', 'Four']);
  });
  test('a box set has all its books, and a part of a book stands for it', () => {
    expect(ofSeries(shelves([book('a', 'x', 1), book('b', 'Three', 3.1)], { a: 19, b: 24 }))[0]).toEqual(['Between', 'Four']);
    expect(ofSeries(shelves([book('a', 'Three (1 of 2)', 3.1), book('b', 'One', 1)], { b: 11 }))[0]).toEqual(['Two', 'Between', 'Four']);
  });
});

describe('gaps', () => {
  test('are whole books before the last one that is there', () => {
    expect(holes(shelves([book('a', 'x', 1), book('c', 'y', 3)], { a: 11, c: 14 }))).toEqual([{ number: 2, title: 'Two' }]);
    expect(holes(shelves([book('a', 'x', 1), book('b', 'y', 2)], { a: 11, b: 12 }))).toEqual([]);
  });
  test('go by the numbers alone without Hardcover, but not by one number, nor by a year', () => {
    expect(holes(shelves([book('a', 'x', 2), book('c', 'y', 5)]), null)).toEqual([{ number: 1 }, { number: 3 }, { number: 4 }]);
    expect(holes(shelves([book('a', 'x', 4.1), book('c', 'y', 1)]), null)).toEqual([{ number: 2 }, { number: 3 }]);
    expect(holes(shelves([book('a', 'Room 42', 42)]), null)).toEqual([]);
    expect(holes(shelves([book('a', 'x', 1), book('b', '1984', 1984)]), null)).toEqual([]);
  });
  test('as text', () => {
    expect([[2], [2, 5], [2, 3], [1, 2, 3, 4, 7, 9]].map(numbersText)).toEqual(['2', '2 and 5', '2 and 3', '1 to 4, 7 and 9']);
  });
});

describe('the same book twice', () => {
  const ids = (s: Shelves) => doublesIn(s).map((g) => g.map((b) => b.id).sort());
  const top = { seriesId: null };
  test('by title and author, by its match, and by its file', () => {
    expect(ids(shelves([book('a', 'Dune', null, top), book('b', 'dune!', null, top), book('c', 'Dune', null, top)], {}, { a: 'Frank Herbert', b: 'Frank Herbert', c: 'Somebody Else' }))).toEqual([['a', 'b']]);
    expect(ids(shelves([book('a', 'Dune', null, top), book('b', 'Der Wüstenplanet', null, top)], { a: 5, b: 5 }))).toEqual([['a', 'b']]);
    const file = (id: string): Partial<Book> => ({ ...top, parts: [{ fileId: id, name: 'x.m4b', ext: 'm4b', size: 1, md5: 'm' }] });
    expect(ids(shelves([book('a', 'Track', null, file('a')), book('b', 'Dune', null, file('b'))]))).toEqual([['a', 'b']]);
  });
  test('not: the parts of one book, its ebook, and "Book 1" of two series', () => {
    expect(ids(shelves([book('a', 'War (1 of 2)', 4.1), book('b', 'War (2 of 2)', 4.2)], { a: 5, b: 5 }))).toEqual([]);
    expect(ids(shelves([book('a', 'War', 4.1), book('b', 'War', 4.2)], { a: 5, b: 5 }))).toEqual([]);
    expect(ids(shelves([book('a', 'Dune'), book('b', 'Dune', null, { parts: [], epub: { fileId: 'b', name: 'b.epub', size: 1 } })]))).toEqual([]);
    expect(ids(shelves([book('a', 'Book 1', 1), book('b', 'Book 1', 1, { seriesId: 't' })]))).toEqual([]);
  });
});

describe('what may not play', () => {
  const entry = (more: Partial<IndexEntry>): IndexEntry => ({ bookId: 'a', partsKey: '', meta: { title: 'a' }, parts: [{ fileId: 'a', durationMs: 1000 }], chapters: [], ...more });
  test('a file that answered and is no sound; not one that was never read', () => {
    expect(troubleWith(book('a', 'x'), entry({ durationEstimated: true, unread: false }))).toMatch(/couldn't be read as sound/);
    expect(troubleWith(book('a', 'x'), entry({ durationEstimated: true, unread: true }))).toBeNull();
    expect(troubleWith(book('a', 'x'), entry({ durationEstimated: true }))).toBeNull();
    expect(troubleWith(book('a', 'x'), entry({}))).toBeNull();
    expect(troubleWith(book('a', 'x'), undefined)).toBeNull();
  });
  test('an empty file, also before it was read, and an ebook that is locked', () => {
    const parts = ['1.mp3', '2.mp3'].map((name, i) => ({ fileId: name, name, ext: 'mp3' as const, size: i }));
    expect(troubleWith(book('a', 'x', null, { parts }), undefined)).toBe('1.mp3 is empty.');
    const ebook = book('a', 'x', null, { parts: [], epub: { fileId: 'a', name: 'a.epub', size: 1 } });
    expect(troubleWith(ebook, entry({ ebook: { narrated: false, locked: 'protected' } }))).toMatch(/copy-protected/);
  });
  test('no cover only once the book was read', () => {
    expect([entry({}), entry({ coverFileId: 'c' }), entry({ unread: true }), undefined].map(lacksCover)).toEqual([true, false, false, false]);
  });
});

test('nothing is said of hidden books, but they fill a gap', () => {
  const s = shelves([book('a', 'x', 1), book('b', 'y', 2), book('c', 'z', 3)]);
  const { b: _, ...books } = s.library.books;
  const shown = { ...s.library, books, series: { s: { ...s.library.series.s!, bookIds: ['a', 'c'] } } };
  const found = problemsIn({ ...s, index: Object.fromEntries(['a', 'b', 'c'].map((id) => [id, { bookId: id, meta: { title: '' }, parts: [] } as unknown as IndexEntry])) }, shown, (id) => id === 'c', () => null, TODAY);
  expect(found.holes).toEqual([]);
  expect(found.coverless.map((c) => c.book.id)).toEqual(['a']);
});
