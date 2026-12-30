/**
 * An MP3 that doesn't say how long it is, and whose bit rate changes. Every player takes its first bit rate for that of
 * the whole file: its times are then shares of the file's bytes, and no times of the sound. This says which time is
 * where, so that a number means the same words on every device. Android's `Uneven.kt` has the same rules, and both are
 * tested with `uneven.json`.
 */
export interface Uneven {
  durationMs: number;
  /** What a player takes for its length that goes by the first bit rate. */
  guessMs: number;
  /** Which share of its bytes is over after each of the equal steps of its length; without the start and the end. */
  at: number[];
}

/** Which share of the file's bytes comes before a place, 0 to 1. */
export function shareAt(u: Uneven, placeMs: number): number {
  const marks = [0, ...u.at, 1];
  const step = Math.min(Math.max(0, placeMs / u.durationMs), 1) * (marks.length - 1);
  const i = Math.min(Math.floor(step), marks.length - 2);
  return marks[i]! + (marks[i + 1]! - marks[i]!) * (step - i);
}

/** The place where this share of the file's bytes is over: `shareAt` the other way round. */
export function placeAt(u: Uneven, share: number): number {
  const marks = [0, ...u.at, 1];
  const to = Math.min(Math.max(0, share), 1);
  const i = Math.max(0, marks.findIndex((m, k) => k > 0 && m >= to) - 1);
  const width = marks[i + 1]! - marks[i]!;
  return ((i + (width > 0 ? (to - marks[i]!) / width : 0)) / (marks.length - 1)) * u.durationMs;
}

/** What another device or an older Bard stored may be anything. */
export function isUneven(u: unknown): u is Uneven {
  const { durationMs, guessMs, at } = (u ?? {}) as Partial<Uneven>;
  const isLength = (n: unknown): boolean => typeof n === 'number' && Number.isFinite(n) && n > 0;
  return isLength(durationMs) && isLength(guessMs) && Array.isArray(at) && at.every((n, i) => typeof n === 'number' && n >= 0 && n <= 1 && (i === 0 || n >= (at[i - 1] as number)));
}
