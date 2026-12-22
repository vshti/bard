// @vitest-environment jsdom
/** Plan 1.7 Task 2: how far open the player is, whoever moves it. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlayerLayer, glide, sceneOpacity, settleMs, type PlayerLayer } from '../../src/ui/playerLayer';

let navigate: ReturnType<typeof vi.fn<(target: 'open' | 'closed') => void>>;
let reduced: boolean;
let layer: PlayerLayer;
const phase = () => get(layer.phase);
const progress = () => get(layer.progress);

function opened(): void {
  layer.routeChanged(true, true);
}

beforeEach(() => {
  vi.useFakeTimers();
  navigate = vi.fn();
  reduced = false;
  layer = createPlayerLayer({ navigate, reducedMotion: () => reduced });
});
afterEach(() => vi.useRealTimers());

it('settles in 150 ms, and up to 300 more for the way left', () => {
  expect(settleMs(1)).toBe(450);
  expect(settleMs(0.5)).toBe(300);
  expect(settleMs(0)).toBe(150);
});

describe('the address changes', () => {
  it('opens in settleMs(1), without navigating', () => {
    expect([phase(), progress()]).toEqual(['closed', 0]);
    layer.routeChanged(true);
    expect(phase()).toBe('settling');
    vi.advanceTimersByTime(settleMs(1) - 1);
    expect(phase()).toBe('settling');
    vi.advanceTimersByTime(1);
    expect([phase(), progress()]).toEqual(['open', 1]);
    vi.runAllTimers();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('moves a little every frame, always forwards', () => {
    const seen: number[] = [];
    layer.progress.subscribe((p) => seen.push(p));
    layer.routeChanged(true);
    vi.advanceTimersByTime(450);
    expect(seen.length).toBeGreaterThan(20);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
  });

  it.each([['instant', true, false], ['reduced motion', false, true]])('%s: at once, both ways', (_, instant, reduce) => {
    reduced = reduce;
    layer.routeChanged(true, instant);
    expect([phase(), progress()]).toEqual(['open', 1]);
    layer.routeChanged(false, instant);
    expect([phase(), progress()]).toEqual(['closed', 0]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('back 60 ms into opening ends closed', () => {
    layer.routeChanged(true);
    vi.advanceTimersByTime(60);
    const reached = progress();
    expect(reached).toBeGreaterThan(0);
    layer.routeChanged(false);
    expect(progress()).toBe(reached); // turns round where it is
    vi.runAllTimers();
    expect([phase(), progress()]).toEqual(['closed', 0]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('the same address again leaves the movement alone', () => {
    layer.routeChanged(true);
    vi.advanceTimersByTime(300);
    layer.routeChanged(true);
    vi.advanceTimersByTime(150);
    expect(phase()).toBe('open');
  });

  it('an instant change ends a movement', () => {
    layer.routeChanged(true);
    vi.advanceTimersByTime(100);
    layer.routeChanged(true, true);
    expect([phase(), progress()]).toEqual(['open', 1]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gets there without frames: a hidden tab has none', () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    layer.routeChanged(true);
    vi.advanceTimersByTime(450);
    vi.unstubAllGlobals();
    expect([phase(), progress()]).toEqual(['open', 1]);
  });

  it('still moves when building the player takes longer than the movement', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn));
    layer.routeChanged(true);
    const clock = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => clock() + 500); // blocked for 500 ms
    vi.advanceTimersByTime(450); // the overdue timer comes before the first frame
    expect(phase()).toBe('settling');
    frames.shift()!(0);
    expect(phase()).toBe('settling');
    expect(progress()).toBeGreaterThan(0);
    expect(progress()).toBeLessThan(0.5);
    // And if no more frames come, it still ends.
    vi.advanceTimersByTime(1000);
    expect([phase(), progress()]).toEqual(['open', 1]);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('gets there when a hidden tab has no frames and late timers', () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    layer.routeChanged(true);
    const clock = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => clock() + 550);
    vi.advanceTimersByTime(1000);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect([phase(), progress()]).toEqual(['open', 1]);
  });
});

describe('a drag', () => {
  it('released to close: navigates once, after settling', () => {
    opened();
    layer.grab();
    expect(phase()).toBe('dragging');
    layer.drag(0.6);
    expect(progress()).toBe(0.6);
    layer.release('closed');
    expect(phase()).toBe('settling');
    vi.advanceTimersByTime(settleMs(0.6) - 1);
    expect(navigate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect([phase(), progress()]).toEqual(['closed', 0]);
    expect(navigate.mock.calls).toEqual([['closed']]);
    layer.routeChanged(false);
    vi.runAllTimers();
    expect([phase(), progress()]).toEqual(['closed', 0]);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it('released to open from the small player navigates there', () => {
    layer.grab();
    layer.drag(0.4);
    layer.release('open');
    vi.runAllTimers();
    expect(phase()).toBe('open');
    expect(navigate.mock.calls).toEqual([['open']]);
  });

  it('that springs back does not navigate', () => {
    opened();
    layer.grab();
    layer.drag(0.9);
    layer.release('open');
    vi.runAllTimers();
    expect(phase()).toBe('open');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('stays between closed and open', () => {
    layer.grab();
    layer.drag(1.4);
    expect(progress()).toBe(1);
    layer.drag(-0.2);
    expect(progress()).toBe(0);
  });

  it('that catches a movement keeps its place, and the navigation it was to make is off', () => {
    opened();
    layer.grab();
    layer.drag(0.6);
    layer.release('closed');
    vi.advanceTimersByTime(100);
    const reached = progress();
    layer.grab();
    vi.advanceTimersByTime(1000);
    expect([phase(), progress()]).toEqual(['dragging', reached]);
    expect(navigate).not.toHaveBeenCalled();
    layer.release('open');
    vi.runAllTimers();
    expect(phase()).toBe('open');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('is over when the address changes: it settles there, and the later release does nothing', () => {
    opened();
    layer.grab();
    layer.drag(0.8);
    layer.routeChanged(false);
    expect(phase()).toBe('settling');
    layer.drag(1);
    layer.release('open');
    vi.runAllTimers();
    layer.release('open');
    vi.runAllTimers();
    expect([phase(), progress()]).toEqual(['closed', 0]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([['open', true, 1], ['closed', false, 0]] as const)('cancelled, it goes back to %s, where it came from', (side, address, p) => {
    layer.routeChanged(address, true);
    layer.grab();
    layer.drag(0.5);
    layer.cancel();
    expect(phase()).toBe('settling');
    vi.runAllTimers();
    expect([phase(), progress()]).toEqual([side, p]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([['open', false], ['closed', true]] as const)('caught on its way to %s and cancelled, it goes on there, and navigates once', (to, address) => {
    layer.routeChanged(address, true);
    layer.grab();
    layer.drag(0.5);
    layer.release(to);
    vi.advanceTimersByTime(50);
    layer.grab();
    layer.cancel();
    vi.runAllTimers();
    expect(phase()).toBe(to);
    expect(navigate.mock.calls).toEqual([[to]]);
  });

  it('caught, and then the address changes: that wins over where it was going', () => {
    layer.grab();
    layer.drag(0.5);
    layer.release('open');
    vi.advanceTimersByTime(50);
    layer.grab();
    layer.routeChanged(false); // to another screen
    layer.cancel();
    vi.runAllTimers();
    expect([phase(), progress()]).toEqual(['closed', 0]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('cancelled at once (a resize), a drag or a movement ends where the address is', () => {
    opened();
    layer.grab();
    layer.drag(0.5);
    layer.cancel(true);
    expect([phase(), progress()]).toEqual(['open', 1]);
    layer.grab();
    layer.drag(0.5);
    layer.release('closed'); // on its way, and the address has not changed yet
    vi.advanceTimersByTime(50);
    layer.cancel(true);
    expect([phase(), progress()]).toEqual(['open', 1]);
    layer.routeChanged(false);
    vi.advanceTimersByTime(50);
    layer.cancel(true);
    expect([phase(), progress()]).toEqual(['closed', 0]);
    expect(vi.getTimerCount()).toBe(0);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('cancel leaves a resting player and, unless at once, a movement alone', () => {
    layer.cancel(true);
    expect(phase()).toBe('closed');
    layer.routeChanged(true);
    vi.advanceTimersByTime(100);
    const reached = progress();
    layer.cancel();
    expect(progress()).toBe(reached);
    vi.runAllTimers();
    expect(phase()).toBe('open');
  });

  it('drag and release without grab do nothing', () => {
    layer.drag(0.5);
    layer.release('open');
    vi.runAllTimers();
    expect([phase(), progress()]).toEqual(['closed', 0]);
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('the look at a point of the way', () => {
  const rect = (x: number, y: number, width: number, height: number) =>
    ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height }) as DOMRect;
  /** `translate(Xpx, Ypx) scale(S)` about the centre, applied to `r`. */
  function moved(r: DOMRect, transform: string): { cx: number; cy: number; width: number } {
    const [x, y, s] = transform.match(/-?\d+(\.\d+)?(e-?\d+)?/g)!.map(Number) as [number, number, number];
    return { cx: r.x + r.width / 2 + x, cy: r.y + r.height / 2 + y, width: r.width * s };
  }
  const big = rect(43, 150, 304, 304);
  const small = rect(24, 726, 44, 44);

  it('the cover lies on the small one at 0, half-way at 0.5, and in its own place at 1', () => {
    expect(glide(big, small, 1)).toBe('none');
    const at0 = moved(big, glide(big, small, 0));
    expect(at0.cx).toBeCloseTo(46);
    expect(at0.cy).toBeCloseTo(748);
    expect(at0.width).toBeCloseTo(44);
    const half = moved(big, glide(big, small, 0.5));
    expect(half.cx).toBeCloseTo((46 + 195) / 2);
    expect(half.width).toBeCloseTo((44 + 304) / 2);
  });

  it('the scene is solid from 30 % of the way', () => {
    expect([0, 0.15, 0.3, 1].map(sceneOpacity)).toEqual([0, 0.5, 1, 1]);
  });
});
