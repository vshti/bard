/**
 * Plan 4b: the player's state as it is drawn. On an e-ink screen every change is a flicker, so while a book plays its
 * place moves on once a minute. Only for the eye: what saves, seeks or marks a place takes `controllerState`.
 */
import { derived, type Readable } from 'svelte/store';
import type { ControllerState } from '../../core/player/controller';
import { formatClock } from '../libraryView';
import { controllerState } from './app';
import { eInk } from './eInk';

const STEP_MS = 60_000;
/** Between two words of the player, one a second. More, or back, is a jump. */
const JUMP_MS = 5_000;

const same = (a: ControllerState, b: ControllerState): boolean =>
  a.bookId === b.bookId && a.playing === b.playing && a.chapterIndex === b.chapterIndex && a.totalMs === b.totalMs && a.speed === b.speed &&
  a.awaitingDecision === b.awaitingDecision && a.stuck === b.stuck && a.over === b.over &&
  JSON.stringify(a.sleep) === JSON.stringify(b.sleep) &&
  (a.sleepRemainingMs === null) === (b.sleepRemainingMs === null) &&
  // A shake gave it more.
  (b.sleepRemainingMs ?? 0) <= (a.sleepRemainingMs ?? 0);

/** What to draw at `next`, when `drawn` is on the screen and `last` was the state before. */
export function drawnNext(drawn: ControllerState | null, last: ControllerState | null, next: ControllerState | null): ControllerState | null {
  if (!drawn || !last || !next || !next.playing || !same(last, next)) return next;
  const step = next.bookMs - last.bookMs;
  if (step < 0 || step > JUMP_MS * Math.max(1, next.speed)) return next;
  if (next.bookMs - drawn.bookMs >= STEP_MS) return next;
  if ((drawn.sleepRemainingMs ?? 0) - (next.sleepRemainingMs ?? 0) >= STEP_MS) return next;
  return drawn;
}

let drawn: ControllerState | null = null;
let last: ControllerState | null = null;
export const drawnState: Readable<ControllerState | null> = derived(
  [controllerState, eInk],
  ([$now, $ink], set) => {
    drawn = $ink ? drawnNext(drawn, last, $now) : $now;
    last = $now;
    set(drawn);
  },
  null as ControllerState | null,
);

/** `1h 4m`, as no second is shown that isn't true any more. */
export function wholeMinutes(ms: number): string {
  const all = Math.floor(Math.max(0, ms) / 60_000);
  if (all < 1) return '<1m';
  return all < 60 ? `${all}m` : `${Math.floor(all / 60)}h ${all % 60}m`;
}
/** For a time that goes on by itself. */
export const clockText: Readable<(ms: number) => string> = derived(eInk, (ink) => (ink ? wholeMinutes : formatClock));
/** `−4m` is left; "less than" needs no sign. */
export const timeLeft = (text: string): string => (text.startsWith('<') ? text : `−${text}`);
