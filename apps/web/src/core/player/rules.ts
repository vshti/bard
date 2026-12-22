/**
 * Pure playback rules (plan Task 13).
 *
 * These are the deterministic pieces of player behaviour, kept free of
 * any player or storage dependency so they can be unit-tested in isolation:
 *
 * - auto-rewind after a pause (Global Constraints line 52),
 * - previous-chapter navigation,
 * - the sleep-timer shape,
 * - re-exports of the settings shape (defined once in `sync/settingsStore`).
 */
import type { Settings } from '../sync/settingsStore';

/** Single source of truth: the settings document shape (A14 adds `libraryRootId?`). */
export type { Settings };
export { DEFAULT_SETTINGS } from '../sync/settingsStore';

/** Sleep timer options: a minute countdown, the end of the current chapter, or off. */
export type SleepTimer = { kind: 'minutes'; minutes: number } | { kind: 'endOfChapter' } | null;

/**
 * How far to rewind when resuming after a pause (Global Constraints):
 * 10 s after a pause of at least an hour, 2 s after at least a minute,
 * otherwise 0.
 */
export function rewindAmountMs(pausedMs: number): number {
  if (pausedMs >= 3_600_000) return 10_000;
  if (pausedMs >= 60_000) return 2_000;
  return 0;
}

/**
 * Target for "previous chapter" navigation: if more than 3 s have elapsed
 * in the current chapter, restart it; otherwise jump to the previous
 * chapter's start (or the beginning of the book when there is none).
 */
export function previousChapterTarget(
  bookMs: number,
  chapterStartMs: number,
  prevChapterStartMs: number | null,
): number {
  if (bookMs - chapterStartMs > 3_000) return chapterStartMs;
  return prevChapterStartMs ?? 0;
}