// @vitest-environment jsdom
/** A book that is only tried: its place is kept on every device, and nowhere does it count as started. */
import { get } from 'svelte/store';
import { beforeEach, expect, it, vi } from 'vitest';
import { bookStatusText, continueBook } from '../../src/ui/libraryView';
import { controllerState, countedProgress, downloadedIds, indexEntries, library, progressByBook, resetDone, shownLibrary, triedBooks } from '../../src/ui/stores/app';
import { BOOK, bootDevice, newDevice, openPlain, remoteRecord } from './devices';
import { FakeDrive } from './fakeDrive';
import type { BootedApp } from './harness';

const MIN = 60_000;
const state = () => ({ library: get(shownLibrary), index: get(indexEntries), progress: get(countedProgress), downloaded: get(downloadedIds) });
const status = () => bookStatusText(state(), get(library).books[BOOK]!);

async function listen(app: BootedApp, ms: number): Promise<void> {
  await openPlain(app);
  await app.ctx.controller.seekBook(ms);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
}

beforeEach(() => resetDone.set(null));

it('keeps its place on both devices without being started, and counts from there once the listener says so', async () => {
  const drive = new FakeDrive();
  const [a, b] = [newDevice('A'), newDevice('B')];
  let app = await bootDevice(drive, a);
  const moved = vi.spyOn(app.ctx.hardcover!, 'moved');
  await app.ctx.services.setTried(BOOK, true);
  await listen(app, 12 * MIN);
  expect([status(), continueBook(state())]).toEqual(['Not started', undefined]);
  expect(get(progressByBook)[BOOK]!.bookPositionMs).toBe(12 * MIN);
  expect(remoteRecord(drive)!.bookPositionMs).toBe(12 * MIN);
  expect(moved).not.toHaveBeenCalled();
  await app.ctx.tried.sync();

  app = await bootDevice(drive, b);
  await vi.waitFor(() => expect(get(triedBooks).has(BOOK)).toBe(true));
  expect(status()).toBe('Not started');
  await openPlain(app);
  expect(get(controllerState)!.bookMs).toBe(12 * MIN);
  await app.ctx.services.setTried(BOOK, false);
  expect(continueBook(state())?.id).toBe(BOOK);
  expect(status()).toMatch(/left$/);
  await app.ctx.tried.sync();

  await bootDevice(drive, a);
  await vi.waitFor(() => expect(continueBook(state())?.id).toBe(BOOK));
});

it('a reset ends it, and Undo brings it back as it was', async () => {
  const app = await bootDevice(new FakeDrive(), newDevice('A'));
  await app.ctx.services.setTried(BOOK, true);
  await listen(app, 12 * MIN);
  await app.ctx.services.resetProgress(BOOK);
  expect(get(triedBooks).has(BOOK)).toBe(false);
  await app.ctx.services.undoReset();
  expect([get(triedBooks).has(BOOK), get(progressByBook)[BOOK]!.bookPositionMs, status()]).toEqual([true, 12 * MIN, 'Not started']);
});

it('finished it counts, and read again it does too', async () => {
  const app = await bootDevice(new FakeDrive(), newDevice('A'));
  await app.ctx.services.setTried(BOOK, true);
  await listen(app, 12 * MIN);
  await app.ctx.services.markFinished(BOOK, true);
  expect(status()).toBe('Finished');
  await app.ctx.services.readAgain(BOOK);
  await listen(app, 2 * MIN);
  expect(continueBook(state())?.id).toBe(BOOK);
});
