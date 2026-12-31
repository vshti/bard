// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installLastBooks, lastBooks } from '../../src/ui/lastBooks';
import { coverUrls, hiddenBooks, library, progressByBook, type AppContext, type Book, type ProgressRecord } from '../../src/ui/stores/app';

const book = (id: string): Book => ({ id, kind: 'folder', title: id.toUpperCase(), parts: [], seriesId: null, seriesIndex: null, sidecars: {} });
const at = (day: number, over = {}): ProgressRecord => ({ updatedAt: `2026-12-0${day}`, bookPositionMs: 5, finished: false, ...over }) as ProgressRecord;
const books = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => [id, book(id)]));
const progress = { a: at(1), b: at(5), c: at(3), d: at(4), e: at(9, { finished: true }), f: at(8, { bookPositionMs: 0 }) };

const put = vi.fn(async (_books: Array<{ bookId: string; cover: string | null }>) => {});
let stop = (): void => {};
beforeEach(() => {
  vi.useFakeTimers();
  put.mockClear();
  library.set({ rootId: '', books: {}, series: {}, top: [] });
  progressByBook.set({});
  coverUrls.set({});
  stop = installLastBooks({ putLastBooks: put } as unknown as AppContext);
});
afterEach(() => {
  stop();
  hiddenBooks.set(new Set());
  vi.useRealTimers();
});
const last = (): string[] => put.mock.lastCall![0].map((b) => b.bookId);

it('takes the last three that are begun and not finished', () => {
  expect(lastBooks(books, progress).map((b) => b.id)).toEqual(['b', 'd', 'c']);
});

it('sends them in one piece, and again only for a change', async () => {
  await vi.advanceTimersByTimeAsync(5_000);
  expect(put).not.toHaveBeenCalled(); // no library yet: the phone keeps those of the last time
  library.set({ rootId: '', books, series: {}, top: [] });
  progressByBook.set(progress);
  coverUrls.set({ b: 'blob:b' });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(put).toHaveBeenCalledOnce();
  expect(put.mock.lastCall![0][0]).toEqual({ bookId: 'b', title: 'B', cover: 'blob:b' });
  progressByBook.set({ ...progress, b: at(5, { bookPositionMs: 9 }) });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(put).toHaveBeenCalledOnce();
  hiddenBooks.set(new Set(['b']));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(last()).toEqual(['d', 'c', 'a']);
});
