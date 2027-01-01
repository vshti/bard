/** What the page with the places found inside books shows, and where a place leads. Pure but for `goToPlace`. */
import type { FoundBook, InsideHit } from '../app/inside';
import type { IndexEntry } from '../core/library/index';
import { PAGE_UNITS, UNIT_MS } from '../core/reading/units';
import type { ProgressRecord } from '../core/sync/records';
import { isEbook, type Book } from '../core/types';
import { formatClock, isBegun, progressOf } from './libraryView';
import { getAppContext, markToShow, openAndShow, progressByBook } from './stores/app';
import { get } from 'svelte/store';

/** Up to where the listener knows the book. An ebook's place is the start of a page that they have before them. */
export function knownUpTo(book: Book, entry: IndexEntry | undefined, record: ProgressRecord | undefined, wasRead: boolean): number {
  if (record?.finished || wasRead) return Infinity;
  if (!record || !isBegun(record)) return 0;
  return progressOf(entry, record).ms + (isEbook(book) ? PAGE_UNITS * UNIT_MS : 0);
}

/** Those further on could give away what happens. */
export function split({ hits }: FoundBook, upTo: number): { known: InsideHit[]; ahead: InsideHit[] } {
  const isKnown = (h: InsideHit): boolean => h.place.bookPositionMs < upTo;
  return { known: hits.filter(isKnown), ahead: hits.filter((h) => !isKnown(h)) };
}

/** "Fog, 42%" in an ebook, "Chapter 3, 1:02:10" in an audiobook. */
export const whereText = ({ chapter, share, place }: InsideHit): string =>
  [chapter, share === undefined ? formatClock(place.bookPositionMs) : `${Math.min(99, Math.floor(share * 100))}%`].filter(Boolean).join(', ');

/** Opens the book there. One that isn't begun is only tried, so that a look into it doesn't count as started. Rejects when that can't be stored. */
export async function goToPlace(book: Book, { place, units }: InsideHit): Promise<void> {
  if (!isBegun(get(progressByBook)[book.id])) await getAppContext()?.services.setTried(book.id, true);
  if (!isEbook(book)) return openAndShow(book, { as: 'listen', at: place });
  markToShow.set({ bookId: book.id, mark: place, units });
  return openAndShow(book, { as: 'read' });
}
