/**
 * What the user has said about the statistics (plan 8), the same on all devices: what is deleted, where a book began
 * anew, and roughly how the parts that Bard didn't see went. For each of them the last word counts.
 */
export interface Guess {
  /** Percent of the whole book. */
  listened: number;
  read: number;
}

/** A word and when it was said, in ms since 1970; null takes it back. */
interface Said<T> {
  is: T | null;
  set: number;
}

export interface BookMarks {
  /** What was counted before this is deleted. */
  goneBefore?: number;
  /** The book was reset then: its share is of what came after. */
  round?: Said<number>;
  guess?: Said<Guess>;
}

export interface Marks {
  v: 1;
  goneBefore: number;
  books: Record<string, BookMarks>;
}

export const NO_MARKS: Marks = { v: 1, goneBefore: 0, books: {} };

const isTime = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const isShare = (n: unknown): n is number => isTime(n) && n <= 100;

function said<T>(raw: unknown, isGood: (v: unknown) => v is T): Said<T> | undefined {
  const { is, set } = (raw ?? {}) as { is?: unknown; set?: unknown };
  return isTime(set) && (is === null || isGood(is)) ? { is, set } : undefined;
}

const isGuess = (g: unknown): g is Guess => {
  const { listened, read } = (g ?? {}) as Partial<Guess>;
  return isShare(listened) && isShare(read) && listened + read <= 100.5;
};

export function parseMarks(raw: unknown): Marks | 'newer' | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { v, goneBefore, books } = raw as { v?: unknown; goneBefore?: unknown; books?: unknown };
  if (typeof v === 'number' && v > 1) return 'newer';
  if (v !== 1 || typeof books !== 'object' || books === null) return null;
  const out: Marks = { v: 1, goneBefore: isTime(goneBefore) ? goneBefore : 0, books: {} };
  for (const [id, b] of Object.entries(books as Record<string, Record<string, unknown> | null>)) {
    const marks: BookMarks = {};
    if (isTime(b?.goneBefore)) marks.goneBefore = b.goneBefore;
    const round = said(b?.round, isTime);
    if (round) marks.round = round;
    const guess = said(b?.guess, isGuess);
    if (guess) marks.guess = guess;
    if (Object.keys(marks).length > 0) out.books[id] = marks;
  }
  return out;
}

const later = <T>(a: Said<T> | undefined, b: Said<T> | undefined): Said<T> | undefined => (!a || (b && b.set > a.set) ? b : a);

export function joinMarks(a: Marks, b: Marks): Marks {
  const books: Marks['books'] = {};
  for (const id of [...new Set([...Object.keys(a.books), ...Object.keys(b.books)])].sort()) {
    const [x, y] = [a.books[id] ?? {}, b.books[id] ?? {}];
    const goneBefore = Math.max(x.goneBefore ?? 0, y.goneBefore ?? 0);
    const round = later(x.round, y.round);
    const guess = later(x.guess, y.guess);
    books[id] = { ...(goneBefore ? { goneBefore } : {}), ...(round ? { round } : {}), ...(guess ? { guess } : {}) };
  }
  return { v: 1, goneBefore: Math.max(a.goneBefore, b.goneBefore), books };
}

export const isGone = (marks: Marks, s: { book: string; at: number }): boolean =>
  s.at * 1000 < Math.max(marks.goneBefore, marks.books[s.book]?.goneBefore ?? 0);

/** When the present round of a book began; 0 for the first one. */
export const roundOf = (marks: Marks, book: string): number => marks.books[book]?.round?.is ?? 0;

/** Of an earlier round, or from before the statistics were deleted, it says nothing any more. */
export function guessOf(marks: Marks, book: string): Guess | null {
  const b = marks.books[book];
  if (!b?.guess?.is) return null;
  return b.guess.set < Math.max(roundOf(marks, book), marks.goneBefore, b.goneBefore ?? 0) ? null : b.guess.is;
}
