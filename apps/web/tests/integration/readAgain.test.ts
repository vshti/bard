// @vitest-environment jsdom
/** A finished book is read again: from its start, with the dates of the first time kept, on every device. */
import { get } from 'svelte/store';
import { beforeEach, expect, it, vi } from 'vitest';
import { listsOf } from '../../src/core/stats/sums';
import { roundOf } from '../../src/core/stats/marks';
import { isBegun } from '../../src/ui/libraryView';
import { controllerState, isReset, library, progressByBook, readingsBefore, resetDone } from '../../src/ui/stores/app';
import { BOOK, bootDevice, newDevice, remoteRecord, type Device } from './devices';
import { FakeDrive } from './fakeDrive';
import type { BootedApp } from './harness';

const MIN = 60_000;
let drive: FakeDrive;
const boot = (device: Device) => bootDevice(drive, device);
const past = () => get(readingsBefore).books[BOOK]?.past ?? [];
const shown = () => get(progressByBook)[BOOK];

async function finish(app: BootedApp): Promise<void> {
  await app.ctx.openBook(get(library).books[BOOK]!);
  await app.ctx.controller.seekBook(40 * MIN);
  await app.ctx.controller.saveNow();
  await app.ctx.services.markFinished(BOOK, true);
  await app.ctx.sync.flush();
}

beforeEach(() => {
  drive = new FakeDrive();
  resetDone.set(null);
});

it('it begins at the start, and another device knows of the time before', async () => {
  const app = await boot(newDevice('A'));
  await finish(app);
  await app.ctx.services.readAgain(BOOK);
  expect(isBegun(shown())).toBe(false);
  expect(get(controllerState)!.bookMs).toBe(0);
  expect(past()).toHaveLength(1);
  expect(Date.now() / 1000 - past()[0]!.to!).toBeLessThan(60);
  expect(roundOf(await app.ctx.stats.store.marks(), BOOK)).toBe(past()[0]!.until);
  expect(get(resetDone)).toMatchObject({ bookId: BOOK, again: past()[0]!.until });
  await app.ctx.sync.flush();
  await app.ctx.readings.sync();
  expect(isReset(remoteRecord(drive)!)).toBe(true);
  const kept = past();

  await boot(newDevice('B'));
  await vi.waitFor(() => expect(past()).toEqual(kept));
});

it('Undo brings the finished book back, also once it was begun', async () => {
  const app = await boot(newDevice('A'));
  await finish(app);
  await app.ctx.services.readAgain(BOOK);
  await app.ctx.controller.seekBook(MIN);
  await app.ctx.controller.saveNow();
  const finished = async () => listsOf((await app.ctx.stats.store.all()).logs).finished.length;
  expect(await finished()).toBe(1);
  await app.ctx.services.undoReset();
  await app.ctx.stats.settle();
  expect(await finished()).toBe(1);
  expect(shown()).toMatchObject({ bookPositionMs: 40 * MIN, finished: true });
  expect(past()).toEqual([]);
  expect(roundOf(await app.ctx.stats.store.marks(), BOOK)).toBe(0);
  expect(get(resetDone)).toBeNull();
});

it('a book that is not finished stays as it is, and so does one whose dates cannot be stored', async () => {
  const app = await boot(newDevice('A'));
  await app.ctx.openBook(get(library).books[BOOK]!);
  await app.ctx.controller.seekBook(5 * MIN);
  await app.ctx.controller.saveNow();
  await app.ctx.services.readAgain(BOOK);
  expect(shown()!.bookPositionMs).toBe(5 * MIN);
  expect([past(), get(resetDone)]).toEqual([[], null]);

  await app.ctx.services.markFinished(BOOK, true);
  vi.spyOn(app.ctx.readings, 'change').mockRejectedValueOnce(new Error('full'));
  await expect(app.ctx.services.readAgain(BOOK)).rejects.toThrow('full');
  expect(shown()).toMatchObject({ bookPositionMs: 5 * MIN, finished: true });
});

it('the dates go with the statistics when these are deleted', async () => {
  const app = await boot(newDevice('A'));
  await finish(app);
  await app.ctx.services.readAgain(BOOK);
  await app.ctx.services.deleteStatistics(BOOK);
  expect(past()).toEqual([]);
  await app.ctx.services.markFinished(BOOK, true);
  await app.ctx.services.readAgain(BOOK);
  expect(past()).toHaveLength(1);
  await app.ctx.services.deleteStatistics(null);
  expect(past()).toEqual([]);
});
