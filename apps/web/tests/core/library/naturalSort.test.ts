import { expect, test } from 'vitest';
import { naturalCompare, seriesOrderKey } from '../../../src/core/library/naturalSort';

test('parts sort naturally', () => {
  const names = ['MISTBORN0101P10.mp3', 'MISTBORN0101P2.mp3', 'MISTBORN0101P01.mp3'];
  expect(names.sort(naturalCompare)).toEqual(['MISTBORN0101P01.mp3', 'MISTBORN0101P2.mp3', 'MISTBORN0101P10.mp3']);
});
test('case-insensitive', () => expect(naturalCompare('a2', 'A10')).toBeLessThan(0));
test('series order key', () => {
  expect(seriesOrderKey('DCC 03 Season 3 - Matt Dinniman')).toBe(3);
  expect(seriesOrderKey('Brandon Sanderson - The Alloy of Law [Mistborn # 4]')).toBe(4);
  expect(seriesOrderKey('Warbreaker')).toBeNull();
});
