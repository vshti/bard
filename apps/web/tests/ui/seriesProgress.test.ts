import { describe, expect, it } from 'vitest';
import { seriesProgress, seriesProgressText } from '../../src/ui/libraryView';
import type { Book, IndexEntry, Library, ProgressRecord } from '../../src/ui/stores/app';

const HOUR = 3_600_000;
const book = (id: string, seriesIndex: number, over: Partial<Book> = {}): Book =>
  ({ id, kind: 'file', title: id, parts: [{ fileId: id, name: `${id}.m4b`, ext: 'm4b', size: 1 }], seriesId: 's', seriesIndex, sidecars: {}, ...over }) as Book;
const books = [book('a', 1), book('b', 2), book('c', 3)];
const lib = { rootId: 'r', books: Object.fromEntries(books.map((b) => [b.id, b])), series: { s: { id: 's', title: 'S', bookIds: ['a', 'b', 'c'], parentSeriesId: null, childSeriesIds: [] } }, top: [] } as unknown as Library;
const index = Object.fromEntries(books.map((b) => [b.id, { bookId: b.id, parts: [{ fileId: b.id, durationMs: 10 * HOUR }], chapters: [], meta: {} }])) as unknown as Record<string, IndexEntry>;
const rec = (bookId: string, ms: number, finished = false) => ({ bookId, partFileId: bookId, partOffsetMs: ms, bookPositionMs: ms, finished }) as unknown as ProgressRecord;
const of = (progress: Record<string, ProgressRecord>, ix = index) => seriesProgress({ library: lib, index: ix, progress }, 's');

describe('where the listener is in a series', () => {
  it('in the second of three', () => {
    const p = of({ a: rec('a', 10 * HOUR, true), b: rec('b', 5 * HOUR) });
    expect(p).toMatchObject({ total: 3, finished: 1, at: 2, begun: true, part: 0.5, leftMs: 15 * HOUR });
    expect(p.current?.id).toBe('b');
    expect(seriesProgressText(p)).toBe('Book 2 of 3, 15h left');
  });
  it('between two books, the next one is the one to go on with', () => {
    expect(seriesProgressText(of({ a: rec('a', 0, true) }))).toBe('Book 2 of 3, 20h left');
  });
  it('one that was begun goes before an earlier one that was not', () => {
    expect(of({ c: rec('c', 9 * HOUR) }).current?.id).toBe('c');
  });
  it('not started, and finished', () => {
    expect(seriesProgressText(of({}))).toBe('3 books, not started');
    expect(seriesProgressText(of({ a: rec('a', 0, true), b: rec('b', 0, true), c: rec('c', 0, true) }))).toBe('Finished, 3 books');
  });
  it('says no time while a length is unknown', () => {
    const { c: _, ...known } = index;
    expect(seriesProgressText(of({ a: rec('a', 0, true) }, known))).toBe('Book 2 of 3');
  });
  it('of two under way, the one used last', () => {
    const at = (r: ProgressRecord, listenedAt: string) => ({ ...r, listenedAt });
    expect(of({ a: at(rec('a', HOUR), '2026-01-01T00:00:00Z'), c: at(rec('c', HOUR), '2026-02-01T00:00:00Z') }).current?.id).toBe('c');
    expect(of({ a: at(rec('a', HOUR), '2026-03-01T00:00:00Z'), c: at(rec('c', HOUR), '2026-02-01T00:00:00Z') }).current?.id).toBe('a');
  });
  it('counts a book that is there to hear and to read once', () => {
    const ebook = book('a-text', 1, { parts: [], epub: { fileId: 'a-text', name: 'a.epub', size: 1 } } as Partial<Book>);
    const both = { ...lib, books: { ...lib.books, 'a-text': ebook }, series: { s: { ...lib.series.s!, bookIds: ['a', 'a-text', 'b', 'c'] } } } as Library;
    const inBoth = (progress: Record<string, ProgressRecord>) => seriesProgress({ library: both, index, progress }, 's');
    expect(seriesProgressText(inBoth({}))).toBe('3 books, not started');
    expect(inBoth({}).current?.id).toBe('a');
    expect(inBoth({ 'a-text': rec('a-text', HOUR) }).current?.id).toBe('a-text');
    expect(inBoth({ 'a-text': rec('a-text', 0, true) })).toMatchObject({ total: 3, finished: 1, at: 2, current: { id: 'b' }, leftMs: 20 * HOUR });
  });
});
