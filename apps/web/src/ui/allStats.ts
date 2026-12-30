/** Plan 9: what the Statistics page says. Pure. */
import type { Statistics } from './stores/statistics';
import { dateOf, dayNumber, dayOf, daysOf, secsOf, unitsOf, type Listed } from '../core/stats/sums';
import { PAGE_UNITS } from '../core/reading/units';
import { pagesAnHour, speedOf } from './bookStats';

export type SpanKind = 'week' | 'month' | 'year' | 'all';
export interface Part {
  from: number;
  to: number;
  /** Below its bar. */
  short: string;
  name: string;
}
export interface Span {
  from: number;
  to: number;
  name: string;
  /** Its bars. A month has none, but its days. */
  parts: Part[];
  hasEarlier: boolean;
  hasLater: boolean;
}

const format = (o: Intl.DateTimeFormatOptions): ((d: Date) => string) => {
  const f = new Intl.DateTimeFormat('en', o);
  return (d) => f.format(d);
};
const weekday = format({ weekday: 'short' });
const shortDay = format({ month: 'short', day: 'numeric' });
const longDay = format({ weekday: 'long', month: 'long', day: 'numeric' });
const letter = format({ month: 'narrow' });
const monthYear = format({ month: 'long', year: 'numeric' });

export const dayName = (day: number): string => longDay(dateOf(day));

function monthPart(year: number, month: number): Part {
  const from = dayNumber(year, month, 1);
  return { from, to: dayNumber(year, month + 1, 0), short: letter(dateOf(from)), name: monthYear(dateOf(from)) };
}
/** So many months still stand beside each other; more are shown as years. */
const MOST_MONTHS = 18;

/** `back`: how many of its kind ago. `first`: the first day that anything was counted on. */
export function spanOf(kind: SpanKind, back: number, today: number, first: number): Span {
  const now = dateOf(today);
  const year = now.getFullYear();
  const make = (from: number, to: number, name: string, parts: Part[]): Span => ({ from, to, name, parts, hasEarlier: kind !== 'all' && from > first, hasLater: back > 0 });
  if (kind === 'week') {
    const to = today - back * 7;
    const parts = Array.from({ length: 7 }, (_, i): Part => {
      const day = to - 6 + i;
      return { from: day, to: day, short: weekday(dateOf(day)), name: dayName(day) };
    });
    return make(to - 6, to, back === 0 ? 'Last 7 days' : `${shortDay(dateOf(to - 6))} to ${shortDay(dateOf(to))}`, parts);
  }
  if (kind === 'month') {
    const { from, to, name } = monthPart(year, now.getMonth() - back);
    return make(from, to, name, []);
  }
  if (kind === 'year') {
    const y = year - back;
    return make(dayNumber(y, 0, 1), dayNumber(y, 11, 31), String(y), Array.from({ length: 12 }, (_, i) => monthPart(y, i)));
  }
  const start = dateOf(Math.min(first, today));
  const months = (year - start.getFullYear()) * 12 + now.getMonth() - start.getMonth() + 1;
  const parts =
    months <= MOST_MONTHS
      ? Array.from({ length: months }, (_, i) => monthPart(start.getFullYear(), start.getMonth() + i))
      : Array.from({ length: year - start.getFullYear() + 1 }, (_, i): Part => {
          const y = start.getFullYear() + i;
          return { from: dayNumber(y, 0, 1), to: dayNumber(y, 11, 31), short: String(y), name: String(y) };
        });
  return make(Math.min(first, today), today, `Since ${monthYear(start)}`, parts);
}

/** By the day they belong to. */
export function byDay(all: Listed[]): Map<number, Listed[]> {
  const days = new Map<number, Listed[]>();
  for (const s of all) {
    const day = dayOf(s.at);
    const there = days.get(day);
    if (there) there.push(s);
    else days.set(day, [s]);
  }
  return days;
}
export function within(days: Map<number, Listed[]>, from: number, to: number): Listed[] {
  return [...days].filter(([day]) => day >= from && day <= to).flatMap(([, list]) => list);
}

export interface BookTime {
  /** Null: all hidden books together. */
  id: string | null;
  list: Listed[];
  secs: number;
}
/** The one with the most time first. The names of hidden books aren't told, not even by their number. */
export function byBook(list: Listed[], hidden: ReadonlySet<string>): BookTime[] {
  const books = new Map<string | null, Listed[]>();
  for (const s of list) {
    const id = hidden.has(s.book) ? null : s.book;
    const there = books.get(id);
    if (there) there.push(s);
    else books.set(id, [s]);
  }
  return [...books].map(([id, of]) => ({ id, list: of, secs: secsOf(of) })).sort((a, b) => b.secs - a.secs);
}

/** Each book once in a span, the last one first. */
export function finishedIn(finished: Statistics['lists']['finished'], from: number, to: number): string[] {
  const last = new Map<string, number>();
  for (const { book, at } of finished) if (dayOf(at) >= from && dayOf(at) <= to) last.set(book, Math.max(at, last.get(book) ?? 0));
  return [...last].sort((a, b) => b[1] - a[1]).map(([book]) => book);
}

/** Up to today, or to yesterday as long as today has nothing yet. */
export function daysInRow(days: ReadonlyMap<number, unknown>, today: number): number {
  let day = days.has(today) ? today : today - 1;
  let n = 0;
  while (days.has(day--)) n++;
  return n;
}

export interface Glance {
  days: number;
  pages: number;
  pagesAnHour: number | null;
  /** Seconds of the recordings, at their own speed. */
  heard: number;
  speed: number | null;
}
export function glanceOf(list: Listed[]): Glance {
  return {
    days: daysOf(list).length,
    pages: Math.round(unitsOf(list, 'R') / PAGE_UNITS),
    pagesAnHour: pagesAnHour(list),
    heard: list.reduce((sum, s) => sum + (s.way === 'L' ? s.secs * (s.speed || 1) : 0), 0),
    speed: speedOf(list),
  };
}

const STEPS = [120, 300, 600, 900, 1800, 3600, 7200, 10_800, 14_400, 36_000, 72_000, 108_000, 144_000, 180_000, 360_000];
/** The lines behind the bars, in seconds: at most three. */
export function linesFor(most: number): number[] {
  const step = STEPS.find((s) => most / s <= 3) ?? Math.ceil(most / 3 / 360_000) * 360_000;
  return [1, 2, 3].map((n) => n * step).filter((at) => at <= most);
}
export const lineText = (secs: number): string => (secs % 3600 === 0 ? `${secs / 3600}h` : secs < 3600 ? `${secs / 60}m` : `${Math.floor(secs / 3600)}h ${(secs % 3600) / 60}m`);
