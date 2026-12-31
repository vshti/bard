/**
 * The books the listener wants next, in their own order. One file for all of them, `upNext.json`, merged book by book
 * like `hidden.ts`: each has a rank, so that moving one is a change of that one alone. Pure functions.
 */
import { timeOf } from '../sync/records';

export interface Wish {
  at: string;
  /** Where it stands: lower first. Null: taken off, which stays here to beat an older rank of another device. */
  rank: number | null;
}
export interface UpNext {
  schemaVersion: 1;
  /** By book id. */
  books: Record<string, Wish>;
}

export const NOTHING_NEXT: UpNext = { schemaVersion: 1, books: {} };

/** As in `hidden.ts`: after a broken clock's, nothing could be stamped later. */
const LAST_MS = 8e15;

/** In one order, so that equal ones are equal text. */
const made = (books: Iterable<[string, Wish]>): UpNext => ({
  schemaVersion: 1,
  books: Object.fromEntries([...books].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
});

/** Null: unreadable. `'newer'`: a newer Bard wrote it, never overwrite it. What is malformed in it is dropped. */
export function parseUpNext(text: string): UpNext | 'newer' | null {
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
  const good: Array<[string, Wish]> = [];
  for (const [id, raw] of Object.entries(books as Record<string, { at?: unknown; rank?: unknown } | null>)) {
    const ms = typeof raw?.at === 'string' ? Date.parse(raw.at) : NaN;
    const rank = raw?.rank;
    if (ms <= LAST_MS && (rank === null || (typeof rank === 'number' && Number.isFinite(rank)))) good.push([id, { at: new Date(ms).toISOString(), rank }]);
  }
  return made(good);
}

/** Of each book the later change; at the same time the one on the list, the lower first, so that every device picks the same. */
export function mergeUpNext(a: UpNext, b: UpNext): UpNext {
  const all = new Map(Object.entries(a.books));
  const place = ({ rank }: Wish): number => rank ?? Infinity;
  for (const [id, theirs] of Object.entries(b.books)) {
    const mine = all.get(id);
    const later = mine ? timeOf(theirs.at) - timeOf(mine.at) : 1;
    if (later > 0 || (later === 0 && place(theirs) < place(mine!))) all.set(id, theirs);
  }
  return made(all);
}

/** The books on the list in their order. */
export const inOrder = ({ books }: UpNext): string[] =>
  Object.entries(books)
    .filter((e): e is [string, { at: string; rank: number }] => e[1].rank !== null)
    .sort(([a, x], [b, y]) => x.rank - y.rank || (a < b ? -1 : 1))
    .map(([id]) => id);

function changed(current: UpNext, ranks: Iterable<[string, number | null]>, now: Date): UpNext {
  const all = new Map(Object.entries(current.books));
  for (const [id, rank] of ranks) {
    const old = all.get(id);
    // Just after what it replaces: a slow clock must not lose it.
    const ms = Math.min(old ? Math.max(now.getTime(), timeOf(old.at) + 1) : now.getTime(), LAST_MS);
    all.set(id, { at: new Date(ms).toISOString(), rank });
  }
  return made(all);
}

/** `current` with these at the end, in the order given, also those that stood elsewhere on it. */
export function addUpNext(current: UpNext, bookIds: string[], now: Date): UpNext {
  const last = Math.max(0, ...Object.values(current.books).map((w) => w.rank ?? 0));
  return changed(current, bookIds.map((id, i) => [id, last + 1 + i]), now);
}

export function dropUpNext(current: UpNext, bookIds: string[], now: Date): UpNext {
  return changed(current, bookIds.filter((id) => (current.books[id]?.rank ?? null) !== null).map((id) => [id, null]), now);
}

/** `current` with this book at place `to` of those that show, `shown` in their order. */
export function moveUpNext(current: UpNext, shown: string[], bookId: string, to: number, now: Date): UpNext {
  if (!shown.includes(bookId)) return current;
  const rest = shown.filter((id) => id !== bookId);
  const at = Math.min(Math.max(to, 0), rest.length);
  if (shown.indexOf(bookId) === at) return current;
  const rankOf = (id: string | undefined): number | undefined => (id === undefined ? undefined : (current.books[id]?.rank ?? undefined));
  const [before, after] = [rankOf(rest[at - 1]), rankOf(rest[at])];
  const rank = before === undefined ? (after ?? 1) - 1 : after === undefined ? before + 1 : (before + after) / 2;
  if (rank !== before && rank !== after) return changed(current, [[bookId, rank]], now);
  // No number is left between the two, or two devices gave the same: all are numbered anew.
  return changed(current, [...rest.slice(0, at), bookId, ...rest.slice(at)].map((id, i) => [id, i + 1]), now);
}
