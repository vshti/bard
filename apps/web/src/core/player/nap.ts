/** Plan 6.2, "Fell asleep?": where the sleep timer was set, and where somebody last did anything, once it has run out. */
import type { FilePlace } from '../sync/place';

export interface Nap {
  bookId: string;
  /** Where the timer was set. */
  set: FilePlace;
  /** Where the device was last touched. */
  touched: FilePlace;
  /** Where the timer stopped the book. */
  stopped: FilePlace;
}

/** Places nearer to one another than this are one. */
const APART_MS = 60_000;
/** So far from where the timer stopped, the listener has gone their own way. An auto-rewind stays within it. */
const BEFORE_MS = 20_000;
const AFTER_MS = 10 * 60_000;

export interface NapWay {
  what: 'set' | 'touched';
  place: FilePlace;
  ms: number;
}

/** Where to go back to, the earliest first; empty when nothing worth it was missed. `msOf`: a place as a time in the book. */
export function waysBack(nap: Nap, msOf: (place: FilePlace) => number): NapWay[] {
  const stopped = msOf(nap.stopped);
  const set = { what: 'set' as const, place: nap.set, ms: msOf(nap.set) };
  const touched = { what: 'touched' as const, place: nap.touched, ms: msOf(nap.touched) };
  const ways = Math.abs(touched.ms - set.ms) < APART_MS ? [set] : [set, touched].sort((a, b) => a.ms - b.ms);
  return ways.filter((w) => stopped - w.ms >= APART_MS);
}

/** Whether the book is still about where the timer stopped it. */
export function isStillThere(stoppedMs: number, nowMs: number): boolean {
  return nowMs >= stoppedMs - BEFORE_MS && nowMs <= stoppedMs + AFTER_MS;
}
