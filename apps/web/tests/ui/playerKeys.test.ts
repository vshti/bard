// @vitest-environment jsdom
/** Plan 6.1: spacebar and arrow keys on the player and its bar. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { playerLayer } from '../../src/ui/playerLayer';
import { installPlayerKeys } from '../../src/ui/playerKeys';
import { flash } from '../../src/ui/skip';
import { controllerState, DEFAULT_SETTINGS, hiddenBooks, settings, type AppContext } from '../../src/ui/stores/app';

let volume = 1;
const controller = {
  togglePlay: vi.fn(async () => {}),
  skip: vi.fn(async (_ms: number) => {}),
  canSetVolume: true,
  get volume() {
    return volume;
  },
  setVolume: vi.fn((v: number) => void (volume = v)),
};
let elsewhere = false;
let stop: () => void;

const state = (over: object = {}) =>
  controllerState.set({ bookId: 'b', bookMs: 0, totalMs: 1, chapterIndex: 0, playing: false, speed: 1, sleepRemainingMs: null, awaitingDecision: false, ...over } as never);
function press(key: string, init: KeyboardEventInit = {}, on: EventTarget = document.body): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  on.dispatchEvent(e);
  return e;
}
const tick = () => new Promise((r) => setTimeout(r));

beforeEach(() => {
  vi.clearAllMocks();
  volume = 1;
  elsewhere = false;
  controller.canSetVolume = true;
  document.body.innerHTML = '';
  settings.set({ ...DEFAULT_SETTINGS, skipBackMs: 10_000, skipForwardMs: 30_000 });
  state();
  playerLayer.routeChanged(true, true);
  stop = installPlayerKeys({ controller } as unknown as AppContext, () => elsewhere);
});
afterEach(() => stop());

it('space plays and pauses, once however long it is held', () => {
  expect(press(' ').defaultPrevented).toBe(true);
  expect(press(' ', { repeat: true }).defaultPrevented).toBe(true);
  expect(controller.togglePlay).toHaveBeenCalledTimes(1);
});

it('left and right skip as far as the buttons, and the sum is shown', async () => {
  press('ArrowRight');
  await tick();
  press('ArrowRight');
  await tick();
  expect(controller.skip.mock.calls).toEqual([[30_000], [30_000]]);
  expect(get(flash)).toEqual({ kind: 'skip', ms: 60_000 });
  press('ArrowLeft');
  await tick();
  expect(controller.skip).toHaveBeenLastCalledWith(-10_000);
  expect(get(flash)).toEqual({ kind: 'skip', ms: -10_000 });
});

it('skips that come while the player still seeks are not lost', async () => {
  let done!: () => void;
  controller.skip.mockImplementationOnce(() => new Promise<void>((r) => (done = r)));
  press('ArrowRight');
  press('ArrowRight');
  press('ArrowRight');
  expect(controller.skip.mock.calls).toEqual([[30_000]]);
  done();
  await tick();
  expect(controller.skip.mock.calls).toEqual([[30_000], [60_000]]);
});

it('a held arrow skips no faster than a person', () => {
  press('ArrowRight');
  for (let i = 0; i < 20; i++) press('ArrowRight', { repeat: true });
  expect(controller.skip).toHaveBeenCalledTimes(1);
});

it('up and down are the volume, on the full player only and where it can be set', async () => {
  press('ArrowDown');
  expect(volume).toBe(0.95);
  press('ArrowUp');
  press('ArrowUp');
  expect(volume).toBe(1);
  controller.canSetVolume = false;
  expect(press('ArrowDown').defaultPrevented).toBe(false);
  controller.canSetVolume = true;
  playerLayer.routeChanged(false, true);
  expect(press('ArrowDown').defaultPrevented).toBe(false);
  press(' ');
  expect(controller.togglePlay).toHaveBeenCalledTimes(1);
});

it('leaves the keys alone without a book, in a text, with a menu open, in a field and with a modifier', () => {
  controllerState.set(null);
  press(' ');
  state();
  elsewhere = true;
  press(' ');
  elsewhere = false;
  document.body.innerHTML = '<div role="dialog"></div>';
  press(' ');
  document.body.innerHTML = '<input id="f"><button id="b">x</button>';
  press(' ', {}, document.getElementById('f')!);
  press('ArrowLeft', { altKey: true });
  expect(controller.togglePlay).not.toHaveBeenCalled();
  expect(controller.skip).not.toHaveBeenCalled();
});

it('a button that was only clicked does not take the spacebar; one reached by the keyboard does', () => {
  document.body.innerHTML = '<button id="b">x</button>';
  const b = document.getElementById('b')!;
  b.focus();
  press('Tab');
  press(' ', {}, b);
  expect(controller.togglePlay).not.toHaveBeenCalled();
  b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  press(' ', {}, b);
  expect(controller.togglePlay).toHaveBeenCalledTimes(1);
  expect(document.activeElement).not.toBe(b);
});

it('a slider that was clicked: that of the volume keeps the arrows, that of the place gives them up', async () => {
  document.body.innerHTML = '<input type="range" id="v" data-own-arrows><input type="range" id="p">';
  const [volume, place] = [...document.querySelectorAll('input')] as [HTMLInputElement, HTMLInputElement];
  window.dispatchEvent(new Event('pointerdown'));
  volume.focus();
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) expect(press(key, {}, volume).defaultPrevented).toBe(false);
  expect(controller.skip).not.toHaveBeenCalled();
  expect(controller.setVolume).not.toHaveBeenCalled();
  expect(press(' ', {}, volume).defaultPrevented).toBe(true);
  expect(controller.togglePlay).toHaveBeenCalledTimes(1);
  place.focus();
  expect(press('ArrowRight', {}, place).defaultPrevented).toBe(true);
  await tick();
  expect(controller.skip).toHaveBeenCalledTimes(1);
});

it('a hidden book that is still open has no keys, unless it plays', () => {
  hiddenBooks.set(new Set(['b']));
  press(' ');
  press('ArrowLeft');
  expect([controller.togglePlay, controller.skip].map((f) => f.mock.calls.length)).toEqual([0, 0]);
  state({ playing: true });
  press(' ');
  expect(controller.togglePlay).toHaveBeenCalledOnce();
  hiddenBooks.set(new Set());
});

it('Escape closes the player, but first what lies over it (plan 10)', () => {
  location.hash = '#/player';
  document.body.innerHTML = '<div role="dialog"></div>';
  // The sheet closes with the same key, before the player hears of it.
  const closes = (): void => void (document.body.innerHTML = '');
  window.addEventListener('keydown', closes, { capture: true, once: true });
  expect(press('Escape').defaultPrevented).toBe(false);
  expect(press('Escape').defaultPrevented).toBe(true);
});
