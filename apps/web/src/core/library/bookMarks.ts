/**
 * Books that the listener marked in one way, such as the hidden ones: one file for all of them, where each carries the
 * time of its last change. Pure functions.
 */
import { timeOf } from '../sync/records';

type Mark<K extends string> = { at: string } & Record<K, boolean>;

export interface BookMarks<K extends string> {
  schemaVersion: 1;
  /** By book id. One whose mark was taken off stays, with `false`: that must beat an older `true` of another device. */
  books: Record<string, Mark<K>>;
}

/** The last time that a change may carry: after a broken clock's, nothing could be stamped later. As in `edits.ts`. */
const LAST_MS = 8e15;

/** `key`: what the mark is called in the file. */
export function bookMarks<K extends string>(key: K) {
  type List = BookMarks<K>;
  const mark = (ms: number, on: boolean): Mark<K> => ({ at: new Date(ms).toISOString(), [key]: on }) as Mark<K>;
  /** In one order, so that equal ones are equal text. */
  const made = (books: Iterable<[string, Mark<K>]>): List => ({
    schemaVersion: 1,
    books: Object.fromEntries([...books].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  });
  const none: List = { schemaVersion: 1, books: {} };

  return {
    none,

    /** Null: unreadable. `'newer'`: a newer Bard wrote it, never overwrite it. What is malformed in it is dropped. */
    parse(text: string): List | 'newer' | null {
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
      const good: Array<[string, Mark<K>]> = [];
      for (const [id, raw] of Object.entries(books as Record<string, Record<string, unknown> | null>)) {
        const ms = typeof raw?.at === 'string' ? Date.parse(raw.at) : NaN;
        const on = raw?.[key];
        if (typeof on === 'boolean' && ms <= LAST_MS) good.push([id, mark(ms, on)]);
      }
      return made(good);
    },

    /** `current` with these books marked, or not, at `now`, or just after what that replaces: a slow clock must not lose it. */
    change(current: List, bookIds: string[], on: boolean, now: Date): List {
      const all = new Map(Object.entries(current.books));
      for (const id of bookIds) {
        const old = all.get(id);
        if ((old?.[key] ?? false) === on) continue;
        all.set(id, mark(Math.min(old ? Math.max(now.getTime(), timeOf(old.at) + 1) : now.getTime(), LAST_MS), on));
      }
      return made(all);
    },

    /** Of each book the later change; at the same time, the mark, so that every device picks the same. */
    merge(a: List, b: List): List {
      const all = new Map(Object.entries(a.books));
      for (const [id, theirs] of Object.entries(b.books)) {
        const mine = all.get(id);
        const later = mine ? timeOf(theirs.at) - timeOf(mine.at) : 1;
        if (later > 0 || (later === 0 && theirs[key])) all.set(id, theirs);
      }
      return made(all);
    },

    ids: (list: List): Set<string> => new Set(Object.entries(list.books).flatMap(([id, one]) => (one[key] ? [id] : []))),
  };
}
