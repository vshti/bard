// @vitest-environment jsdom
/** Plan 6.2: "Fell asleep?" in the whole app, and on the phone, where the timer mostly ends with the screen off. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { controllerState, napOffer } from '../../src/ui/stores/app';
import { Phone, rest, wait } from './androidPhone';
import { BOOK, placeAt } from './devices';
import { FakeDrive } from './fakeDrive';

const MIN = 60_000;
let phone: Phone;
const state = () => get(controllerState)!;
const ways = () => {
  const o = get(napOffer);
  return o?.kind === 'ask' ? [o.stoppedMs, ...o.ways.map((w) => `${w.what} ${w.ms}`)] : o;
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-12-24T22:00:00.000Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  location.hash = '#/library';
  phone = new Phone(new FakeDrive());
  await phone.boot();
  await phone.open();
  await phone.toggle();
});
afterEach(() => {
  phone.kill();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** On screen: set at 2 min, touched at 5, over at 8. */
async function sleeps(): Promise<void> {
  phone.player.reach(2 * MIN);
  await rest();
  phone.ctx.controller.setSleepTimer({ kind: 'minutes', minutes: 1 });
  phone.player.reach(5 * MIN);
  await rest();
  phone.ctx.controller.touched();
  phone.player.reach(8 * MIN);
  await rest();
  await wait(61_000);
  expect(state().playing).toBe(false);
}

test('it offers both places, goes there, and back again with Undo', async () => {
  await sleeps();
  expect(ways()).toEqual([8 * MIN, `set ${2 * MIN}`, `touched ${5 * MIN}`]);
  const offer = get(napOffer)!;
  if (offer.kind !== 'ask') throw new Error();
  await phone.ctx.naps.goBack(offer.ways[1]!);
  await rest();
  expect(state().bookMs).toBe(5 * MIN);
  expect(ways()).toEqual({ kind: 'went', ms: 5 * MIN });
  await phone.ctx.naps.undo();
  await rest();
  expect(state().bookMs).toBe(8 * MIN);
  expect(ways()).toBeNull();
});

test('a way that leads nowhere stays, and so does Undo', async () => {
  await sleeps();
  const offer = get(napOffer)!;
  if (offer.kind !== 'ask') throw new Error();
  const { naps } = phone.ctx;
  const seek = vi.spyOn(phone.player, 'seek').mockRejectedValue(new Error('no'));
  await naps.goBack(offer.ways[1]!);
  await rest();
  expect(state().bookMs).toBe(8 * MIN);
  expect(ways()).toEqual([8 * MIN, `set ${2 * MIN}`, `touched ${5 * MIN}`]);
  seek.mockRestore();
  await naps.goBack(offer.ways[1]!);
  await rest();
  const again = vi.spyOn(phone.player, 'seek').mockRejectedValue(new Error('no'));
  await naps.undo();
  await rest();
  expect(ways()).toEqual({ kind: 'went', ms: 5 * MIN });
  again.mockRestore();
  await naps.undo();
  await rest();
  expect(state().bookMs).toBe(8 * MIN);
  expect(ways()).toBeNull();
});

test('leaving the screen, the native part is told where the timer was set, and not of a speed that a finger holds', async () => {
  phone.player.reach(2 * MIN);
  await rest();
  phone.ctx.controller.setSleepTimer({ kind: 'minutes', minutes: 30 });
  phone.player.reach(5 * MIN);
  await rest();
  phone.ctx.controller.touched();
  expect(phone.ctx.controller.hurry(2)).toBe(true);
  await rest();
  await phone.leave();
  await wait(16_000);
  expect(phone.native.handoff).toMatchObject({ speed: 1, awake: { set: { offsetMs: 2 * MIN }, touched: { offsetMs: 5 * MIN } } });
  await phone.comeBack();
  await wait(2_000);
  expect(state().speed).toBe(1);
  expect(phone.ctx.controller.session?.awake?.set.partOffsetMs).toBe(2 * MIN);
});

test('it is there the next morning in a new page, and gone once the listener has gone on', async () => {
  await sleeps();
  phone.kill();
  await wait(9 * 60 * MIN);
  await phone.boot();
  await phone.open();
  expect(ways()).toEqual([8 * MIN, `set ${2 * MIN}`, `touched ${5 * MIN}`]);
  await phone.toggle();
  await phone.ctx.controller.seekBook(40 * MIN);
  await rest();
  expect(ways()).toBeNull();
  await phone.ctx.controller.seekBook(8 * MIN);
  await rest();
  expect(ways()).toBeNull();
});

test('✕ is for good', async () => {
  await sleeps();
  phone.ctx.naps.dismiss();
  expect(ways()).toBeNull();
  phone.kill();
  await phone.boot();
  await phone.open();
  expect(ways()).toBeNull();
});

test('the timer ran out with the screen off: the native part tells, once the place is back', async () => {
  phone.player.reach(2 * MIN);
  await rest();
  await wait(1_000);
  await phone.leave();
  await wait(16_000);
  phone.native.hear(30 * MIN);
  phone.native.stop();
  const spot = (ms: number) => {
    const { partFileId, partOffsetMs } = placeAt(ms);
    return { fileId: partFileId, offsetMs: partOffsetMs };
  };
  phone.page.nap = { bookId: BOOK, set: spot(2 * MIN), touched: spot(12 * MIN), stopped: spot(30 * MIN) };
  await wait(8 * 60 * MIN);
  expect(ways()).toBeNull();
  await phone.comeBack();
  await wait(2_000);
  expect(state().bookMs).toBe(30 * MIN);
  expect(ways()).toEqual([30 * MIN, `set ${2 * MIN}`, `touched ${12 * MIN}`]);
});
