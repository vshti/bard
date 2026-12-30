import { expect, test } from 'vitest';
import type { Way } from '../../src/core/stats/stretch';
import { dateOf, dayNumber, type Listed } from '../../src/core/stats/sums';
import { byBook, byDay, daysInRow, finishedIn, glanceOf, linesFor, lineText, spanOf, within } from '../../src/ui/allStats';

const TODAY = dayNumber(2026, 11, 30);
const at = (month: number, day: number, hour = 12) => new Date(2026, month, day, hour).getTime() / 1000;
const row = (way: Way, when: number, secs: number, book = 'a', units = 1500, speed = 1) => ({ book, way, from: 0, to: units, at: when, secs, speed, device: 'D' }) as Listed;

test('a week is the last seven days, and the ones before it', () => {
  const week = spanOf('week', 0, TODAY, TODAY - 20);
  expect(week).toMatchObject({ from: TODAY - 6, to: TODAY, name: 'Last 7 days', hasEarlier: true, hasLater: false });
  expect(week.parts.map((p) => p.short)).toEqual(['Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed']);
  expect(spanOf('week', 2, TODAY, TODAY - 20)).toMatchObject({ to: TODAY - 14, name: 'Dec 10 to Dec 16', hasEarlier: false, hasLater: true });
});

test('months and years, also over the turn of a year', () => {
  expect(spanOf('month', 0, TODAY, 0)).toMatchObject({ from: dayNumber(2026, 11, 1), to: dayNumber(2026, 11, 31), name: 'December 2026' });
  expect(spanOf('month', 12, TODAY, 0)).toMatchObject({ from: dayNumber(2025, 11, 1), name: 'December 2025' });
  expect(spanOf('month', 10, TODAY, 0).to).toBe(dayNumber(2026, 1, 28));
  const year = spanOf('year', 1, TODAY, 0);
  expect(year).toMatchObject({ name: '2025', from: dayNumber(2025, 0, 1), to: dayNumber(2025, 11, 31) });
  expect(year.parts).toHaveLength(12);
});

test('all of it: by month, and by year once that is too many', () => {
  const some = spanOf('all', 0, TODAY, dayNumber(2026, 8, 12));
  expect(some).toMatchObject({ name: 'Since September 2026', hasEarlier: false, hasLater: false });
  expect(some.parts.map((p) => p.name)).toEqual(['September 2026', 'October 2026', 'November 2026', 'December 2026']);
  expect(spanOf('all', 0, TODAY, dayNumber(2024, 2, 1)).parts.map((p) => p.short)).toEqual(['2024', '2025', '2026']);
  expect(spanOf('all', 0, TODAY, TODAY).parts).toHaveLength(1);
});

test('a night belongs to the day before', () => {
  const days = byDay([row('L', at(11, 29, 23), 60), row('L', at(11, 30, 2), 60), row('L', at(11, 30, 9), 60)]);
  expect([...days.keys()].map((d) => dateOf(d).getDate())).toEqual([29, 30]);
  expect(within(days, TODAY - 1, TODAY - 1)).toHaveLength(2);
});

test('the books by their time; the hidden ones are one without a name', () => {
  const list = [row('L', 1, 100, 'a'), row('R', 2, 300, 'b'), row('L', 3, 250, 'secret'), row('L', 4, 150, 'other')];
  expect(byBook(list, new Set(['secret', 'other'])).map(({ id, secs }) => [id, secs])).toEqual([[null, 400], ['b', 300], ['a', 100]]);
});

test('what was finished counts once in a span', () => {
  const finished = [{ book: 'a', at: at(11, 2) }, { book: 'b', at: at(11, 5) }, { book: 'a', at: at(11, 9) }, { book: 'c', at: at(10, 9) }];
  expect(finishedIn(finished, dayNumber(2026, 11, 1), TODAY)).toEqual(['a', 'b']);
});

test('days in a row stay until a day is over', () => {
  const has = (...ago: number[]) => new Map(ago.map((n) => [TODAY - n, 1]));
  expect(daysInRow(has(0, 1, 2, 4), TODAY)).toBe(3);
  expect(daysInRow(has(1, 2), TODAY)).toBe(2);
  expect(daysInRow(has(2, 3), TODAY)).toBe(0);
});

test('at a glance', () => {
  expect(glanceOf([row('L', at(11, 1), 3600, 'a', 4500, 1.25), row('R', at(11, 2), 1800, 'b', 15_000)])).toEqual({ days: 2, pages: 10, pagesAnHour: 20, heard: 4500, speed: 1.25 });
  expect(glanceOf([])).toEqual({ days: 0, pages: 0, pagesAnHour: null, heard: 0, speed: null });
});

test('at most three lines behind the bars', () => {
  expect(linesFor(5000)).toEqual([1800, 3600]);
  expect(linesFor(60)).toEqual([]);
  expect(linesFor(520)).toEqual([300]);
  expect(linesFor(3_000_000)).toHaveLength(2);
  expect([900, 5400, 7200].map(lineText)).toEqual(['15m', '1h 30m', '2h']);
});
