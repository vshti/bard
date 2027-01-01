/** "The story so far": of which book it is open, and what can be told before a book. */
import { derived, readable, writable, type Readable, type Writable } from 'svelte/store';
import { storyBefore, type EarlierBook } from '../storySoFar';
import { getAppContext, indexEntries, library, countedProgress, readingsBefore } from './app';

/** The book that is about to be begun. Null: it is closed. */
export const storyOf: Writable<string | null> = writable(null);

const NONE: ReadonlySet<string> = new Set();

/** The earlier books of a book's series. Empty without a key. */
export function earlierBooks(bookId: string): Readable<EarlierBook[]> {
  return derived([getAppContext()?.explain?.hasKey ?? readable(false), library, indexEntries, countedProgress, readingsBefore, getAppContext()?.spoken?.books ?? readable(NONE)], ([hasKey, library, index, progress, before, written]) => {
    const book = library.books[bookId];
    return hasKey && book ? storyBefore({ library, index, progress, isKnown: (id) => (before.books[id]?.past.length ?? 0) > 0, hasText: (id) => written.has(id) }, book) : [];
  });
}

/** Whether it is offered: only until the book is begun. */
export function hasStory(bookId: string): Readable<boolean> {
  return derived([earlierBooks(bookId), countedProgress], ([books, progress]) => {
    const record = progress[bookId];
    return books.length > 0 && !record?.finished && !((record?.bookPositionMs ?? 0) > 0);
  });
}
