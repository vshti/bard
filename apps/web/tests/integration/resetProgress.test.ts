// @vitest-environment jsdom
/** A book's progress is reset: it counts as never begun, on every device, and one tap takes that back. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { heldKey } from '../../src/core/reading/readingPlace';
import { bookStatusText, continueBook, isBegun } from '../../src/ui/libraryView';
import { chosenBooks, EVERYTHING, LIBRARY_ORDER } from '../../src/ui/libraryChoice';
import { controllerState, downloadedIds, indexEntries, isReset, library, openResult, progressByBook, resetDone } from '../../src/ui/stores/app';
import { roundOf } from '../../src/core/stats/marks';
import { Phone, rest, wait } from './androidPhone';
import { ASK, BOOK, bootDevice, newDevice, placeAt, remoteRecord, type Device } from './devices';
import { FakeDrive } from './fakeDrive';
import type { BootedApp } from './harness';

const MIN = 60_000;
let drive: FakeDrive;
let clock = 0;
const setTime = (hhmm: string) => (clock = Date.parse(`2026-12-21T${hhmm}:00.000Z`));
const boot = (device: Device, opts = {}) => bootDevice(drive, device, { now: () => new Date(clock), ...opts });
const state = () => ({ library: get(library), index: get(indexEntries), progress: get(progressByBook), downloaded: get(downloadedIds) });
const shown = () => get(progressByBook)[BOOK];
const place = () => get(controllerState)!.bookMs;
const open = (app: BootedApp) => app.ctx.openBook(get(library).books[BOOK]!);

/** Opens the book and listens to a minute of it. */
async function listen(app: BootedApp, ms: number): Promise<void> {
  await open(app);
  await app.ctx.controller.seekBook(ms);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
}

function expectUnbegun(): void {
  expect(isBegun(shown())).toBe(false);
  expect(continueBook(state())).toBeUndefined();
  expect(chosenBooks({ ...state(), tags: {} }, { ...EVERYTHING, status: 'notStarted' }, '', LIBRARY_ORDER).map((b) => b.id)).toContain(BOOK);
  expect(bookStatusText(state(), get(library).books[BOOK]!)).toBe('Not started');
}

