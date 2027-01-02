/** What the lists of all devices come to (plan 8). Pure. Times of day and days are those of this device's clock. */
import { PAGE_UNITS } from '../reading/units';
import type { Guess } from './marks';
import type { DeviceLog } from './statsStore';
import type { BookFacts, Stretch } from './stretch';

export type Mode = 'L' | 'R';
export interface Listed extends Stretch {
  way: Mode;
  device: string;
}
export interface Lists {
  /** In order of time. The same minutes on two devices are one's; what was slept through is out. */
  all: Listed[];
  /** The last time that each book was finished comes last. */
  finished: Array<{ book: string; at: number }>;
  books: Record<string, BookFacts>;
}

const endOf = (s: Stretch): number => s.at + s.secs;
const DAY = 86_400;

/** What is left of a stretch without the text from `from` to `to`; the time goes with the text. */
function without(s: Listed, from: number, to: number): Listed[] {
  if (to <= s.from || from >= s.to) return [s];
  const perUnit = s.secs / (s.to - s.from);
  const piece = (a: number, z: number): Listed[] => (z > a ? [{ ...s, from: a, to: z, at: s.at + (a - s.from) * perUnit, secs: (z - a) * perUnit }] : []);
  return [...piece(s.from, from), ...piece(to, s.to)];
}

