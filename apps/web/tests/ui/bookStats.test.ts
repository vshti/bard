import { expect, test } from 'vitest';
import type { IndexEntry } from '../../src/core/library/index';
import { NO_MARKS, type Marks } from '../../src/core/stats/marks';
import type { Stretch, Way } from '../../src/core/stats/stretch';
import { listsOf } from '../../src/core/stats/sums';
import type { Book } from '../../src/core/types';
import { bookStats, readingPace, USUAL_PACE, dayText, durationText, habitText, marksOf, pagesAnHour, peakText, shareIsOf, speedOf, switchesOf, timesText, usualChapter, whereText } from '../../src/ui/bookStats';

const at = (hour: number, minute = 0, day = 5) => new Date(2026, 0, day, hour, minute).getTime() / 1000;
const row = (way: Way, from: number, to: number, when: number, secs = 600, speed = 1): Stretch => ({ book: 'b', way, from, to, at: when, secs, speed });
const all = (rows: Stretch[], marks: Marks = NO_MARKS) => ({ lists: listsOf([{ device: 'D', books: {}, rows }]), marks });
const ebook = { id: 'b', title: 'B', epub: {} } as unknown as Book;
const audio = { id: 'b', title: 'B' } as unknown as Book;
const textMs = 150_000 * 60;
const text = (narrated: boolean) => ({ bookId: 'b', chapters: [], parts: [], ebook: { textMs, narrated } }) as unknown as IndexEntry;
const upTo = (share: number, finished = false) => ({ bookPositionMs: textMs * share, finished });

test('times and days in words', () => {
  expect([0, 20, 90, 3600, 5400].map(durationText)).toEqual(['0m', '<1m', '2m', '1h 0m', '1h 30m']);
  expect(timesText(at(21), at(21, 40))).toBe('9:00 to 9:40 PM');
  expect(timesText(at(11, 50), at(12, 10))).toBe('11:50 AM to 12:10 PM');
  expect(dayText(at(8), at(9) * 1000)).toBe('January 5');
  expect(dayText(at(8), new Date(2027, 1, 1).getTime())).toBe('January 5, 2026');
  expect(peakText(new Array(24).fill(0))).toBe('');
});

test('a narrated ebook: its share, its pace and how often one changed', () => {
  const rows = [row('R', 0, 15_000, at(8), 1200), row('L', 15_000, 45_000, at(21), 2400, 1.25), row('R', 45_000, 60_000, at(8, 0, 6), 1200)];
  const stats = bookStats(all(rows), ebook, text(true), upTo(0.4))!;
  expect(stats.share).toMatchObject({ listened: 50, read: 50, none: 0 });
  expect(shareIsOf(stats)).toBe('Of the 40% so far');
  expect(stats).toMatchObject({ secs: 4800, days: 2, place: 40, way: 'R' });
  expect(pagesAnHour(stats.list)).toBe(30);
  expect(speedOf(stats.list)).toBe(1.25);
  expect(switchesOf(stats.list)).toBe(2);
  expect(habitText(stats.list)).toMatch(/^You listen mostly between .+, and read mostly between .+\.$/);
});

test('one that was finished before Bard counted can be said roughly', () => {
  expect(bookStats(all([]), ebook, text(true), upTo(1, true))?.share).toMatchObject({ none: 100, guess: null });
  const marks: Marks = { ...NO_MARKS, books: { b: { guess: { is: { listened: 70, read: 30 }, set: 1 } } } };
  const stats = bookStats(all([], marks), ebook, text(true), upTo(1, true))!;
  expect(stats.share).toMatchObject({ listened: 70, read: 30, none: 0 });
  expect(shareIsOf(stats)).toBe('Of the whole book');
  expect(stats.secs).toBe(0);
});

test('a book with one way has no share, and one never opened nothing at all', () => {
  expect(bookStats(all([row('L', 0, 600, at(8))]), audio, undefined, undefined)).toMatchObject({ share: null, way: 'L', secs: 600 });
  expect(bookStats(all([row('R', 0, 600, at(8))]), ebook, text(false), upTo(0.1))).toMatchObject({ share: null, way: 'R' });
  expect(bookStats(all([]), ebook, text(true), undefined)).toBeNull();
  expect(bookStats(all([]), audio, undefined, undefined)).toBeNull();
});

test('after a reset it starts again, and what was before stays as time', () => {
  const marks: Marks = { ...NO_MARKS, books: { b: { round: { is: at(12) * 1000, set: 1 } } } };
  const stats = bookStats(all([row('R', 0, 1500, at(8), 300), row('R', 0, 1500, at(20), 200)], marks), ebook, text(true), upTo(0.01))!;
  expect(stats).toMatchObject({ secs: 200, secsBefore: 300 });
});

test('where a sitting was: chapters by name, else percents', () => {
  const marks = [{ title: 'One', at: 0 }, { title: 'Two', at: 100 }, { title: 'Three', at: 400 }];
  expect(whereText(10, 100, marks, 500)).toBe('One');
  expect(whereText(10, 101, marks, 500)).toBe('One to Two');
  expect(whereText(10, 101, [], 500)).toBe('from 2% to 21%');
  expect(whereText(10, 101, [], 0)).toBe('');
  expect(usualChapter(marks, 500)).toBe(100);
  expect(usualChapter([], 500)).toBeNull();
  expect(marksOf({ chapters: [{ title: 'A', startMs: 0 }, { title: 'B', startMs: 5000 }] } as unknown as IndexEntry, undefined)).toEqual([{ title: 'A', at: 0 }, { title: 'B', at: 5 }]);
});

test('time left goes by the pace of this reader: in this book, else in all, else the usual one', () => {
  const read = (book: string, units: number, secs: number, at: number): Stretch => ({ ...row('R', 0, units, at, secs), book });
  const paceOf = (rows: Stretch[], book = 'b') => Math.round(readingPace(listsOf([{ device: 'd', rows, books: {} }]).all, book));
  expect(paceOf([])).toBe(USUAL_PACE);
  expect(paceOf([read('b', 5_000, 599, 10_000)])).toBe(USUAL_PACE);
  expect(paceOf([read('b', 15_000, 600, 10_000)])).toBe(1500);
  // Half an hour in this book counts alone; less does not.
  expect(paceOf([read('x', 60_000, 1_800, 10_000), read('b', 15_000, 1_800, 20_000)])).toBe(500);
  expect(paceOf([read('x', 60_000, 1_800, 10_000), read('b', 15_000, 600, 20_000)])).toBe(1875);
  // What was read last counts, up to five hours.
  expect(paceOf([read('b', 900_000, 18_000, 10_000), read('b', 300_000, 18_000, 40_000)])).toBe(1000);
  // Leafing, or a page that was left open.
  expect([paceOf([read('b', 900_000, 1_800, 10_000)]), paceOf([read('b', 100, 1_800, 10_000)])]).toEqual([4000, 300]);
  // Listening has its own speed.
  expect(paceOf([{ ...row('L', 0, 90_000, 10_000, 1_800) }])).toBe(USUAL_PACE);
});
