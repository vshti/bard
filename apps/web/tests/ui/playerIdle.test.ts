/**
 * Plan 1.3 Task 6: controls visibility (auto-hide).
 *
 * The idle tracker shows the player's chrome on activity, hides it after a
 * quiet timeout, and never hides while any hold ('menu', 'drag', 'focus') is
 * active. `controlsShown` combines the stored mode with the idle state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

// The module under test does not exist yet — this whole file must fail first.
import { controlsShown, createIdleTracker, type ControlsMode } from '../../src/ui/playerIdle';

describe('createIdleTracker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('activity shows and the timeout hides', () => {
    const idle = createIdleTracker({ timeoutMs: 2500, initiallyVisible: true });
    expect(get(idle.visible)).toBe(true);

    // Hide after the timeout with no activity.
    vi.advanceTimersByTime(2500);
    expect(get(idle.visible)).toBe(false);

    // Activity shows again and re-arms the timer.
    idle.activity();
    expect(get(idle.visible)).toBe(true);
    vi.advanceTimersByTime(2499);
    expect(get(idle.visible)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(get(idle.visible)).toBe(false);

    // Activity during the quiet period re-arms from now.
    idle.activity();
    vi.advanceTimersByTime(2000);
    idle.activity();
    vi.advanceTimersByTime(2499);
    expect(get(idle.visible)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(get(idle.visible)).toBe(false);

    idle.dispose();
  });

  it('a hold prevents hiding until released, then the timer re-arms', () => {
    const idle = createIdleTracker({ timeoutMs: 4000, initiallyVisible: true });

    // The classic case: a drag with the menu open — activity shows, but the
    // hold keeps it visible past the timeout.
    idle.hold('drag');
    idle.activity();
    expect(get(idle.visible)).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(get(idle.visible)).toBe(true);

    // Releasing the last hold re-arms: hide after one full timeout.
    idle.release('drag');
    expect(get(idle.visible)).toBe(true);
    vi.advanceTimersByTime(4000);
    expect(get(idle.visible)).toBe(false);

    idle.dispose();
  });

  it('two holds need two releases', () => {
    const idle = createIdleTracker({ timeoutMs: 2500, initiallyVisible: true });
    idle.hold('menu');
    idle.hold('focus');

    // One release is not enough — the other hold still blocks hiding.
    idle.release('menu');
    vi.advanceTimersByTime(10_000);
    expect(get(idle.visible)).toBe(true);

    // Releasing the last one re-arms the timer.
    idle.release('focus');
    vi.advanceTimersByTime(2499);
    expect(get(idle.visible)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(get(idle.visible)).toBe(false);

    idle.dispose();
  });

  it('dispose stops further hiding and activity', () => {
    const idle = createIdleTracker({ timeoutMs: 2500, initiallyVisible: true });
    idle.dispose();
    vi.advanceTimersByTime(10_000);
    expect(get(idle.visible)).toBe(true);
    idle.activity();
    vi.advanceTimersByTime(10_000);
    expect(get(idle.visible)).toBe(true);
  });

  it('starts hidden when initiallyVisible is false (phone resting view)', () => {
    const idle = createIdleTracker({ timeoutMs: 4000, initiallyVisible: false });
    expect(get(idle.visible)).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(get(idle.visible)).toBe(false);
    idle.activity();
    expect(get(idle.visible)).toBe(true);
    idle.dispose();
  });

  it('uses the injected timers when given', () => {
    const set = vi.fn(() => 1 as unknown as ReturnType<typeof setTimeout>);
    const clear = vi.fn();
    const idle = createIdleTracker({
      timeoutMs: 2500,
      initiallyVisible: true,
      setTimer: set,
      clearTimer: clear,
    });

    idle.activity(); // shows and re-arms: the pending timer is cleared, one new schedule
    expect(set).toHaveBeenCalledTimes(2); // once at creation, once on activity
    expect(clear).toHaveBeenCalledTimes(1);

    idle.dispose(); // clears the pending timer
    expect(clear).toHaveBeenCalledWith(1);
  });
});

describe('controlsShown', () => {
  it('pin is always true, hide always false, auto follows idle', () => {
    const cases: Array<[ControlsMode, boolean, boolean]> = [
      ['pin', true, true],
      ['pin', false, true],
      ['auto', true, true],
      ['auto', false, false],
      ['hide', true, false],
      ['hide', false, false],
    ];
    for (const [mode, idleVisible, expected] of cases) {
      expect(controlsShown(mode, idleVisible)).toBe(expected);
    }
  });
});