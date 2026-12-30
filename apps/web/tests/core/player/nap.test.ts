/** Plan 6.2: which ways back are worth offering, and for how long. */
import { expect, it } from 'vitest';
import { isStillThere, waysBack, type Nap } from '../../../src/core/player/nap';

const MIN = 60_000;
const at = (ms: number) => ({ partFileId: 'f', partOffsetMs: ms, bookPositionMs: ms });
const nap = (set: number, touched: number, stopped: number): Nap => ({ bookId: 'b', set: at(set), touched: at(touched), stopped: at(stopped) });
const ways = (n: Nap) => waysBack(n, (p) => p.bookPositionMs).map((w) => [w.what, w.ms / MIN]);

it.each([
  ['both, the earlier first', nap(10 * MIN, 20 * MIN, 40 * MIN), [['set', 10], ['touched', 20]]],
  ['a jump back since the timer was set', nap(20 * MIN, 5 * MIN, 25 * MIN), [['touched', 5], ['set', 20]]],
  ['less than a minute apart: only where it was set', nap(10 * MIN, 10.5 * MIN, 40 * MIN), [['set', 10]]],
  ['touched just before it stopped', nap(10 * MIN, 39.5 * MIN, 40 * MIN), [['set', 10]]],
  ['a timer of less than a minute', nap(39.5 * MIN, 39.5 * MIN, 40 * MIN), []],
  ['a jump back after which it ended before both', nap(50 * MIN, 45 * MIN, 45.2 * MIN), []],
])('%s', (_name, n, expected) => expect(ways(n)).toEqual(expected));

it('holds until the listener is elsewhere in the book, but not for the step back of Play', () => {
  const stopped = 40 * MIN;
  expect([-10_000, 0, 5 * MIN, -30_000, 11 * MIN].map((d) => isStillThere(stopped, stopped + d))).toEqual([true, true, true, false, false]);
});
