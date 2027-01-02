import { beforeEach, expect, test } from 'vitest';
import { ReadRecorder } from '../../../src/core/stats/reading';

const SECOND = 1000;
let given: Array<[number, number, number]>;
let pages: ReadRecorder;
beforeEach(() => {
  given = [];
  pages = new ReadRecorder('b', (p) => given.push([p.from, p.to, p.tookMs / SECOND]));
  pages.show(0, 1200, 0, false);
});

test('a page that was read counts when the next one is opened', () => {
  pages.show(1200, 2400, 40 * SECOND, true);
  pages.show(2400, 3600, 70 * SECOND, true);
  expect(given).toEqual([[0, 1200, 40], [1200, 2400, 30]]);
});

test('pages that are flicked past do not', () => {
  for (let i = 1; i < 10; i++) pages.show(i * 1200, (i + 1) * 1200, i * SECOND, true);
  expect(given).toEqual([]);
});

test('a page that is left lying counts for as long as a slow reader needs', () => {
  pages.show(1200, 2400, 3 * 3600 * SECOND, true);
  expect(given).toEqual([[0, 1200, 240]]);
});

test('the last page counts when it was open long enough to be read', () => {
  pages.close(20 * SECOND);
  expect(given).toEqual([]);
  pages.show(0, 1200, 30 * SECOND, false);
  pages.close(65 * SECOND);
  expect(given).toEqual([[0, 1200, 35]]);
});

test('the clock stands while nobody can see the page', () => {
  pages.rest('hidden', true, 20 * SECOND);
  pages.rest('hidden', false, 500 * SECOND);
  pages.show(1200, 2400, 510 * SECOND, true);
  expect(given).toEqual([[0, 1200, 30]]);
});

test('while the voice speaks nothing is read, and afterwards it begins anew', () => {
  pages.rest('voice', true, 5 * SECOND);
  pages.show(1200, 2400, 60 * SECOND, false);
  pages.show(2400, 3600, 120 * SECOND, false);
  pages.rest('voice', false, 130 * SECOND);
  pages.show(3600, 4800, 170 * SECOND, true);
  expect(given).toEqual([[2400, 3600, 40]]);
});

test('the same place at another size of the text is one page', () => {
  pages.show(0, 800, 20 * SECOND, false);
  pages.show(800, 1600, 30 * SECOND, true);
  expect(given).toEqual([[0, 800, 30]]);
});

test('scrolled a little at a time, no text and no second counts twice', () => {
  for (let i = 1; i <= 24; i++) pages.show(i * 100, 1200 + i * 100, i * 3 * SECOND, true);
  const text = given.reduce((sum, [from, to]) => sum + to - from, 0);
  expect(text).toBeGreaterThan(2000);
  expect(text).toBeLessThanOrEqual(2400);
  expect(given.reduce((sum, [, , secs]) => sum + secs, 0)).toBeCloseTo(72, 0);
  for (const [i, [from]] of given.entries()) if (i > 0) expect(from).toBe(given[i - 1]![1]);
});

test('a page that was only looked at does not count, and the next begins anew', () => {
  pages.show(6000, 7200, 40 * SECOND, true);
  pages.forget(100 * SECOND);
  pages.show(0, 1200, 100 * SECOND, true);
  pages.show(1200, 2400, 130 * SECOND, true);
  expect(given).toEqual([[0, 1200, 40], [0, 1200, 30]]);
});

test.each([['the voice goes on', 'voice'], ['the screen goes off', 'hidden']] as const)('a pause of the voice is not reading, when %s', (_, why) => {
  pages.rest('voice', true, 5 * SECOND);
  pages.rest('voice', false, 60 * SECOND, 500);
  pages.rest(why, true, 110 * SECOND);
  pages.rest(why, false, 200 * SECOND, 900);
  pages.close(260 * SECOND);
  expect(given).toEqual([]);
});

test('after the voice only the rest of its page is read, in the time that this needs', () => {
  pages.rest('voice', true, 5 * SECOND);
  pages.rest('voice', false, 60 * SECOND, 1000);
  pages.show(1200, 2400, 63 * SECOND, true);
  pages.show(2400, 3600, 93 * SECOND, true);
  pages.close(133 * SECOND);
  expect(given).toEqual([[1000, 1200, 3], [1200, 2400, 30], [2400, 3600, 40]]);
});

test('a look elsewhere after the voice stopped does not make its page a read one', () => {
  pages.rest('voice', true, 5 * SECOND);
  pages.rest('voice', false, 60 * SECOND, 300);
  pages.show(9000, 10200, 100 * SECOND, true);
  pages.forget(110 * SECOND);
  expect(given).toEqual([]);
});

test('scrolled on after the voice, it counts from where that stopped', () => {
  pages.rest('voice', true, 5 * SECOND);
  pages.rest('voice', false, 60 * SECOND, 500);
  for (let i = 1; i <= 12; i++) pages.show(i * 100, 1200 + i * 100, (60 + i * 3) * SECOND, true);
  expect(given[0]![0]).toBe(500);
  expect(given.at(-1)![1]).toBe(1200);
  expect(given.reduce((sum, [, , secs]) => sum + secs, 0)).toBeCloseTo(36, 0);
});

test('opened from the player, the page counts from where that stands', () => {
  pages.show(0, 0, 0, false);
  pages.heardUpTo(700);
  pages.show(0, 1200, 0, false);
  pages.show(1200, 2400, 20 * SECOND, true);
  expect(given).toEqual([[700, 1200, 20]]);
});

test('a place of the voice that is not on this page changes nothing', () => {
  pages.rest('voice', true, 5 * SECOND);
  pages.rest('voice', false, 60 * SECOND, 5000);
  pages.show(1200, 2400, 90 * SECOND, true);
  expect(given).toEqual([[0, 1200, 30]]);
});
