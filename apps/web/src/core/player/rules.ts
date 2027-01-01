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

/**
 * Sleep timer options: a minute countdown, the end of the current chapter, or off. `chapter`: the end of that one, by its
 * index, as long as the book hasn't gone past it.
 */
export type SleepTimer = { kind: 'minutes'; minutes: number } | { kind: 'endOfChapter'; chapter?: number } | null;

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

/** So late a timer of minutes may end, for the sentence that is spoken then. */
const MOST_TO_LAST_WORDS_MS = 20_000;
/** A sentence that has only just begun when the timer ends isn't worth waiting for. */
const JUST_BEGUN_MS = 700;

/** How much more of the sound a timer lets through that would end at `offsetMs`, in the middle of a sentence. */
export function untilSentenceEnd(offsetMs: number, startMs: number, nextMs: number | null): number {
  if (nextMs === null || offsetMs - startMs < JUST_BEGUN_MS || nextMs - offsetMs > MOST_TO_LAST_WORDS_MS) return 0;
  return nextMs - offsetMs;
}

/** In its last minute a timer of minutes looks for the end of the scene, and may end so much later for it. `SleepTimer.kt` has the same rules. */
export const SCENE_LOOK_MS = 60_000;
export const MOST_TO_SCENE_MS = 10 * 60_000;
/** Away for so long, a listener starts at the beginning of the scene. */
export const TO_SCENE_FROM_MS = 3 * DAY_MS;
/** Of a scene that has only just begun, the end of the one before says more. So near its end it is over. */
const SCENE_BEGUN_MS = 30_000;
const SCENE_OVER_MS = 3_000;

/** Where the scene ends that a timer should wait for. `scenes`: where they begin. `leftMs`: the sound until the timer ends. */
export const sceneEnd = (scenes: readonly number[], bookMs: number, leftMs: number): number | null =>
  scenes.find((s) => s > bookMs && s <= bookMs + leftMs + MOST_TO_SCENE_MS) ?? null;

/** Where the scene begins that was heard last; null when it is no help, or too far back. */
export function sceneStart(scenes: readonly number[], bookMs: number): number | null {
  const start = scenes.filter((s) => s <= bookMs).at(-1);
  if (start === undefined || bookMs - start < SCENE_BEGUN_MS || bookMs - start > MOST_TO_SCENE_MS) return null;
  return scenes.some((s) => s > bookMs && s - bookMs < SCENE_OVER_MS) ? null : start;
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