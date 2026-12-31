import { expect, it } from 'vitest';
import { offeredLengths, usualLength, withLength } from '../../src/ui/sleepLengths';

it('offers the usual length first', () => {
  expect(offeredLengths([])).toEqual([15, 30, 45, 60]);
  expect(offeredLengths([25, 45, 25, 60])).toEqual([25, 15, 30, 45, 60]);
  expect(offeredLengths([30])).toEqual([30, 15, 45, 60]);
});

it('takes the last one of those set equally often, and forgets old ones', () => {
  expect(usualLength([20, 40])).toBe(40);
  const later = Array.from({ length: 10 }, () => 50).reduce(withLength, [20, 20, 20]);
  expect(later).toEqual(Array(10).fill(50));
});
