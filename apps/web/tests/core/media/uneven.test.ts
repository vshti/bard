/** The Kotlin tests run the same cases. */
import { expect, test } from 'vitest';
import file from '../../fixtures/uneven.json';
import { isUneven, shareAt } from '../../../src/core/media/uneven';

test.each(file.cases)('$placeMs ms has $share of the file before it', ({ placeMs, share }) => {
  expect(shareAt(file.uneven, placeMs)).toBeCloseTo(share, 9);
});

test('only what can be right is used', () => {
  expect(isUneven(file.uneven)).toBe(true);
  for (const wrong of [undefined, null, 5, {}, { ...file.uneven, at: [0.5, 0.1] }, { ...file.uneven, at: ['0.5'] }, { ...file.uneven, durationMs: 0 }, { ...file.uneven, guessMs: null }]) {
    expect(isUneven(wrong)).toBe(false);
  }
});
