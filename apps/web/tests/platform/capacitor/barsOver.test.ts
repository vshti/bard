// @vitest-environment jsdom
/** The colour of Android's clock and battery, and the strip that a Boox needs behind them. */
import { afterEach, expect, it, vi } from 'vitest';
import { createBarsOver } from '../../../src/platform/capacitor/barsOver';

afterEach(() => void (document.documentElement.className = ''));
const hasStrip = (): boolean => document.documentElement.classList.contains('bars-on-white');
const settle = (): Promise<void> => new Promise((r) => setTimeout(r));

it('has them light over a dark page and dark over a light one, with no strip', async () => {
  const setStyle = vi.fn(async (_dark: boolean) => {});
  const over = createBarsOver(setStyle, async () => 'samsung');
  for (const dark of [true, false]) {
    over(dark);
    await settle();
    expect(setStyle).toHaveBeenLastCalledWith(dark);
    expect(hasStrip()).toBe(false);
  }
});

it('has them always dark on a Boox, on white where the page is dark', async () => {
  const setStyle = vi.fn(async (_dark: boolean) => {});
  const over = createBarsOver(setStyle, async () => 'ONYX');
  for (const dark of [true, false, true]) {
    over(dark);
    await settle();
    expect(setStyle).toHaveBeenLastCalledWith(false);
    expect(hasStrip()).toBe(dark);
  }
});

it('goes by the last page, however late the maker is known', async () => {
  const setStyle = vi.fn(async (_dark: boolean) => {});
  const over = createBarsOver(setStyle, async () => 'ONYX');
  over(true);
  over(false);
  await settle();
  expect(setStyle.mock.calls).toEqual([[false]]);
  expect(hasStrip()).toBe(false);
});

it('takes a device that cannot say for any other', async () => {
  const setStyle = vi.fn(async (_dark: boolean) => Promise.reject(new Error()));
  createBarsOver(setStyle, async () => Promise.reject(new Error()))(true);
  await settle();
  expect(setStyle).toHaveBeenLastCalledWith(true);
  expect(hasStrip()).toBe(false);
});
