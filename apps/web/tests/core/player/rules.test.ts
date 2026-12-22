/**
 * Pure playback rules (plan Task 13, step 1).
 *
 * Global Constraints: auto-rewind is 2 s after a pause of at least a
 * minute, 10 s after a pause of at least an hour, and 0 otherwise.
 * Previous-chapter navigation restarts the chapter when more than 3 s
 * have elapsed, otherwise it jumps to the previous chapter (or 0).
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  previousChapterTarget,
  rewindAmountMs,
  type Settings,
  type SleepTimer,
} from '../../../src/core/player/rules';

describe('rewindAmountMs', () => {
  it('returns 0 below a minute', () => {
    expect(rewindAmountMs(0)).toBe(0);
    expect(rewindAmountMs(30_000)).toBe(0);
    expect(rewindAmountMs(59_999)).toBe(0);
  });

  it('returns 2 000 ms from one minute up to an hour', () => {
    expect(rewindAmountMs(60_000)).toBe(2_000);
    expect(rewindAmountMs(30 * 60_000)).toBe(2_000);
    expect(rewindAmountMs(3_599_999)).toBe(2_000);
  });

  it('returns 10 000 ms from one hour up', () => {
    expect(rewindAmountMs(3_600_000)).toBe(10_000);
    expect(rewindAmountMs(24 * 3_600_000)).toBe(10_000);
  });

  it('treats non-positive pauses as 0', () => {
    expect(rewindAmountMs(-1)).toBe(0);
  });
});

describe('previousChapterTarget', () => {
  it('returns the chapter start when more than 3 s into the chapter', () => {
    // 40 000 - 30 000 = 10 000 > 3 000 → restart chapter 2.
    expect(previousChapterTarget(40_000, 30_000, 0)).toBe(30_000);
    // Exactly 3 001 ms in → still the current chapter's start.
    expect(previousChapterTarget(33_001, 30_000, 0)).toBe(30_000);
  });

  it('returns the previous chapter start when 3 s or less in', () => {
    // 31 000 - 30 000 = 1 000 ≤ 3 000 → back to chapter 1.
    expect(previousChapterTarget(31_000, 30_000, 0)).toBe(0);
    // Exactly 3 000 ms in → previous chapter (the boundary is not ">").
    expect(previousChapterTarget(33_000, 30_000, 0)).toBe(0);
  });

  it('returns 0 when there is no previous chapter', () => {
    // 2 000 ms into chapter 0, no previous chapter → beginning of the book.
    expect(previousChapterTarget(2_000, 0, null)).toBe(0);
    // Even deep into chapter 0 the chapter start (0) wins.
    expect(previousChapterTarget(10_000, 0, null)).toBe(0);
  });
});

describe('DEFAULT_SETTINGS', () => {
  it('matches the plan defaults (15 s back / 30 s forward, options off)', () => {
    const settings: Settings = { ...DEFAULT_SETTINGS };
    expect(settings.schemaVersion).toBe(1);
    expect(settings.skipBackMs).toBe(15_000);
    expect(settings.skipForwardMs).toBe(30_000);
    expect(settings.autoDeleteFinished).toBe(false);
    expect(settings.skipSilence).toBe(false);
    expect(settings.volumeBoost).toBe(false);
  });

  it('leaves libraryRootId unset by default (A14)', () => {
    expect(DEFAULT_SETTINGS.libraryRootId).toBeUndefined();
  });
});

describe('SleepTimer', () => {
  it('accepts the three shapes from the plan', () => {
    const timers: SleepTimer[] = [
      { kind: 'minutes', minutes: 30 },
      { kind: 'endOfChapter' },
      null,
    ];
    expect(timers).toHaveLength(3);
  });
});