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

const DAY_MS = 24 * 3_600_000;

/**
 * How far to rewind when resuming after a pause: the longer it was, the more
 * of the story is gone. Under a minute, nothing. `rewindMs` in `Playback.kt`
 * has the same steps.
 */
export function rewindAmountMs(pausedMs: number): number {
  if (pausedMs >= 7 * DAY_MS) return 60_000;
  if (pausedMs >= 3 * DAY_MS) return 30_000;
  if (pausedMs >= DAY_MS) return 20_000;
  if (pausedMs >= 3_600_000) return 10_000;
  if (pausedMs >= 60_000) return 2_000;
  return 0;
}

/** After more than a short pause a rewind goes on to the start of the sentence, if that is no further than this. */
const TO_SENTENCE_FROM_MS = 10_000;
const MOST_TO_SENTENCE_MS = 60_000;

/** Where a rewind of `rewindMs` to `offsetMs` ends in a book that says where its sentences start. */
export function toSentence(rewindMs: number, offsetMs: number, startMs: number | undefined): number {
  const isNear = startMs !== undefined && startMs <= offsetMs && offsetMs - startMs <= MOST_TO_SENTENCE_MS;
  return isNear && rewindMs >= TO_SENTENCE_FROM_MS ? startMs : offsetMs;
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