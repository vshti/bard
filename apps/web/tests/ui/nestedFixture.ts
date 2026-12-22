/**
 * Plan 1.2 Task 10: a library with a series of series
 * (Audiobooks/Tales of the North/Winter Cycle/Book), plus a plain series
 * and a loose book.
 */
import type { Book, IndexEntry, Library, ProgressRecord } from '../../src/ui/stores/app';

function book(id: string, title: string, seriesId: string | null, seriesIndex: number | null): Book {
  return {
    id,
    kind: 'folder',
    title,
    parts: [{ fileId: `f-${id}`, name: `${title}.m4b`, ext: 'm4b', size: 1_000 }],
    seriesId,
    seriesIndex,
    sidecars: {},
  };
}

export const FROST = book('frost', 'Book 1 - Frost', 'winter', 1);
export const THAW = book('thaw', 'Book 2 - Thaw', 'winter', 2);
export const KINDLING = book('kindling', 'Book 1 - Kindling', 'ember', 1);
export const FLAME = book('flame', 'Book 2 - Flame', 'ember', 2);
export const ASH = book('ash', 'Ash', 'ember', null);
export const ASH10 = book('ash10', 'Ash 10', 'ember', null);
export const ASH9 = book('ash9', 'Ash 9', 'ember', null);
export const LANTERN = book('lantern', 'The Lantern Road', null, null);

export function nestedLibrary(): Library {
  return {
    rootId: 'root-1',
    rootName: 'Audiobooks',
    books: {
      frost: FROST,
      thaw: THAW,
      kindling: KINDLING,
      flame: FLAME,
      ash: ASH,
      ash10: ASH10,
      ash9: ASH9,
      lantern: LANTERN,
    },
    series: {
      north: { id: 'north', title: 'Tales of the North', parentSeriesId: null, bookIds: [], childSeriesIds: ['winter'] },
      winter: { id: 'winter', title: 'Winter Cycle', parentSeriesId: 'north', bookIds: ['thaw', 'frost'], childSeriesIds: [] },
      // Unordered on purpose: index first, then natural name (Ash, Ash 9, Ash 10).
      ember: { id: 'ember', title: 'The Ember Trilogy', parentSeriesId: null, bookIds: ['ash10', 'flame', 'ash', 'kindling', 'ash9'], childSeriesIds: [] },
    },
    top: [
      { type: 'series', id: 'ember' },
      { type: 'book', id: 'lantern' },
      { type: 'series', id: 'north' },
    ],
  };
}

export function nestedIndex(): Record<string, IndexEntry> {
  const e = (bookId: string, author: string, durationMs: number): IndexEntry => ({
    bookId,
    partsKey: `${bookId}:k`,
    meta: { title: bookId, author },
    parts: [{ fileId: `f-${bookId}`, durationMs }],
    chapters: [{ title: 'One', startMs: 0 }],
  });
  return {
    frost: e('frost', 'Ingrid Vale', 22_200_000),
    thaw: e('thaw', 'Ingrid Vale', 3_600_000),
    kindling: e('kindling', 'R. Ember', 3_600_000),
    lantern: e('lantern', 'M. Road', 3_600_000),
  };
}

export function rec(bookId: string, positionMs: number, finished = false, updatedAt = '2026-12-01T00:00:00Z'): ProgressRecord {
  return {
    schemaVersion: 1,
    bookId,
    partFileId: `f-${bookId}`,
    partOffsetMs: positionMs,
    bookPositionMs: positionMs,
    speed: 1,
    finished,
    updatedAt,
    deviceId: 'dev-1',
    deviceName: 'Browser',
  };
}