beforeEach(() => {
  drive = new FakeDrive();
  resetDone.set(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('the open book is reset: it stops, is at its start, and the next device begins it there', async () => {
  setTime('10:00');
  const app = await boot(newDevice('A'));
  await listen(app, 40 * MIN);
  await app.ctx.sync.saveBookmarks(BOOK, [{ id: 'm', ...placeAt(5 * MIN), note: '', createdAt: '2026-12-21T09:00:00.000Z' } as never]);
  await app.ctx.controller.togglePlay();
  setTime('10:10');
  await app.ctx.services.resetProgress(BOOK);
  expect([get(controllerState)!.playing, place()]).toEqual([false, 0]);
  expectUnbegun();
  expect(get(resetDone)).toMatchObject({ bookId: BOOK, finished: false });
  await app.ctx.sync.flush();
  expect(isReset(remoteRecord(drive)!)).toBe(true);
  expect(await app.ctx.sync.loadBookmarks(BOOK)).toHaveLength(1);

  setTime('10:20');
  const other = await boot(newDevice('B'));
  await vi.waitFor(() => expect(shown()).toBeDefined());
  expectUnbegun();
  await open(other);
  expect(place()).toBe(0);
});

it('Undo brings back the place and the finished mark', async () => {
  setTime('10:00');
  const app = await boot(newDevice('A'));
  await listen(app, 40 * MIN);
  await app.ctx.services.markFinished(BOOK, true);
  await app.ctx.sync.flush();
  setTime('10:10');
  await app.ctx.services.resetProgress(BOOK);
  expectUnbegun();
  setTime('10:11');
  await app.ctx.services.undoReset();
  await app.ctx.sync.flush();
  expect(get(resetDone)).toBeNull();
  expect(shown()).toMatchObject({ bookPositionMs: 40 * MIN, finished: true });
  expect(remoteRecord(drive)).toMatchObject({ bookPositionMs: 40 * MIN, finished: true });
  expect(place()).toBe(40 * MIN);
});

/** B was reset without a connection, while Drive has older listening of A, or a finished mark. */
it.each<[object, string]>([[{}, 'follows'], [{ finished: true }, 'follows'], [ASK, 'asks']])('a reset without a connection wins over older listening elsewhere (%o, %s)', async (more) => {
  const b = newDevice('B');
  setTime('09:00');
  await listen(await boot(b), 10 * MIN);
  setTime('10:00');
  const a = await boot(newDevice('A'));
  await listen(a, 40 * MIN);
  if ('finished' in more) await a.ctx.services.markFinished(BOOK, true);
  await a.ctx.sync.flush();
  drive.offline = true;
  setTime('11:00');
  const opts = 'settings' in more ? more : {};
  const app = await boot(b, opts);
  await app.ctx.services.resetProgress(BOOK);
  expectUnbegun();
  drive.offline = false;
  await app.ctx.sync.flush();
  expect(isReset(remoteRecord(drive)!)).toBe(true);
  expect(remoteRecord(drive)!.pendingConflict ?? []).toEqual([]);
  expect(get(openResult)).toBeNull();
  expectUnbegun();
});

it('listening elsewhere after a reset without a connection still counts', async () => {
  const b = newDevice('B');
  setTime('09:00');
  await listen(await boot(b), 10 * MIN);
  const further = placeAt(50 * MIN);
  drive.offline = true;
  setTime('10:00');
  const app = await boot(b);
  await app.ctx.services.resetProgress(BOOK);
  // A goes on at 11:00, and reaches Drive first.
  drive.offline = false;
  const theirs = { ...remoteRecord(drive)!, ...further, deviceId: 'dev-a', deviceName: 'A', updatedAt: '2026-12-21T11:00:00.000Z', listenedAt: '2026-12-21T11:00:00.000Z' };
  drive.writeAppData(`progress/${BOOK}.json`, JSON.stringify(theirs));
  setTime('12:00');
  await app.ctx.sync.flush();
  const again = await boot(b);
  await open(again);
  expect(place()).toBe(50 * MIN);
});

it('begun anew without a connection after the reset, the old place elsewhere still does not come back', async () => {
  const b = newDevice('B');
  setTime('09:00');
  await listen(await boot(b), 10 * MIN);
  setTime('10:00');
  await listen(await boot(newDevice('A')), 40 * MIN);
  drive.offline = true;
  setTime('11:00');
  const app = await boot(b, ASK);
  await app.ctx.services.resetProgress(BOOK);
  setTime('11:10');
  await open(app);
  await app.ctx.controller.seekBook(MIN);
  await app.ctx.controller.saveNow();
  drive.offline = false;
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)).toMatchObject({ bookPositionMs: MIN });
  expect(remoteRecord(drive)!.pendingConflict ?? []).toEqual([]);
});

it('Undo never takes the place of later listening elsewhere', async () => {
  setTime('10:00');
  const app = await boot(newDevice('A'));
  await listen(app, 40 * MIN);
  setTime('10:10');
  await app.ctx.services.resetProgress(BOOK);
  await app.ctx.sync.flush();
  const at = '2026-12-21T10:10:20.000Z';
  drive.writeAppData(`progress/${BOOK}.json`, JSON.stringify({ ...remoteRecord(drive)!, ...placeAt(5 * MIN), deviceId: 'dev-b', deviceName: 'B', updatedAt: at, listenedAt: at }));
  clock += 25_000;
  await app.ctx.services.undoReset();
  await app.ctx.sync.flush();
  expect(get(resetDone)).toBeNull();
  expect(remoteRecord(drive)).toMatchObject({ bookPositionMs: 5 * MIN, deviceId: 'dev-b' });
});

it('a second tap keeps the way back, and another speed keeps the reset', async () => {
  setTime('10:00');
  const app = await boot(newDevice('A'));
  await listen(app, 40 * MIN);
  setTime('10:10');
  await Promise.all([app.ctx.services.resetProgress(BOOK), app.ctx.services.resetProgress(BOOK)]);
  expect(get(resetDone)).toMatchObject({ place: { bookPositionMs: 40 * MIN } });
  await app.ctx.controller.setSpeed(1.5);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  expect(isReset(shown())).toBe(true);
  expect(remoteRecord(drive)).toMatchObject({ speed: 1.5, partFileId: '' });
  await app.ctx.services.undoReset();
  expect(place()).toBe(40 * MIN);
});

it('a player that cannot go to the start loads the book anew there', async () => {
  setTime('10:00');
  const app = await boot(newDevice('A'));
  await listen(app, 40 * MIN);
  setTime('10:10');
  vi.spyOn(app.ctx.controller, 'openHere').mockResolvedValueOnce(false);
  await app.ctx.services.resetProgress(BOOK);
  expect(place()).toBe(0);
});

it('a page that was turned without a connection does not come back either; a book never begun has nothing to reset', async () => {
  const device = newDevice('A');
  setTime('10:00');
  const app = await boot(device);
  await app.ctx.services.resetProgress(BOOK);
  expect([get(resetDone), shown()]).toEqual([null, undefined]);
  await listen(app, 10 * MIN);
  await device.kv.set(heldKey(BOOK), { place: placeAt(20 * MIN), finished: false, at: '2026-12-21T10:05:00.000Z', on: null });
  setTime('10:10');
  await app.ctx.services.resetProgress(BOOK);
  expect(await device.kv.get(heldKey(BOOK))).toBeUndefined();
  expect(get(resetDone)).toMatchObject({ place: { bookPositionMs: 20 * MIN } });
});

it('a reset that cannot be stored changes nothing, and offers no Undo', async () => {
  const device = newDevice('A');
  setTime('10:00');
  const app = await boot(device);
  await listen(app, 10 * MIN);
  const set = device.kv.set.bind(device.kv);
  vi.spyOn(device.kv, 'set').mockImplementation(async (k, v) => (k.startsWith('syncq/') ? Promise.reject(new Error('full')) : set(k, v)));
  setTime('10:10');
  await expect(app.ctx.services.resetProgress(BOOK)).rejects.toThrow();
  expect(get(resetDone)).toBeNull();
  expect(shown()).toMatchObject({ bookPositionMs: 10 * MIN });
});

it('on the phone the native part gets the reset too, and does not bring the place back', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-12-24T10:00:00.000Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const phone = new Phone(drive);
  await phone.boot();
  await phone.open();
  await phone.toggle();
  phone.player.reach(10 * MIN);
  await rest();
  const reset = phone.ctx.services.resetProgress(BOOK);
  await wait(5_000);
  await reset;
  await wait(5_000);
  expect(state().progress[BOOK] && isReset(shown())).toBe(true);
  await phone.leave();
  await wait(16_000);
  await phone.comeBack();
  await wait(5_000);
  expect(get(controllerState)?.playing ?? false).toBe(false);
  expectUnbegun();
  expect(isReset(remoteRecord(drive)!)).toBe(true);
  phone.kill();
});

it('its statistics begin a round of their own, and Undo takes that back too', async () => {
  setTime('10:00');
  const app = await boot(newDevice('A'));
  await listen(app, 40 * MIN);
  const { store } = app.ctx.stats;
  const round = async () => roundOf(await store.marks(), BOOK);
  await store.mark(BOOK, { round: 1000 });
  await app.ctx.services.resetProgress(BOOK);
  expect(await round()).toBeGreaterThan(1000);
  await app.ctx.services.undoReset();
  expect(await round()).toBe(1000);
});
