import { expect, test } from 'vitest';
import type { PastReading } from '../../src/core/library/readings';
import type { Listed } from '../../src/core/stats/sums';
import type { Book } from '../../src/core/types';
import { againName, pastText, pastTimes } from '../../src/ui/readAgain';

const at = (month: number, day: number, year = 2026) => new Date(year, month - 1, day, 12).getTime() / 1000;
const now = at(12, 31) * 1000;
const past = (from: number | null, to: number | null, since = 0, until = now): PastReading => ({ from, to, since, until });

test('the times before in one line', () => {
  expect(pastText(undefined, now)).toBe('');
  expect(pastText([], now)).toBe('');
  expect(pastText([past(null, at(4, 10))], now)).toBe('Finished once before, April 10');
  expect(pastText([past(null, null)], now)).toBe('Finished once before');
  expect(pastText([past(null, at(4, 10, 2025)), past(null, at(6, 1))], now)).toBe('Finished twice before, last on June 1');
});

test('each time with its days and what was counted of it', () => {
  const row = (when: number, secs: number) => ({ book: 'b', way: 'L', from: 0, to: secs, at: when, secs, speed: 1, device: 'D' }) as Listed;
  const may = at(5, 1) * 1000;
  const times = pastTimes([past(at(3, 3), at(4, 10), 0, may), past(null, at(6, 1), may), past(null, null, now, now)], [row(at(3, 3), 600), row(at(4, 10), 300), row(at(5, 20), 60)], now);
  expect(times).toEqual([{ days: 'Days not known', secs: 0 }, { days: 'Until June 1', secs: 60 }, { days: 'March 3 to April 10', secs: 900 }]);
});

test('it is named for what one does with the book', () => {
  const ebook = { epub: {} } as unknown as Book;
  expect([againName({} as Book, false), againName(ebook, false), againName(ebook, true)]).toEqual(['Listen again', 'Read again', 'Start again']);
});
