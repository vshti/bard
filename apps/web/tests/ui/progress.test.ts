/**
 * Plan 1.3 Task 3: progress maths (pure logic, no DOM).
 */
import { describe, expect, it } from 'vitest';
import { bookFraction, chapterTicks, bookMsAt, chapterBounds } from '../../src/ui/progress';

describe('bookFraction', () => {
  it('clamps and handles zero length', () => {
    expect(bookFraction(500, 1000)).toBe(0.5);
    expect(bookFraction(0, 1000)).toBe(0);
    expect(bookFraction(1000, 1000)).toBe(1);
    expect(bookFraction(-100, 1000)).toBe(0); // clamped low
    expect(bookFraction(2000, 1000)).toBe(1); // clamped high
    expect(bookFraction(500, 0)).toBe(0); // zero length → 0
    expect(bookFraction(500, -1)).toBe(0); // negative length → 0
  });
});

describe('chapterTicks', () => {
  it('of 4 equal chapters is [0.25, 0.5, 0.75]', () => {
    const chapters = [
      { startMs: 0 },
      { startMs: 250 },
      { startMs: 500 },
      { startMs: 750 },
    ];
    expect(chapterTicks(chapters, 1000)).toEqual([0.25, 0.5, 0.75]);
  });

  it('excludes the first chapter (always at 0)', () => {
    const chapters = [
      { startMs: 0 },
      { startMs: 300 },
      { startMs: 600 },
    ];
    expect(chapterTicks(chapters, 1000)).toEqual([0.3, 0.6]);
  });

  it('returns empty for fewer than 2 chapters', () => {
    expect(chapterTicks([], 1000)).toEqual([]);
    expect(chapterTicks([{ startMs: 0 }], 1000)).toEqual([]);
  });

  it('filters ticks outside (0,1) and sorts', () => {
    // Chapter at exactly 0 is excluded; chapter beyond totalMs is excluded.
    const chapters = [
      { startMs: 0 },
      { startMs: 500 },
      { startMs: 1200 }, // beyond totalMs=1000 → excluded
    ];
    expect(chapterTicks(chapters, 1000)).toEqual([0.5]);
  });

  it('returns empty when totalMs <= 0', () => {
    const chapters = [{ startMs: 0 }, { startMs: 250 }];
    expect(chapterTicks(chapters, 0)).toEqual([]);
    expect(chapterTicks(chapters, -1)).toEqual([]);
  });
});

describe('bookMsAt', () => {
  it('bookMsAt(0.5, 1000) is 500 and clamps outside 0..1', () => {
    expect(bookMsAt(0.5, 1000)).toBe(500);
    expect(bookMsAt(-0.5, 1000)).toBe(0); // clamped low
    expect(bookMsAt(1.5, 1000)).toBe(1000); // clamped high
    expect(bookMsAt(0, 1000)).toBe(0);
    expect(bookMsAt(1, 1000)).toBe(1000);
  });

  it('rounds to whole ms', () => {
    expect(bookMsAt(0.333, 999)).toBe(333); // 0.333 * 999 = 332.667 → 333
    expect(bookMsAt(1 / 3, 1000)).toBe(333); // 333.333 → 333
  });

  it('returns 0 when totalMs <= 0', () => {
    expect(bookMsAt(0.5, 0)).toBe(0);
    expect(bookMsAt(0.5, -100)).toBe(0);
  });
});

describe('chapterBounds', () => {
  const chapters = [
    { startMs: 0 },
    { startMs: 300 },
    { startMs: 700 },
  ];

  it('returns correct bounds for the first chapter', () => {
    expect(chapterBounds(chapters, 0, 1000)).toEqual({ startMs: 0, endMs: 300 });
  });

  it('returns correct bounds for a middle chapter', () => {
    expect(chapterBounds(chapters, 1, 1000)).toEqual({ startMs: 300, endMs: 700 });
  });

  it('last chapter ends at totalMs', () => {
    expect(chapterBounds(chapters, 2, 1000)).toEqual({ startMs: 700, endMs: 1000 });
  });

  it('out-of-range index clamps to last chapter', () => {
    expect(chapterBounds(chapters, 99, 1000)).toEqual({ startMs: 700, endMs: 1000 });
  });

  it('handles empty chapters array', () => {
    expect(chapterBounds([], 0, 1000)).toEqual({ startMs: 0, endMs: 0 });
  });
});