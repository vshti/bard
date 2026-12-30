/**
 * What was listened to and read, and when (plan 8): stretches of a book, as each device lists them for itself.
 * A month of one device is one file, and no other device writes it.
 */

/**
 * `L` listened, `R` read. `N`: of what was heard before `at`, the listener slept through this; `U`: the last `N` of the
 * book was undone. `F`: the book was finished.
 */
export type Way = 'L' | 'R' | 'N' | 'U' | 'F';

export interface Stretch {
  book: string;
  way: Way;
  /** Seconds of an audiobook; units of the whole text of an ebook, also when it was heard. */
  from: number;
  to: number;
  /** When it began, in seconds since 1970. */
  at: number;
  /** How long it took: real time. */
  secs: number;
  /** Of the voice; 0 when it says nothing. */
  speed: number;
}

/** What is known of a book beside its stretches, as it may leave the library. */
export interface BookFacts {
  /** `a`: an audiobook, in seconds. `t`: an ebook, in units of its text. */
  kind: 'a' | 't';
  length: number;
  title: string;
}

export interface MonthLog {
  books: Record<string, BookFacts>;
  rows: Stretch[];
}

export const NO_LOG: MonthLog = { books: {}, rows: [] };

const WAYS: readonly string[] = ['L', 'R', 'N', 'U', 'F'];

/** So long a pause may be for what comes after it to be one stretch with what was before. */
const PAUSE_SECS = 90;
/** How far back Play goes after a pause, at most, and a little more. */
const BACK_SECS = 15;
const BACK_UNITS = 600;
/** The end of a page and the start of the next one can be a space apart. */
const NEAR_UNITS = 50;

const endOf = (s: Stretch): number => s.at + s.secs;

export const monthOf = (at: number): string => new Date(at * 1000).toISOString().slice(0, 7);

/** Whether `next` goes on where `last` was, after no more than a short pause. */
function goesOn(last: Stretch, next: Stretch, kind: BookFacts['kind']): boolean {
  if (last.book !== next.book || last.way !== next.way || (next.way !== 'L' && next.way !== 'R')) return false;
  const pause = next.at - endOf(last);
  if (pause < -5 || pause > PAUSE_SECS) return false;
  const [back, on] = kind === 'a' ? [BACK_SECS, 2] : next.way === 'L' ? [BACK_UNITS, NEAR_UNITS] : [NEAR_UNITS, NEAR_UNITS];
  if (next.from < last.to - back || next.from > last.to + on || next.from < last.from) return false;
  return Math.abs(last.speed - next.speed) < 0.15;
}

/** The list with one stretch more: a new row, or the last one is longer. */
export function withStretch(rows: Stretch[], next: Stretch, kind: BookFacts['kind']): Stretch[] {
  const last = rows.at(-1);
  if (!last || !goesOn(last, next, kind)) return [...rows, next];
  const secs = last.secs + next.secs;
  const speed = secs > 0 ? Math.round(((last.speed * last.secs + next.speed * next.secs) / secs) * 100) / 100 : last.speed;
  return [...rows.slice(0, -1), { ...last, to: Math.max(last.to, next.to), secs, speed }];
}

/** Two versions of one file. A row that has grown since is in both, and the longer one stays. */
export function joinLogs(a: MonthLog, b: MonthLog): MonthLog {
  const rows = new Map<string, Stretch>();
  for (const s of [...a.rows, ...b.rows]) {
    const key = `${s.way} ${s.from} ${s.at} ${s.book}`;
    const other = rows.get(key);
    if (!other || s.secs > other.secs || (s.secs === other.secs && s.to > other.to)) rows.set(key, s);
  }
  return { books: { ...a.books, ...b.books }, rows: [...rows.values()].sort((x, y) => x.at - y.at || x.from - y.from) };
}

export function logText({ books, rows }: MonthLog): string {
  const ids = [...new Set(rows.map((r) => r.book))];
  const numbers = new Map(ids.map((id, i) => [id, i]));
  return JSON.stringify({
    v: 1,
    books: ids.map((id) => {
      const b = books[id];
      return [id, b?.kind ?? 'a', b?.length ?? 0, b?.title ?? ''];
    }),
    rows: rows.map((r) => [numbers.get(r.book)!, r.way, r.from, r.to, r.at, r.secs, r.speed]),
  });
}

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/** Null: not readable. `newer`: of a later Bard. Rows that make no sense are left out. */
export function parseLog(text: string): MonthLog | 'newer' | null {
  let raw: { v?: unknown; books?: unknown; rows?: unknown };
  try {
    raw = JSON.parse(text) as typeof raw;
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  if (typeof raw.v === 'number' && raw.v > 1) return 'newer';
  if (raw.v !== 1 || !Array.isArray(raw.books) || !Array.isArray(raw.rows)) return null;
  const ids: Array<string | null> = [];
  const books: Record<string, BookFacts> = {};
  for (const b of raw.books as unknown[]) {
    const [id, kind, length, title] = Array.isArray(b) ? (b as unknown[]) : [];
    const isBook = typeof id === 'string' && id !== '' && (kind === 'a' || kind === 't');
    ids.push(isBook ? id : null);
    if (isBook) books[id] = { kind, length: isCount(length) ? length : 0, title: typeof title === 'string' ? title : '' };
  }
  const rows: Stretch[] = [];
  for (const r of raw.rows as unknown[]) {
    const [n, way, from, to, at, secs, speed] = Array.isArray(r) ? (r as unknown[]) : [];
    const book = isCount(n) ? ids[n] : null;
    if (!book || typeof way !== 'string' || !WAYS.includes(way) || !isCount(from) || !isCount(to) || to < from || !isCount(at) || !isCount(secs)) continue;
    rows.push({ book, way: way as Way, from, to, at, secs, speed: isCount(speed) ? speed : 0 });
  }
  return { books, rows };
}
