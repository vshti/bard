import { expect, test } from 'vitest';
import { changeTried, countedOnly, mergeTried, NONE_TRIED, parseTried, triedIds } from '../../../src/core/library/tried';
import type { ProgressRecord } from '../../../src/core/sync/records';

const at = (s: number): Date => new Date(Date.UTC(2027, 0, 1, 0, 0, s));
const rec = (bookId: string, finished = false): ProgressRecord => ({ bookId, bookPositionMs: 60_000, finished }) as ProgressRecord;

test('a tried book counts nowhere until it is finished or counted', () => {
  const places = { a: rec('a'), b: rec('b'), c: rec('c', true) };
  expect(Object.keys(countedOnly(places, new Set(['a', 'c', 'gone'])))).toEqual(['b', 'c']);
  expect(countedOnly(places, new Set(['c']))).toBe(places);
});

test('the later word of two devices counts, and is read as it was written', () => {
  const a = changeTried(NONE_TRIED, ['x', 'y'], true, at(1));
  const b = changeTried(a, ['x'], false, at(2));
  expect([...triedIds(mergeTried(a, b))]).toEqual(['y']);
  expect(mergeTried(a, b)).toEqual(mergeTried(b, a));
  expect(parseTried(JSON.stringify(b))).toEqual(b);
});
