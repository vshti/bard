// @vitest-environment jsdom
/** Plan 4b: page buttons and volume keys outside of a book, and when Android is to hand the volume keys over. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installPageKeys, readerTakesKeys } from '../../src/ui/pageKeys';
import { playerLayer } from '../../src/ui/playerLayer';
import { setEInk, setVolumeTurns } from '../../src/ui/stores/eInk';

let taken: boolean[] = [];
let press: (by: number, hold?: 'on' | 'over') => void = () => {};
let stop = (): void => {};
const page = document.documentElement;

beforeEach(() => {
  taken = [];
  setEInk(false);
  setVolumeTurns(true);
  Object.defineProperty(document, 'scrollingElement', { value: page, configurable: true });
  Object.defineProperty(page, 'clientHeight', { value: 800, configurable: true });
  page.scrollTop = 0;
  stop = installPageKeys({ pageKeys: { take: (on) => void taken.push(on), handle: (cb) => ((press = cb), () => (press = () => {})) } });
});
afterEach(() => {
  vi.restoreAllMocks();
  stop();
  readerTakesKeys.set(false);
});

it('volume keys are taken in a book, and everywhere but the player on an e-ink screen', () => {
  expect(taken).toEqual([false]);
  readerTakesKeys.set(true);
  readerTakesKeys.set(false);
  setEInk(true);
  setVolumeTurns(false);
  expect(taken).toEqual([false, true, false, true, false]);
  setVolumeTurns(true);
  stop();
  expect(taken.at(-1)).toBe(false);
});

it('a press moves the page by most of a window, on an e-ink screen only', () => {
  press(1);
  expect(page.scrollTop).toBe(0);
  setEInk(true);
  press(1);
  expect(page.scrollTop).toBe(680);
  press(-1);
  expect(page.scrollTop).toBe(0);
});

it('held, a list moves on at a pace that the screen can follow', () => {
  Object.defineProperty(page, 'scrollHeight', { value: 9000, configurable: true });
  let now = 10_000;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const heard: string[] = [];
  const note = (e: KeyboardEvent): void => void heard.push(`${e.type} ${e.key} ${e.repeat}`);
  window.addEventListener('keyup', note);
  setEInk(true);
  press(1);
  const seen = [page.scrollTop];
  for (let i = 0; i < 10; i++) {
    now += 150;
    press(1, 'on');
    seen.push(page.scrollTop);
  }
  press(1, 'over');
  window.removeEventListener('keyup', note);
  // At 600, 1050 and 1500 ms.
  expect(seen).toEqual([680, 680, 680, 680, 1360, 1360, 1360, 2040, 2040, 2040, 2720]);
  expect(heard).toEqual(['keyup PageDown false']);
});

it('on a phone a held key stays one press', () => {
  const heard: boolean[] = [];
  const note = (e: KeyboardEvent): void => void heard.push(e.repeat);
  window.addEventListener('keydown', note);
  press(1);
  press(1, 'on');
  press(1, 'on');
  window.removeEventListener('keydown', note);
  expect(heard).toEqual([false]);
});

it('a book gets the press for itself, and what handled it is left alone', () => {
  setEInk(true);
  readerTakesKeys.set(true);
  press(1);
  readerTakesKeys.set(false);
  const e = new KeyboardEvent('keydown', { key: 'PageDown', cancelable: true });
  e.preventDefault();
  window.dispatchEvent(e);
  expect(page.scrollTop).toBe(0);
});

it('nothing moves under a question, nor under the player', () => {
  setEInk(true);
  document.body.innerHTML = '<div class="conflict" aria-modal="true"></div>';
  let heard = 0;
  const count = (): void => void heard++;
  window.addEventListener('keydown', count);
  press(1);
  window.removeEventListener('keydown', count);
  document.body.innerHTML = '';
  expect([page.scrollTop, heard]).toEqual([0, 0]);
  playerLayer.routeChanged(true, true);
  press(1);
  expect(page.scrollTop).toBe(0);
  playerLayer.routeChanged(false, true);
});

it('a slider keeps its own page keys', () => {
  setEInk(true);
  document.body.innerHTML = '<input type="range">';
  document.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', cancelable: true, bubbles: true }));
  document.body.innerHTML = '';
  expect(page.scrollTop).toBe(0);
});
