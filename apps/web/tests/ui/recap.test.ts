/** When "Where was I?" is offered. */
import { expect, it } from 'vitest';
import { awayText, isLongAgo } from '../../src/ui/reader/recap';

const DAY = 24 * 3_600_000;
const now = Date.parse('2026-12-30T12:00:00Z');

it('from three weeks on, and never for a book that was not read', () => {
  expect(isLongAgo(now - 21 * DAY, now)).toBe(true);
  expect(isLongAgo(now - 21 * DAY + 1, now)).toBe(false);
  expect(isLongAgo(null, now)).toBe(false);
});

it.each([
  [21, '3 weeks'],
  [60, '8 weeks'],
  [61, '2 months'],
  [364, '11 months'],
  [366, 'over 1 year'],
  [800, 'over 2 years'],
])('after %i days it says %s', (days, says) => {
  expect(awayText(now - days * DAY, now)).toBe(`Last read ${says} ago.`);
});
