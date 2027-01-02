import { describe, expect, it } from 'vitest';
import { bookMsAtTime, catchUp, createClock, middleOf, spotAt } from '../../../src/core/link/step';

const PARTS = [
  { fileId: 'a', durationMs: 1000 },
  { fileId: 'b', durationMs: 5000 },
];

describe('two players in step', () => {
  it('tells the other clock by its quickest answer', () => {
    const clock = createClock();
    expect(clock.aheadMs()).toBeNull();
    clock.heard(0, 200, 5_180); // it came back late
    clock.heard(1_000, 1_004, 6_002);
    clock.heard(2_000, 2_090, 7_080);
    expect(clock.aheadMs()).toBe(5_000);
  });

  it('counts a place through the files, and on while it sounds', () => {
    const said = { v: 1, file: 'b', ms: 500, rate: 2, at: 100, sounds: true };
    expect(bookMsAtTime(said, 200, PARTS)).toBe(1_700);
    expect(bookMsAtTime({ ...said, sounds: false }, 200, PARTS)).toBe(1_500);
    expect(bookMsAtTime({ ...said, file: 'x' }, 200, PARTS)).toBeNull();
    expect(spotAt(1_700, PARTS)).toEqual({ file: 'b', ms: 700 });
    expect(spotAt(9_000, PARTS)).toBeNull();
  });

  it('makes good what one hears, and no more than one can stand', () => {
    expect(catchUp(30)).toBeNull();
    for (const apart of [36, -100, 250, 690, -690]) {
      const { pace, forMs } = catchUp(apart)!;
      expect(Math.abs(pace - 1)).toBeLessThanOrEqual(0.0501);
      expect((pace - 1) * forMs).toBeCloseTo(apart);
    }
    expect(middleOf([5, 900, 7])).toBe(7);
  });
});