export function listsOf(logs: DeviceLog[]): Lists {
  const books: Lists['books'] = {};
  const rows = logs.flatMap(({ device, rows, books: known }) => {
    Object.assign(books, known);
    return rows.map((r) => ({ ...r, device }));
  });
  rows.sort((a, b) => a.at - b.at || a.from - b.from);

  const slept = new Map<string, Stretch[]>();
  for (const r of rows) {
    if (r.way === 'N') slept.set(r.book, [...(slept.get(r.book) ?? []), r]);
    else if (r.way === 'U') slept.get(r.book)?.pop();
  }
  const seen = new Set<string>();
  let all = rows.filter((r): r is Listed => {
    // A row that was put away twice, as when Bard ended in the middle of it.
    const key = `${r.device} ${r.book} ${r.way} ${r.from} ${r.at}`;
    if ((r.way !== 'L' && r.way !== 'R') || r.to <= r.from || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  for (const [book, nights] of slept) {
    for (const n of nights) all = all.flatMap((s) => (s.book === book && s.way === 'L' && s.at < n.at && s.at > n.at - DAY ? without(s, n.from, n.to) : [s]));
  }

  let busy = 0;
  for (const [i, s] of all.entries()) {
    const at = Math.max(s.at, Math.min(busy, endOf(s)));
    if (at > s.at) all[i] = { ...s, at, secs: endOf(s) - at };
    busy = Math.max(busy, endOf(s));
  }
  return { all, books, finished: rows.filter((r) => r.way === 'F').map(({ book, at }) => ({ book, at })) };
}

export const secsOf = (list: Listed[], way?: Mode): number => list.reduce((sum, s) => sum + (way && s.way !== way ? 0 : s.secs), 0);
/** `list`: in order of time. A page that was put away half read, as when the screen went off, is in it again afterwards, and counts once. */
export function unitsOf(list: Listed[], way: Mode): number {
  const upTo = new Map<string, Listed>();
  let units = 0;
  for (const s of list) {
    if (s.way !== way) continue;
    const before = way === 'R' ? upTo.get(s.book) : undefined;
    const twice = before && s.from >= before.from ? before.to - s.from : 0;
    units += s.to - s.from - (twice > 0 && twice <= 2 * PAGE_UNITS ? Math.min(twice, s.to - s.from) : 0);
    upTo.set(s.book, s);
  }
  return units;
}

// ---- days and hours

/** Reading past midnight belongs to the evening. */
export const DAY_STARTS = 4;

/** The day that a moment belongs to, as a number that grows by one each day. */
export function dayOf(at: number): number {
  const d = new Date(at * 1000);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000) - (d.getHours() < DAY_STARTS ? 1 : 0);
}
/** Its noon, to be formatted. */
export function dateOf(day: number): Date {
  const d = new Date(day * 86_400_000);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12);
}
export const dayNumber = (year: number, month: number, date: number): number => Math.round(Date.UTC(year, month, date) / 86_400_000);
export const daysOf = (list: Listed[]): number[] => [...new Set(list.map((s) => dayOf(s.at)))].sort((a, b) => a - b);

/** Seconds in each hour of the day; the first one begins at 4 AM. A stretch over the full hour counts in both. */
export function byHour(list: Listed[], way?: Mode): number[] {
  const hours = Array<number>(24).fill(0);
  for (const s of list) {
    if (way && s.way !== way) continue;
    const end = endOf(s);
    for (let at = s.at; at < end; ) {
      const d = new Date(at * 1000);
      const left = 3600 - d.getMinutes() * 60 - d.getSeconds();
      const next = Math.min(end, at + Math.max(1, left));
      hours[(d.getHours() + 24 - DAY_STARTS) % 24]! += next - at;
      at = next;
    }
  }
  return hours;
}

/** The three hours in a row that hold the most, as hours of the clock; null when there is nothing. */
export function peakOf(hours: number[]): [from: number, to: number] | null {
  let best = 0;
  let most = 0;
  for (let i = 0; i <= 21; i++) {
    const sum = hours[i]! + hours[i + 1]! + hours[i + 2]!;
    if (sum > most) [best, most] = [i, sum];
  }
  return most > 0 ? [(best + DAY_STARTS) % 24, (best + DAY_STARTS + 3) % 24] : null;
}

/** So long a pause belongs to a sitting. */
const SITTING_PAUSE = 300;

export interface Sitting {
  book: string;
  way: Mode;
  from: number;
  to: number;
  at: number;
  end: number;
  /** Without its pauses. */
  secs: number;
}
/** For the lists that are read: one line for each time that somebody sat down with a book. */
export function sittingsOf(list: Listed[]): Sitting[] {
  const out: Sitting[] = [];
  for (const s of list) {
    if (s.secs <= 0) continue;
    const last = out.at(-1);
    if (last && last.book === s.book && last.way === s.way && s.at - last.end <= SITTING_PAUSE && dayOf(last.at) === dayOf(s.at)) {
      last.from = Math.min(last.from, s.from);
      last.to = Math.max(last.to, s.to);
      last.end = Math.max(last.end, endOf(s));
      last.secs += s.secs;
    } else out.push({ book: s.book, way: s.way, from: s.from, to: s.to, at: s.at, end: endOf(s), secs: s.secs });
  }
  return out;
}

// ---- how much of a book was listened to, and how much read

/** So much text between two pieces belongs to them: a page edge, a picture, a heading. */
const NEAR = 2 * PAGE_UNITS;
/** Title pages and the like, before the first page that was read. */
const START_PART = 0.03;
/** Notes and adverts after the end of a book that was finished. */
const END_PART = 0.1;
/** Whoever goes on elsewhere in the book so soon has skipped what lies between. */
const SKIP_SECS = 1800;

export interface Piece {
  from: number;
  to: number;
  way: Mode;
}
export interface Gap {
  from: number;
  to: number;
  /** Bard saw the jump over it; otherwise it doesn't know what happened. */
  isSkipped: boolean;
}
export interface Share {
  length: number;
  /** How far the book is gone through. */
  reached: number;
  /** The first way through each part. */
  pieces: Piece[];
  /** What was gone through once more, the other way. */
  again: Piece[];
  gaps: Gap[];
  /** Whole percents of what was gone through; they add up to 100. */
  listened: number;
  read: number;
  none: number;
  /** Percent of the whole book, not rounded. */
  skipped: number;
  unseen: number;
  both: number;
  /** The gaps are filled by what the user said of them, so the percents are rough. */
  guess: Guess | null;
}

/** Whole numbers that add up to `total`. */
export function wholeParts(parts: number[], total = 100): number[] {
  const sum = parts.reduce((a, b) => a + b, 0);
  if (sum <= 0) return parts.map(() => 0);
  const exact = parts.map((p) => (p / sum) * total);
  const whole = exact.map(Math.floor);
  let left = total - whole.reduce((a, b) => a + b, 0);
  for (const [, i] of exact.map((x, i) => [x - whole[i]!, i] as const).sort((a, b) => b[0] - a[0])) if (left-- > 0) whole[i]!++;
  return whole;
}

/** The parts of a range that `pieces`, in order of place, don't have. */
function freeIn(from: number, to: number, pieces: Array<{ from: number; to: number }>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let at = from;
  for (const p of pieces) {
    if (p.to <= at) continue;
    if (p.from >= to) break;
    if (p.from > at) out.push([at, p.from]);
    at = p.to;
  }
  if (at < to) out.push([at, to]);
  return out;
}
const insert = <T extends { from: number }>(list: T[], one: T): void => {
  const i = list.findIndex((p) => p.from > one.from);
  list.splice(i < 0 ? list.length : i, 0, one);
};

/** `list`: of one book, in order of time. `place`: where the book is now, in its own units; null when nobody knows. */
export function shareOf(list: Listed[], book: { length: number; place: number | null; isFinished: boolean; guess: Guess | null }): Share {
  const pieces: Piece[] = [];
  const again: Piece[] = [];
  for (const s of list) {
    const other = pieces.filter((p) => p.way !== s.way).map((p) => ({ from: Math.max(p.from, s.from), to: Math.min(p.to, s.to) }));
    for (const { from, to } of other) if (to > from) for (const [a, z] of freeIn(from, to, again)) insert(again, { from: a, to: z, way: s.way });
    for (const [from, to] of freeIn(s.from, s.to, pieces)) insert(pieces, { from, to, way: s.way });
  }
  const first = pieces[0];
  const last = pieces.at(-1);
  const length = Math.max(book.length, last?.to ?? 0, 1);
  if (first && first.from <= Math.max(NEAR, length * START_PART)) first.from = 0;
  for (const [i, p] of pieces.entries()) {
    const next = pieces[i + 1];
    if (next && next.from - p.to <= NEAR) p.to = next.from;
  }
  // Pieces of one kind are one.
  for (let i = pieces.length - 1; i > 0; i--) {
    const [a, b] = [pieces[i - 1]!, pieces[i]!];
    if (a.way === b.way && a.to === b.from) pieces.splice(i - 1, 2, { ...a, to: b.to });
  }

  const end = pieces.at(-1)?.to ?? 0;
  let reached = book.isFinished ? length : Math.min(length, book.place ?? end);
  const isNearEnd = reached - end <= (book.isFinished ? Math.max(NEAR, length * END_PART) : NEAR);
  if (end > 0 && reached > end && isNearEnd) reached = end;

  const jumps = list.slice(1).flatMap((s, i) => {
    const before = list[i]!;
    return s.device === before.device && s.at - endOf(before) < SKIP_SECS && s.from - before.to > NEAR ? [[before.to, s.from] as const] : [];
  });
  const gaps = freeIn(0, reached, pieces).map(([from, to]): Gap => ({ from, to, isSkipped: jumps.some(([a, z]) => a <= from + NEAR && z >= to - NEAR) }));

  const size = (parts: Array<{ from: number; to: number }>): number => parts.reduce((sum, p) => sum + p.to - p.from, 0);
  let listened = size(pieces.filter((p) => p.way === 'L'));
  let read = size(pieces.filter((p) => p.way === 'R'));
  let none = size(gaps);
  const guess = none > 0 && book.guess && book.guess.listened + book.guess.read > 0 ? book.guess : null;
  if (guess) {
    const said = ((guess.listened + guess.read) / 100) * length;
    const fits = Math.min(1, none / said) / 100;
    listened += guess.listened * length * fits;
    read += guess.read * length * fits;
    none = Math.max(0, none - said);
  }
  const [l, r, n] = wholeParts([listened, read, none]) as [number, number, number];
  const percent = (units: number): number => (units / length) * 100;
  return {
    length, reached, pieces, again, gaps, guess,
    listened: l, read: r, none: n,
    skipped: percent(size(gaps.filter((g) => g.isSkipped))),
    unseen: percent(size(gaps.filter((g) => !g.isSkipped))),
    both: percent(size(again)),
  };
}
