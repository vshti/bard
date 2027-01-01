/**
 * Books the listener put away: they stay in Drive and in `library`, with their place, bookmarks and edits, and only
 * don't show. One file for all of them, `hidden.json`: hiding many is one write. Not in the book's edits, as an older
 * Bard would drop a field it doesn't know. Pure functions.
 */
import type { Library } from '../types';
import { bookMarks, type BookMarks } from './bookMarks';

export type HiddenBooks = BookMarks<'hidden'>;

const list = bookMarks('hidden');
export const NONE_HIDDEN = list.none;
export const [parseHidden, changeHidden, mergeHidden, hiddenIds] = [list.parse, list.change, list.merge, list.ids];

/** The library without these books, and without the series that have no other. The same object when it has none of them. */
export function withoutHidden(lib: Library, hidden: ReadonlySet<string>): Library {
  if (!Object.keys(lib.books).some((id) => hidden.has(id))) return lib;
  const books = Object.fromEntries(Object.entries(lib.books).filter(([id]) => !hidden.has(id)));
  /** The series with books that show, and all around them. */
  const kept = new Set<string>();
  const keep = (id: string | null): void => {
    for (let at = id === null ? undefined : lib.series[id]; at && !kept.has(at.id); at = at.parentSeriesId === null ? undefined : lib.series[at.parentSeriesId]) kept.add(at.id);
  };
  for (const s of Object.values(lib.series)) if (s.bookIds.some((id) => Object.hasOwn(books, id))) keep(s.id);
  const series = Object.fromEntries(
    Object.values(lib.series)
      .filter((s) => kept.has(s.id))
      .map((s) => [s.id, { ...s, bookIds: s.bookIds.filter((id) => !hidden.has(id)), childSeriesIds: s.childSeriesIds.filter((id) => kept.has(id)) }]),
  );
  return { ...lib, books, series, top: lib.top.filter((t) => (t.type === 'book' ? !hidden.has(t.id) : kept.has(t.id))) };
}
