import { expect, test } from 'vitest';
import { byHour, dateOf, dayNumber, dayOf, daysOf, listsOf, peakOf, secsOf, shareOf, sittingsOf, unitsOf, wholeParts, type Listed } from '../../../src/core/stats/sums';
import type { Stretch, Way } from '../../../src/core/stats/stretch';

const at = (hour: number, minute = 0, day = 5) => new Date(2026, 0, day, hour, minute).getTime() / 1000;
const row = (way: Way, from: number, to: number, when: number, secs = 600, book = 'b'): Stretch => ({ book, way, from, to, at: when, secs, speed: 1 });
const lists = (...devices: Stretch[][]) => listsOf(devices.map((rows, i) => ({ device: `D${i}`, books: {}, rows })));
const PAGE = 1500;
const LENGTH = 100 * PAGE;
const share = (list: Listed[], more: Partial<Parameters<typeof shareOf>[1]> = {}) => shareOf(list, { length: LENGTH, place: null, isFinished: false, guess: null, ...more });
const page = (n: number) => n * PAGE;

test('the same minutes on two devices count once', () => {
  const { all } = lists([row('L', 0, 600, at(20))], [row('R', 0, 300, at(20, 5), 600), row('R', 300, 400, at(20, 6), 60)]);
  expect(secsOf(all, 'L')).toBe(600);
  expect(secsOf(all, 'R')).toBe(300);
});

test('what was slept through is out again, unless that was undone', () => {
  const heard = row('L', 0, 1000, at(23), 1000);
  const { all } = lists([heard, row('N', 400, 1000, at(23, 40), 0)]);
  expect(all).toEqual([{ ...heard, device: 'D0', to: 400, secs: 400 }]);
  expect(secsOf(lists([heard, row('N', 400, 1000, at(23, 40), 0), row('U', 1000, 1000, at(23, 41), 0)]).all)).toBe(1000);
  // Heard again the next evening, it stays.
  expect(secsOf(lists([heard, row('N', 400, 1000, at(23, 40), 0), row('L', 400, 1000, at(21, 0, 6), 600)]).all)).toBe(1000);
});

test('a day ends at 4 in the morning', () => {
  expect(dayOf(at(1, 30, 6))).toBe(dayOf(at(22)));
  expect(dayOf(at(4, 0, 6))).toBe(dayOf(at(22)) + 1);
  expect(dayOf(at(12))).toBe(dayNumber(2026, 0, 5));
  expect(dateOf(dayNumber(2026, 0, 5)).getDate()).toBe(5);
  expect(daysOf(lists([row('L', 0, 1, at(22)), row('L', 1, 2, at(1, 0, 6))]).all)).toHaveLength(1);
});

test('the hours, and the three that hold the most', () => {
  const { all } = lists([row('L', 0, 1, at(21, 50), 1200), row('R', 0, 1, at(8), 300)]);
  const hours = byHour(all);
  expect([hours[17], hours[18], hours[4]]).toEqual([600, 600, 300]);
  expect(peakOf(hours)).toEqual([20, 23]);
  expect(peakOf(byHour([]))).toBeNull();
});

test('short pauses belong to one sitting', () => {
  const { all } = lists([row('L', 0, 600, at(20)), row('L', 600, 900, at(20, 12), 300), row('R', 900, 1200, at(20, 18), 300), row('R', 1200, 1300, at(21), 60)]);
  expect(sittingsOf(all).map((s) => [s.way, s.from, s.to, s.secs])).toEqual([['L', 0, 900, 900], ['R', 900, 1200, 300], ['R', 1200, 1300, 60]]);
});

test('each part counts for the first way through it', () => {
  const { all } = lists([row('L', 0, page(40), at(20)), row('R', page(30), page(60), at(21))]);
  const s = share(all, { place: page(60) });
  expect([s.listened, s.read, s.none]).toEqual([67, 33, 0]);
  expect(s.again).toEqual([{ from: page(30), to: page(40), way: 'R' }]);
  expect(s.both).toBeCloseTo(10);
  expect(s.pieces).toEqual([{ from: 0, to: page(40), way: 'L' }, { from: page(40), to: page(60), way: 'R' }]);
});

test('a jump that Bard saw is skipped; one it did not see is not counted', () => {
  const seen = share(lists([row('R', 0, page(20), at(20)), row('R', page(40), page(50), at(20, 15))]).all);
  expect(seen.gaps).toEqual([{ from: page(20), to: page(40), isSkipped: true }]);
  expect(seen.skipped).toBeCloseTo(20);
  const later = share(lists([row('R', 0, page(20), at(20)), row('R', page(40), page(50), at(20, 0, 6))]).all);
  expect(later.gaps[0]!.isSkipped).toBe(false);
  // Read on another device that doesn't count, as an older Bard.
  const other = share(lists([row('R', 0, page(20), at(20))], [row('R', page(40), page(50), at(20, 15))]).all);
  expect([other.skipped, other.unseen]).toEqual([0, 20]);
});

test('from before counting: the start is not counted, and a word of the reader fills it', () => {
  const { all } = lists([row('R', page(60), page(100), at(20))]);
  const s = share(all, { isFinished: true });
  expect([s.listened, s.read, s.none, s.guess]).toEqual([0, 40, 60, null]);
  const said = share(all, { isFinished: true, guess: { listened: 45, read: 10 } });
  expect([said.listened, said.read, said.none]).toEqual([45, 50, 5]);
  // More than there is a gap for: it is made to fit.
  const much = share(all, { isFinished: true, guess: { listened: 100, read: 0 } });
  expect([much.listened, much.read, much.none]).toEqual([60, 40, 0]);
});

test('a book that was finished before Bard counted has only the estimate', () => {
  expect(share([], { isFinished: true })).toMatchObject({ listened: 0, read: 0, none: 100, unseen: 100 });
  expect(share([], { isFinished: true, guess: { listened: 70, read: 30 } })).toMatchObject({ listened: 70, read: 30, none: 0 });
});

test('title pages, page edges and what comes after the end are no gaps', () => {
  const { all } = lists([row('L', page(2.5), page(50), at(20)), row('R', page(51), page(93), at(21))]);
  expect(share(all, { isFinished: true })).toMatchObject({ gaps: [], none: 0, reached: page(93) });
  expect(share(all, { place: page(94) }).gaps).toEqual([]);
});

test('whole percents add up', () => {
  expect(wholeParts([1, 1, 1])).toEqual([34, 33, 33]);
  expect(wholeParts([0, 0, 0])).toEqual([0, 0, 0]);
});

test('a page that was read in two goes, as the screen went off, is one page', () => {
  const { all } = lists([
    row('R', page(0), page(3), at(9), 300),
    row('R', page(2), page(3), at(9, 20), 60), // again what was put away when the screen went off
    row('R', page(2), page(5), at(9, 30), 200),
    row('R', page(0), page(1), at(21), 100), // back at the beginning: read twice
  ]);
  expect(unitsOf(all, 'R')).toBe(6 * PAGE);
  expect(secsOf(all, 'R')).toBe(660);
});
