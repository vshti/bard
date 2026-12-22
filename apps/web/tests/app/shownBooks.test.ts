// @vitest-environment jsdom
/**
 * Plan 1.6 Task 3: the order in which covers and readings arrive. The rest of
 * `ShownBooks` is covered in tests/integration/editBooks.test.ts.
 */
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createShownBooks } from '../../src/app/shownBooks';
import type { CoverCache } from '../../src/core/library/covers';
import type { IndexEntry } from '../../src/core/library/index';
import type { EditStore } from '../../src/core/sync/editStore';
import type { Book } from '../../src/core/types';
import { coverUrls, indexEntries, library } from '../../src/ui/stores/app';

const BOOK: Book = { id: 'b', kind: 'file', title: 'B', parts: [], seriesId: null, seriesIndex: null, sidecars: {} };
const entry = (over: Partial<IndexEntry> = {}): IndexEntry => ({
  bookId: 'b',
  partsKey: 'k',
  meta: { title: 'B' },
  parts: [],
  chapters: [],
  ...over,
});
const after = <T>(ms: number, value: T): Promise<T> => new Promise((r) => setTimeout(() => r(value), ms));

/** A book with an edited cover; each cover arrives after its own time. */
function setup(ms: { edited: number; original: number }) {
  const edited = new Blob(['edited']);
  const original = new Blob(['original']);
  const seen: string[] = [];
  Object.assign(URL, { createObjectURL: (b: Blob) => (b === edited ? 'edited' : 'original') });
  const edits = {
    all: () => ({ b: { schemaVersion: 1, bookId: 'b', cover: { at: '2026-12-22T00:00:00.000Z', value: 'b-1.jpg' } } }),
    cover: () => after(ms.edited, edited),
  } as unknown as EditStore;
  const covers = { getCover: () => after(ms.original, original) } as unknown as CoverCache;
  const books = createShownBooks({ edits, covers, onEditedCover: () => {} });
  books.setLibrary({ rootId: 'r', books: { b: BOOK }, series: {}, top: [{ type: 'book', id: 'b' }] });
  coverUrls.set({});
  stop = coverUrls.subscribe((m) => m.b && seen.push(m.b));
  return { books, seen };
}

let stop = (): void => {};
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  library.set({ rootId: '', books: {}, series: {}, top: [] });
  indexEntries.set({});
  coverUrls.set({});
});

it('a quick edited cover is the only one to show', async () => {
  const { books, seen } = setup({ edited: 50, original: 0 });
  books.addEntry(entry());
  void books.showCover('b');
  await vi.advanceTimersByTimeAsync(1_000);
  expect(seen).toEqual(['edited']);
});

it('a slow one lets the original show first, also when the book is read only meanwhile', async () => {
  const { books, seen } = setup({ edited: 5_000, original: 10 });
  void books.showCover('b');
  await vi.advanceTimersByTimeAsync(1_000);
  expect(seen).toEqual([]); // not read: no original to show
  books.addEntry(entry());
  void books.showCover('b', true);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(seen).toEqual(['original']);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(seen).toEqual(['original', 'edited']);
});

it('an original that comes after the edited cover does not show', async () => {
  const { books, seen } = setup({ edited: 300, original: 400 });
  books.addEntry(entry());
  void books.showCover('b');
  await vi.advanceTimersByTimeAsync(2_000);
  expect(seen).toEqual(['edited']);
});

it('an open book keeps the entry it was opened with, until a book is opened again', () => {
  const { books } = setup({ edited: 0, original: 0 });
  const guess = entry({ unread: true });
  expect(books.inUse('b')).toBe(false);
  books.opening('b');
  expect(books.inUse('b')).toBe(true); // from the tap on
  books.opened(guess);
  books.addEntry(entry());
  expect(books.rawEntry('b')).toBe(guess);
  books.opening('c');
  expect(books.inUse('b')).toBe(true); // "c" may still fail to open
  books.opened(entry({ bookId: 'c' }));
  expect(books.inUse('b')).toBe(false);
  books.addEntry(entry());
  expect(books.rawEntry('b')!.unread).toBeUndefined();
});
