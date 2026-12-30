// @vitest-environment jsdom
/** The way back after a jump in the open book, and the history that it can be found in later. In the whole app. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { historyOf } from '../../src/core/stats/history';
import { listsOf } from '../../src/core/stats/sums';
import { controllerState, jumpOffer, progressByBook } from '../../src/ui/stores/app';
import { Phone, rest, wait } from './androidPhone';
import { BOOK } from './devices';
import { FakeDrive } from './fakeDrive';

const MIN = 60_000;
let phone: Phone;
const state = () => get(controllerState)!;
const offered = () => {
  const o = get(jumpOffer);
  return o && [o.toMs, o.backMs];
};
const seek = async (ms: number): Promise<void> => {
  await phone.ctx.jumps.by(() => phone.ctx.controller.seekBook(ms));
  await rest();
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-12-24T22:00:00.000Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  location.hash = '#/library';
  phone = new Phone(new FakeDrive());
  await phone.boot();
  await phone.open();
  await phone.ctx.controller.seekBook(2 * MIN);
  await rest();
});
afterEach(() => {
  phone.kill();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('after a jump it leads back to exactly where it was', async () => {
  await phone.ctx.controller.seekBook(2 * MIN + 345);
  await seek(8 * MIN);
  expect(offered()).toEqual([8 * MIN, 2 * MIN + 345]);
  await phone.ctx.jumps.goBack();
  await rest();
  expect(state().bookMs).toBe(2 * MIN + 345);
  expect(offered()).toBeNull();
});

test('less than a minute is no jump', async () => {
  await seek(2 * MIN + 59_000);
  expect(offered()).toBeNull();
});

test('several jumps lead back to before the first, and coming back by oneself ends it', async () => {
  await seek(8 * MIN);
  await seek(5 * MIN);
  expect(offered()).toEqual([5 * MIN, 2 * MIN]);
  await seek(2 * MIN + 10_000);
  expect(offered()).toBeNull();
});

test('two quick jumps, the second before the first has arrived, too', async () => {
  const { jumps, controller } = phone.ctx;
  await Promise.all([jumps.by(() => controller.seekBook(5 * MIN)), jumps.by(() => controller.seekBook(8 * MIN))]);
  await rest();
  expect(offered()).toEqual([8 * MIN, 2 * MIN]);
});

test('it goes after a while, and when it is dismissed', async () => {
  await seek(8 * MIN);
  await wait(21_000);
  expect(offered()).toBeNull();
  await seek(4 * MIN);
  expect(offered()).toEqual([4 * MIN, 8 * MIN]);
  phone.ctx.jumps.dismiss();
  expect(offered()).toBeNull();
});

test('a jump that fails offers nothing, a way back that fails stays', async () => {
  const fails = vi.spyOn(phone.player, 'seek').mockRejectedValueOnce(new Error('no'));
  await seek(8 * MIN);
  expect(offered()).toBeNull();
  await seek(8 * MIN);
  fails.mockRejectedValueOnce(new Error('no'));
  await phone.ctx.jumps.goBack();
  await rest();
  expect(offered()).toEqual([8 * MIN, 2 * MIN]);
});

test('from the end of the book it leads back, and the book is not finished', async () => {
  await phone.toggle();
  await seek(state().totalMs);
  phone.player.emitState('ended');
  await rest();
  expect(get(progressByBook)[BOOK]!.finished).toBe(true);
  expect(offered()?.[1]).toBe(2 * MIN);
  await phone.ctx.jumps.goBack();
  await rest();
  expect(state().bookMs).toBe(2 * MIN);
  expect(get(progressByBook)[BOOK]).toMatchObject({ bookPositionMs: 2 * MIN, finished: false });
});

test('the history has what plays right now, before and after a jump', async () => {
  await phone.toggle();
  const hears = async (from: number, secs: number): Promise<void> => {
    for (let s = 0; s <= secs; s++) {
      phone.player.reach(from + s * 1000);
      await vi.advanceTimersByTimeAsync(1000);
    }
  };
  await hears(2 * MIN, 30);
  await seek(8 * MIN);
  await hears(8 * MIN, 20);
  await phone.ctx.stats.settle();
  const { all } = listsOf((await phone.ctx.stats.store.all()).logs);
  const near = historyOf(all, BOOK, 'a').map((p) => [Math.round(p.from / 10) * 10, Math.round(p.to / 10) * 10]);
  expect(near).toEqual([[480, 500], [120, 150]]);
});
