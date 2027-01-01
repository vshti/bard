/**
 * Books that are only tried: their place is kept like any other, but nowhere do they count as started, until the
 * listener says so or finishes them. One file for all of them, `tried.json`. An older Bard, which doesn't know it,
 * shows them as started. Pure functions.
 */
import type { ProgressRecord } from '../sync/records';
import { bookMarks, type BookMarks } from './bookMarks';

export type TriedBooks = BookMarks<'tried'>;

const list = bookMarks('tried');
export const NONE_TRIED = list.none;
export const [parseTried, changeTried, mergeTried, triedIds] = [list.parse, list.change, list.merge, list.ids];

/** The places that count: without those of books that are only tried. The same object when there are none. */
export function countedOnly(progress: Record<string, ProgressRecord>, tried: ReadonlySet<string>): Record<string, ProgressRecord> {
  const isOut = (id: string): boolean => tried.has(id) && !progress[id]!.finished;
  if (!Object.keys(progress).some(isOut)) return progress;
  return Object.fromEntries(Object.entries(progress).filter(([id]) => !isOut(id)));
}
