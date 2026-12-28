// @vitest-environment jsdom
/** Android's signs that can't be told from the page get a strip behind them. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createBarsOver, LOOK_AFTER_MS } from '../../../src/platform/capacitor/barsOver';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  document.documentElement.className = '';
});
const strips = (): string => document.documentElement.className;
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(LOOK_AFTER_MS.at(-1)!);

it('needs none where the device does as asked', async () => {
  let signs = false;
  const over = createBarsOver(async (dark) => void (signs = !dark), async () => signs);
  for (const dark of [true, false, true]) {
    over(dark);
    await settle();
    expect(strips()).toBe('');
  }
});

it('puts white behind signs that stay dark, for as long as the page is dark', async () => {
  const over = createBarsOver(async () => {}, async () => true);
  over(true);
  await settle();
  expect(strips()).toBe('bars-on-white');
  over(false);
  await settle();
  expect(strips()).toBe('');
});

it('puts black behind signs that stay light over a white page', async () => {
  const over = createBarsOver(async () => {}, async () => false);
  over(false);
  await settle();
  expect(strips()).toBe('bars-on-black');
});

it('sees what the device changes a moment later, and while Bard was away', async () => {
  let signs = false;
  const over = createBarsOver(async () => {}, async () => signs);
  over(true);
  await vi.advanceTimersByTimeAsync(LOOK_AFTER_MS[0]);
  expect(strips()).toBe('');
  signs = true;
  await settle();
  expect(strips()).toBe('bars-on-white');
  signs = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  expect(strips()).toBe('');
});

it('leaves all as it is in an app that cannot tell', async () => {
  const over = createBarsOver(async () => Promise.reject(new Error()), async () => Promise.reject(new Error()));
  over(true);
  await settle();
  expect(strips()).toBe('');
});
