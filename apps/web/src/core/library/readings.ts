/**
 * The times that a book was gone through before the present one: its first days stay when it is read again. One file for
 * all books, `readings.json`, merged book by book like `hidden.ts`. Pure functions.
 */
import { NEVER_LISTENED, timeOf } from '../sync/records';

export interface PastReading {
  /** Its first and its last day, in seconds since 1970 as the statistics have them. Null: nobody knows. */
  from: number | null;
  to: number | null;
  /** What was counted from `since` on and before `until` belongs to it, in ms. */
  since: number;
  until: number;
}
export interface BookReadings {
  at: string;
  /** The first one first. Empty: taken back or deleted, which stays here to beat an older list of another device. */
  past: PastReading[];
}
export interface Readings {
  schemaVersion: 1;
  /** By book id. */
  books: Record<string, BookReadings>;
}

export const NO_READINGS: Readings = { schemaVersion: 1, books: {} };

/** As in `hidden.ts`: after a broken clock's, nothing could be stamped later. */
const LAST_MS = 8e15;

/** In one order, so that equal ones are equal text. */
const made = (books: Iterable<[string, BookReadings]>): Readings => ({
  schemaVersion: 1,
  books: Object.fromEntries([...books].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
});

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= LAST_MS;
function readPast(raw: unknown): PastReading[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Array<Record<string, unknown> | null>).flatMap((p) => {
    if (!isTime(p?.since) || !isTime(p.until)) return [];
    const day = (v: unknown): number | null => (isTime(v) && v * 1000 <= LAST_MS ? v : null);
    return [{ from: day(p.from), to: day(p.to), since: p.since, until: p.until }];
  });
}

/** Null: unreadable. `'newer'`: a newer Bard wrote it, never overwrite it. What is malformed in it is dropped. */
export function parseReadings(text: string): Readings | 'newer' | null {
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
  const good: Array<[string, BookReadings]> = [];
  for (const [id, raw] of Object.entries(books as Record<string, { at?: unknown; past?: unknown } | null>)) {
    const ms = typeof raw?.at === 'string' ? Date.parse(raw.at) : NaN;
    if (ms <= LAST_MS && Array.isArray(raw?.past)) good.push([id, { at: new Date(ms).toISOString(), past: readPast(raw.past) }]);
  }
  return made(good);
}

/** Of each book the later change; at the same time the longer list, so that every device picks the same. */
export function mergeReadings(a: Readings, b: Readings): Readings {
  const all = new Map(Object.entries(a.books));
  for (const [id, theirs] of Object.entries(b.books)) {
    const mine = all.get(id);
    const later = mine ? timeOf(theirs.at) - timeOf(mine.at) : 1;
    if (later > 0 || (later === 0 && JSON.stringify(theirs.past).length > JSON.stringify(mine!.past).length)) all.set(id, theirs);
  }
  return made(all);
}

function changed(all: Readings, bookId: string, past: PastReading[], now: Date): Readings {
  const old = all.books[bookId];
  // Just after what it replaces: a slow clock must not lose it.
  const ms = Math.min(old ? Math.max(now.getTime(), timeOf(old.at) + 1) : now.getTime(), LAST_MS);
  return made([...Object.entries(all.books).filter(([id]) => id !== bookId), [bookId, { at: new Date(ms).toISOString(), past }]]);
}

export const addReading = (all: Readings, bookId: string, one: PastReading, now: Date): Readings =>
  changed(all, bookId, [...(all.books[bookId]?.past ?? []), one], now);

/** The one that ended so, as its book wasn't begun again after all. */
export function dropReading(all: Readings, bookId: string, until: number, now: Date): Readings {
  const past = all.books[bookId]?.past ?? [];
  const rest = past.filter((p) => p.until !== until);
  return rest.length === past.length ? all : changed(all, bookId, rest, now);
}

/** `bookIds`: null for all of them. */
export const forgetReadings = (all: Readings, bookIds: string[] | null, now: Date): Readings =>
  (bookIds ?? Object.keys(all.books)).reduce((list, id) => (list.books[id]?.past.length ? changed(list, id, [], now) : list), all);

/** So near its start a book was begun, and not gone on with from another app. */
const START_PART = 0.03;

/** The reading that ends with `until`, from what is known of it. */
export function readingUntil(
  until: number,
  known: {
    /** When the present round began; 0 for the first. */
    since: number;
    /** What was counted of the book, in order of time. */
    list: ReadonlyArray<{ from: number; at: number }>;
    /** When it was finished, each time, in seconds. */
    finished: readonly number[];
    /** In the units of `list`; 0 when nobody knows. */
    length: number;
    /** When its place was last listened to or read. */
    listenedAt: string;
    /** `YYYY-MM-DD`: the days of its status, which Hardcover may have. */
    startedOn?: string;
    finishedOn?: string;
  },
): PastReading {
  const { since, length } = known;
  const isOfThis = (at: number): boolean => at * 1000 >= since && at * 1000 <= until;
  const day = (text: string | undefined): number | null => {
    const at = text ? Date.parse(`${text}T12:00`) / 1000 : NaN; // noon here
    return Number.isFinite(at) && isOfThis(at) ? at : null;
  };
  const first = known.list.find((s) => isOfThis(s.at));
  const begun = first && first.from <= length * START_PART ? first.at : null;
  const heard = known.listenedAt === NEVER_LISTENED ? null : timeOf(known.listenedAt) / 1000;
  const to = known.finished.filter(isOfThis).at(-1) ?? day(known.finishedOn) ?? (heard !== null && isOfThis(heard) ? heard : null);
  const from = begun ?? day(known.startedOn);
  return { from: from !== null && (to === null || from <= to) ? from : null, to, since, until };
}
