/** When what plays will end, at the speed it plays, as a time of day. */
import { derived, readable, type Readable } from 'svelte/store';
import { clockTime } from '../bookStats';
import { drawnState } from './drawnState';
import { eInk } from './eInk';

/** Further off, a time of day says nothing: nobody listens through. */
const MOST_AHEAD_MS = 18 * 3_600_000;
/** The place comes in steps, and the time must not jump between two minutes with them. */
const SAME_END_MS = 5_000;
/** In a pause the end moves on with the clock. */
const LOOK_EVERY_MS = 10_000;

const now: Readable<number> = readable(Date.now(), (set) => {
  set(Date.now());
  const timer = setInterval(() => set(Date.now()), LOOK_EVERY_MS);
  return () => clearInterval(timer);
});

/** One for each line that shows it. Empty when there is nothing to say; on e-ink also in a pause, as each change is a flicker. */
export function createEndsAt(): Readable<(leftMs: number) => string> {
  let shown = 0;
  /** An e-ink screen draws the place once a minute: the time left is as old as that, and goes with the time it had then. */
  let drawn: unknown;
  let drawnMs = 0;
  return derived([drawnState, eInk, now], ([$state, $ink]) => {
    if ($state !== drawn || !$ink) [drawn, drawnMs] = [$state, Date.now()];
    return (leftMs: number): string => {
      const ahead = leftMs / ($state?.speed || 1);
      if (!$state || ahead < 1_000 || ahead > MOST_AHEAD_MS || ($ink && !$state.playing)) return '';
      const end = ($ink ? drawnMs : Date.now()) + ahead;
      if (Math.abs(end - shown) > SAME_END_MS) shown = end;
      return clockTime(shown);
    };
  });
}
