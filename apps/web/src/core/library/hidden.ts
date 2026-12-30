/**
 * Books the listener put away: they stay in Drive and in `library`, with their place, bookmarks and edits, and only
 * don't show. One file for all of them, `hidden.json`: hiding many is one write. Not in the book's edits, as an older
 * Bard would drop a field it doesn't know. Pure functions.
 */
import { timeOf } from '../sync/records';
import type { Library } from '../types';

export interface HiddenBooks {
  schemaVersion: 1;
  /** By book id. One brought back stays, with `hidden: false`: that must beat an older `true` of another device. */
  books: Record<string, { at: string; hidden: boolean }>;
}

export const NONE_HIDDEN: HiddenBooks = { schemaVersion: 1, books: {} };

/** The last time that a change may carry: after a broken clock's, nothing could be stamped later. As in `edits.ts`. */
const LAST_MS = 8e15;

/** In one order, so that equal ones are equal text. */
const made = (books: Iterable<[string, { at: string; hidden: boolean }]>): HiddenBooks => ({
  schemaVersion: 1,
  books: Object.fromEntries([...books].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
});

/** Null: unreadable. `'newer'`: a newer Bard wrote it, never overwrite it. What is malformed in it is dropped. */
export function parseHidden(text: string): HiddenBooks | 'newer' | null {
  let d: unknown;
  try {
    d = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof d !== 'object' || d === null) return null;
  const { schemaVersion, books } = d as { schemaVersion?: unknown; books?: unknown };
  if (typeof schemaVersion === 'number' && schemaVersion > 1) return 'newer';
  if (schemaVersion !== 1 || typeof books !== 'object' || books === null) return null;
  const good: Array<[string, { at: string; hidden: boolean }]> = [];
  for (const [id, raw] of Object.entries(books as Record<string, { at?: unknown; hidden?: unknown } | null>)) {
    const ms = typeof raw?.at === 'string' ? Date.parse(raw.at) : NaN;
    if (typeof raw?.hidden === 'boolean' && ms <= LAST_MS) good.push([id, { at: new Date(ms).toISOString(), hidden: raw.hidden }]);
  }
  return made(good);
}

/** `current` with these books hidden, or shown, at `now`, or just after what that replaces: a slow clock must not lose it. */
export function changeHidden(current: HiddenBooks, bookIds: string[], hidden: boolean, now: Date): HiddenBooks {
  const all = new Map(Object.entries(current.books));
  for (const id of bookIds) {
    const old = all.get(id);
    if ((old?.hidden ?? false) === hidden) continue;
    const ms = Math.min(old ? Math.max(now.getTime(), timeOf(old.at) + 1) : now.getTime(), LAST_MS);
    all.set(id, { at: new Date(ms).toISOString(), hidden });
  }
  return made(all);
}

/** Of each book the later change; at the same time, hidden, so that every device picks the same. */
export function mergeHidden(a: HiddenBooks, b: HiddenBooks): HiddenBooks {
  const all = new Map(Object.entries(a.books));
  for (const [id, theirs] of Object.entries(b.books)) {
    const mine = all.get(id);
    const later = mine ? timeOf(theirs.at) - timeOf(mine.at) : 1;
    if (later > 0 || (later === 0 && theirs.hidden)) all.set(id, theirs);
  }
  return made(all);
}

export const hiddenIds = (h: HiddenBooks): Set<string> => new Set(Object.entries(h.books).flatMap(([id, { hidden }]) => (hidden ? [id] : [])));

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
