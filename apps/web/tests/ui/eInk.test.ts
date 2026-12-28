// @vitest-environment jsdom
/** Plan 4b: the e-ink mode: when it is on, what it stores, and what of the playing time it draws. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import type { ControllerState } from '../../src/core/player/controller';
import { drawnNext, wholeMinutes } from '../../src/ui/stores/drawnState';

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = '';
  vi.resetModules();
});
const fresh = () => import('../../src/ui/stores/eInk');

describe('the mode', () => {
  it('is off, and follows the choice, which is kept', async () => {
    const a = await fresh();
    expect(a.isEInk()).toBe(false);
    expect(document.documentElement).not.toHaveClass('e-ink');
    a.setEInk(true);
    expect(document.documentElement).toHaveClass('e-ink');
    vi.resetModules();
    const b = await fresh();
    expect(get(b.eInk)).toBe(true);
    b.setEInk(false);
    expect(document.documentElement).not.toHaveClass('e-ink');
  });

  it('is white on black outside of books by choice, which is kept, and only while it is on', async () => {
    const a = await fresh();
    a.setAppInkNight(true);
    expect(document.documentElement).not.toHaveClass('ink-night');
    expect(get(a.appDark)).toBe(true);
    a.setEInk(true);
    expect(document.documentElement).toHaveClass('e-ink', 'ink-night');
    a.setAppInkNight(false);
    expect(document.documentElement).not.toHaveClass('ink-night');
    expect(get(a.appDark)).toBe(false);
    a.setAppInkNight(true);
    vi.resetModules();
    expect(get((await fresh()).appInkNight)).toBe(true);
  });

  it('comes on by itself on a Boox, once, and says so', async () => {
    const a = await fresh();
    a.meetDevice('Google');
    expect(a.isEInk()).toBe(false);
    a.meetDevice('ONYX');
    expect(a.isEInk()).toBe(true);
    expect(get(a.eInkNews)).toBe(true);
    a.setEInk(false);
    expect(get(a.eInkNews)).toBe(false);
    vi.resetModules();
    const b = await fresh();
    b.meetDevice('Onyx');
    expect(b.isEInk()).toBe(false);
  });

  it('volume buttons turn pages with it, until that is chosen', async () => {
    const a = await fresh();
    expect(get(a.volumeTurns)).toBe(false);
    a.setEInk(true);
    expect(get(a.volumeTurns)).toBe(true);
    a.setVolumeTurns(false);
    expect(get(a.volumeTurns)).toBe(false);
  });

  it('nothing moves', async () => {
    const { reducedMotion } = await import('../../src/ui/motion');
    const { setEInk } = await fresh();
    expect(reducedMotion()).toBe(false);
    setEInk(true);
    expect(reducedMotion()).toBe(true);
  });

  it('clears at chapters, or after so many pages', async () => {
    const { clearDue, clearEvery } = await fresh();
    expect(get(clearEvery)).toBe('chapter');
    expect([clearDue('chapter', 40, false), clearDue('chapter', 1, true)]).toEqual([false, true]);
    expect([clearDue('5', 4, true), clearDue('5', 5, false), clearDue('never', 99, true)]).toEqual([false, true, false]);
  });
});

describe('the time that is drawn', () => {
  const at = (bookMs: number, more: Partial<ControllerState> = {}): ControllerState =>
    ({ bookId: 'a', playing: true, chapterIndex: 0, bookMs, totalMs: 9e6, speed: 1, sleep: null, sleepRemainingMs: null, ...more }) as ControllerState;
  /** The places drawn, for states that come one after another. */
  const run = (...states: Array<ControllerState | null>) => {
    let drawn: ControllerState | null = null;
    let last: ControllerState | null = null;
    return states.map((s) => {
      drawn = drawnNext(drawn, last, s, 1000);
      last = s;
      return drawn?.bookMs ?? null;
    });
  };

  it('moves on once a minute while it plays', () => {
    const seen = run(...Array.from({ length: 130 }, (_, s) => at(s * 1000)));
    expect([...new Set(seen)]).toEqual([0, 60_000, 120_000]);
  });
  it('is right at once after a pause, a jump, a new chapter or another book', () => {
    expect(run(at(0), at(1000), at(1500, { playing: false }))).toEqual([0, 0, 1500]);
    expect(run(at(0), at(1000), at(31_000), at(32_000), at(20_000))).toEqual([0, 0, 31_000, 31_000, 20_000]);
    expect(run(at(0), at(1000), at(2000, { chapterIndex: 1 }))).toEqual([0, 0, 2000]);
    expect(run(at(0), at(1000), at(1000, { bookId: 'b' }), null)).toEqual([0, 0, 1000, null]);
  });
  it('a step at three times the speed is no jump', () => {
    expect(run(at(0, { speed: 3.5 }), at(3500, { speed: 3.5 }), at(7000, { speed: 3.5 }))).toEqual([0, 0, 0]);
  });
  it('the shortest skip shows at once, at any speed', () => {
    expect(run(at(0), at(1000), at(6000))).toEqual([0, 0, 6000]);
    expect(run(at(0, { speed: 3 }), at(3000, { speed: 3 }), at(18_000, { speed: 3 }))).toEqual([0, 0, 18_000]);
  });
  it('a sleep timer that got more time shows it', () => {
    expect(run(at(0, { sleepRemainingMs: 9000 }), at(1000, { sleepRemainingMs: 8000 }), at(2000, { sleepRemainingMs: 60_000 }))).toEqual([0, 0, 2000]);
  });
  it('in whole minutes', () => {
    expect([0, 59_999, 60_000, 3_840_000].map(wholeMinutes)).toEqual(['<1m', '<1m', '1m', '1h 4m']);
  });
});
