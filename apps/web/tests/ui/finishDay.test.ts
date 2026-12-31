import { expect, test } from 'vitest';
import type { IndexEntry } from '../../src/core/library/index';
import { NO_MARKS, type Marks } from '../../src/core/stats/marks';
import type { Stretch, Way } from '../../src/core/stats/stretch';
import { listsOf } from '../../src/core/stats/sums';
import type { Book } from '../../src/core/types';
import { finishText } from '../../src/ui/finishDay';

const HOUR = 3600;
/** January 2026; the 15th is a Thursday. */
const at = (day: number, hour = 20) => new Date(2026, 0, day, hour).getTime() / 1000;
const now = at(15, 12) * 1000;
const heard = (from: number, to: number, day: number, more: Partial<Stretch> = {}): Stretch => ({ book: 'b', way: 'L' as Way, from, to, at: at(day), secs: to - from, speed: 1, ...more });
const all = (rows: Stretch[], marks: Marks = NO_MARKS) => ({ lists: listsOf([{ device: 'D', books: {}, rows }]), marks });
const audio = { id: 'b', title: 'B', parts: [] } as unknown as Book;
const entry = { bookId: 'b', chapters: [], parts: [{ durationMs: 10 * HOUR * 1000 }], totalMs: 10 * HOUR * 1000 } as unknown as IndexEntry;
const placed = (hours: number, day = 14, more = {}) => ({ bookPositionMs: hours * HOUR * 1000, finished: false, speed: 1, updatedAt: new Date(at(day) * 1000).toISOString(), ...more });
const text = (rows: Stretch[], record: ReturnType<typeof placed>, marks?: Marks) => finishText(all(rows, marks), audio, entry, record, now);

/** An hour each evening from the 11th to the 14th. */
const evenings = [11, 12, 13, 14].map((day, i) => heard(i * HOUR, (i + 1) * HOUR, day));

test('at an hour a day, what is left says the day', () => {
  expect(text(evenings, placed(9.5))).toBe('Probably done today');
  expect(text(evenings, placed(8.5))).toBe('Done around tomorrow');
  expect(text(evenings, placed(4))).toBe('Done around Tuesday'); // six more: the 15th to the 20th
  expect(text(evenings, placed(1))).toBe('Done around January 23');
});

test('days without the book count, and what was heard twice counts once', () => {
  expect(text([evenings[0]!, heard(HOUR, 2 * HOUR, 14)], placed(8))).toBe('Done around Sunday'); // half an hour a day
  expect(text([...evenings, heard(0, HOUR, 14, { at: at(14, 9) })], placed(9.5))).toBe('Probably done today');
});

test('today counts once there is something of it', () => {
  const today = heard(4 * HOUR, 5 * HOUR, 15, { at: at(15, 10) });
  expect(text([...evenings, today], placed(9.5))).toBe('Done around tomorrow');
});

test('a book begun yesterday goes by the usual time a day of all books', () => {
  const others = [1, 3, 5, 7, 9, 11, 13].map((day) => heard(0, 2 * HOUR, day, { book: 'c' })); // two hours each other day
  expect(text([...others, heard(0, HOUR, 14)], placed(1))).toBe('Done around January 23');
  expect(text([heard(0, HOUR, 14)], placed(1))).toBe('');
});

test('nothing where there is nothing to say', () => {
  expect(text(evenings, placed(4, 14, { finished: true }))).toBe('');
  expect(text(evenings, placed(0))).toBe('');
  expect(finishText(null, audio, entry, placed(4), now)).toBe('');
  expect(finishText(all(evenings), audio, undefined, placed(4), now)).toBe('');
  // Its length is only known from what was counted.
  const known = { lists: listsOf([{ device: 'D', books: { b: { kind: 'a', length: 10 * HOUR, title: 'B' } }, rows: evenings }]), marks: NO_MARKS };
  expect(finishText(known, audio, undefined, placed(4), now)).toBe('Done around Tuesday');
  // It lay there for two weeks.
  expect(finishText(all(evenings), audio, entry, placed(4), now + 20 * 86_400_000)).toBe('');
  // Before the present round.
  expect(text(evenings, placed(1), { ...NO_MARKS, books: { b: { round: { is: at(15, 1) * 1000, set: 1 } } } })).toBe('');
});

test('a slow book gets a month, and one that would take years gets nothing', () => {
  const slow = [11, 14].map((day, i) => heard(i * 400, (i + 1) * 400, day));
  expect(text(slow, placed(5))).toBe('Done around April');
  const long = { ...entry, parts: [{ durationMs: 90 * HOUR * 1000 }], totalMs: 90 * HOUR * 1000 } as unknown as IndexEntry;
  expect(finishText(all(slow), audio, long, placed(5), now)).toBe('');
});
