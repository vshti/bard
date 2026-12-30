// @vitest-environment jsdom
/** Plan 6.1: double taps and a held finger on the player. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSideTaps, type SideTaps } from '../../src/ui/gestures/sideTaps';

let node: HTMLElement;
let taps: SideTaps;
let detach: () => void;
let resting = false;
let active = true;
const onSkip = vi.fn();
const onHold = vi.fn(() => true);
const onRelease = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  vi.clearAllMocks();
  resting = false;
  active = true;
  document.body.innerHTML = '<div id="n"><p id="p"></p><button id="b"></button></div>';
  node = document.getElementById('n')!;
  node.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800);
  taps = createSideTaps({ active: () => active, resting: () => resting, onSkip, onHold, onRelease });
  detach = taps.attach(node);
});
afterEach(() => {
  detach();
  vi.useRealTimers();
});

let now = 1000;
function send(type: string, x: number, o: { on?: string; y?: number; pointerType?: string; isPrimary?: boolean; pointerId?: number } = {}): void {
  const e = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: x, clientY: o.y ?? 300, ...o });
  Object.defineProperty(e, 'timeStamp', { value: now });
  document.getElementById(o.on ?? 'p')!.dispatchEvent(e);
}
function wait(ms: number): void {
  now += ms;
  vi.advanceTimersByTime(ms);
}
function tap(x: number, o: Parameters<typeof send>[2] = {}): void {
  send('pointerdown', x, o);
  wait(50);
  send('pointerup', x, o);
}
/** Whether a click would come of the touch. */
function clicks(): boolean {
  const e = new TouchEvent('touchend', { bubbles: true, cancelable: true });
  node.dispatchEvent(e);
  return !e.defaultPrevented;
}

it('two taps on a side skip, and each further one again', () => {
  tap(350);
  expect(onSkip).not.toHaveBeenCalled();
  expect(clicks()).toBe(true);
  wait(150);
  tap(340);
  expect(onSkip.mock.calls).toEqual([['forward']]);
  expect(clicks()).toBe(false);
  wait(600);
  tap(330);
  expect(onSkip).toHaveBeenCalledTimes(2);
  wait(800);
  tap(330);
  expect(onSkip).toHaveBeenCalledTimes(2);
  wait(1000);
  tap(20);
  wait(100);
  tap(20);
  expect(onSkip).toHaveBeenLastCalledWith('back');
});

it('not for two slow taps, one on each side, a mouse, or while it does not count', () => {
  tap(350);
  wait(400);
  tap(350);
  wait(1000);
  tap(350);
  wait(100);
  tap(20);
  wait(1000);
  tap(350, { pointerType: 'mouse' });
  wait(100);
  tap(350, { pointerType: 'mouse' });
  active = false;
  tap(350);
  wait(100);
  tap(350);
  expect(onSkip).not.toHaveBeenCalled();
});

it('a button keeps its taps, but not when the first tap brought it up under the finger', () => {
  tap(350, { on: 'b' });
  wait(100);
  tap(350, { on: 'b' });
  wait(1000);
  tap(350);
  wait(100);
  tap(350, { on: 'b' });
  expect(onSkip).not.toHaveBeenCalled();
  expect(clicks()).toBe(true);
  wait(1000);
  resting = true;
  tap(350);
  resting = false;
  wait(100);
  tap(355, { on: 'b' });
  expect(onSkip).toHaveBeenCalledTimes(1);
  expect(clicks()).toBe(false);
  wait(100);
  tap(355, { on: 'b', y: 600 }); // another control, further away
  expect(onSkip).toHaveBeenCalledTimes(1);
});

it('a finger held still is faster until it lifts, wherever it moves then', () => {
  send('pointerdown', 350);
  wait(400);
  expect(onHold).not.toHaveBeenCalled();
  wait(150);
  expect(onHold).toHaveBeenCalledTimes(1);
  expect(taps.holding).toBe(true);
  send('pointermove', 350, { y: 500 });
  expect(onRelease).not.toHaveBeenCalled();
  send('pointerup', 350, { y: 500 });
  expect(onRelease).toHaveBeenCalledTimes(1);
  expect(clicks()).toBe(false);
  wait(50);
  tap(350);
  expect(onSkip).not.toHaveBeenCalled();
});

it('a drag, a second finger and a lost touch end it', () => {
  send('pointerdown', 350);
  send('pointermove', 350, { y: 320 });
  wait(1000);
  send('pointerup', 350);
  expect(onHold).not.toHaveBeenCalled();
  send('pointerdown', 350);
  wait(600);
  send('pointerdown', 100, { isPrimary: false, pointerId: 2 });
  expect(onRelease).toHaveBeenCalledTimes(1);
  send('pointerup', 350);
  send('pointerdown', 350);
  wait(600);
  send('pointercancel', 350);
  expect(onRelease).toHaveBeenCalledTimes(2);
});

it.each([['blur', () => window.dispatchEvent(new Event('blur'))], ['the screen going off', () => document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))]])('%s ends it', (_, leaves) => {
  send('pointerdown', 350);
  wait(700);
  expect(onHold).toHaveBeenCalledTimes(1);
  leaves();
  expect(onRelease).toHaveBeenCalledTimes(1);
  send('pointerup', 350);
  expect(onRelease).toHaveBeenCalledTimes(1);
});

it('nothing is released that was not taken', () => {
  onHold.mockReturnValueOnce(false);
  send('pointerdown', 350);
  wait(600);
  send('pointerup', 350);
  expect(onRelease).not.toHaveBeenCalled();
  expect(taps.holding).toBe(false);
});
