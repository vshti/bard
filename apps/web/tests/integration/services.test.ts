// @vitest-environment jsdom
/**
 * Plan 1.2 Task 4 — app services (I2, m16, M9 clear cache).
 */
import { get } from 'svelte/store';
import { expect, it, vi } from 'vitest';
import { COVER_LOOKS_KEY } from '../../src/core/library/covers';
import { controllerState, library, progressByBook } from '../../src/ui/stores/app';
import { BOOK, bootDevice, newDevice, openPlain, remoteRecord, totalMs } from './devices';
import { FakeDrive } from './fakeDrive';

/** Device A listens to `frac` of the book and syncs; returns the position. */
async function listenOnA(drive: FakeDrive, frac: number): Promise<number> {
  const app = await bootDevice(drive, newDevice('A'));
  await openPlain(app);
  const pos = Math.round(totalMs() * frac);
  await app.ctx.controller.seekBook(pos);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  return pos;
}

it('mark finished on a device that never opened the book sticks, with no conflict', async () => {
  const drive = new FakeDrive();
  const pos = await listenOnA(drive, 0.4);
  const app = await bootDevice(drive, newDevice('B'));
  await app.ctx.services.markFinished(BOOK, true);
  await app.ctx.sync.flush();
  const rec = remoteRecord(drive)!;
  expect(rec.finished).toBe(true);
  expect(rec.bookPositionMs).toBe(pos);
  expect(rec.pendingConflict ?? []).toEqual([]);
});

it('mark finished offline with an empty view never writes position 0 over a real position', async () => {
  const drive = new FakeDrive();
  const pos = await listenOnA(drive, 0.6);
  const app = await bootDevice(drive, newDevice('B'));
  progressByBook.set({});
  drive.offline = true;
  await app.ctx.services.markFinished(BOOK, true);
  await app.ctx.sync.flush();
  drive.offline = false;
  await app.ctx.sync.flush();
  const rec = remoteRecord(drive)!;
  expect(rec.bookPositionMs).toBe(pos);
  expect(rec.finished).toBe(true);
  expect(rec.pendingConflict ?? []).toEqual([]);
});

it('a finished-only difference merges with finished winning and no prompt', async () => {
  const drive = new FakeDrive();
  const b = newDevice('B');
  let app = await bootDevice(drive, b);
  await openPlain(app);
  const pos = Math.round(totalMs() * 0.3);
  await app.ctx.controller.seekBook(pos);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  // B goes offline and moves 10 s; A marks the book finished meanwhile.
  drive.offline = true;
  await app.ctx.controller.seekBook(pos + 10_000);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  drive.offline = false;
  app = await bootDevice(drive, newDevice('A'));
  await app.ctx.services.markFinished(BOOK, true);
  await app.ctx.sync.flush();
  app = await bootDevice(drive, b);
  await app.ctx.sync.flush();
  const rec = remoteRecord(drive)!;
  expect(rec.pendingConflict ?? []).toEqual([]);
  expect(rec.finished).toBe(true);
});

it('clearCache keeps queued progress', async () => {
  const drive = new FakeDrive();
  const app = await bootDevice(drive, newDevice('A'));
  await openPlain(app);
  const pos = Math.round(totalMs() * 0.5);
  drive.offline = true;
  await app.ctx.controller.seekBook(pos);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  await app.ctx.local.set(COVER_LOOKS_KEY, {});
  const clearLooks = vi.spyOn(app.ctx.books, 'clearLooks');
  await app.ctx.services.clearCache();
  expect(clearLooks).toHaveBeenCalledOnce();
  expect(await app.ctx.local.get('library-trees')).toBeUndefined();
  expect(await app.ctx.local.get(COVER_LOOKS_KEY)).toBeUndefined();
  drive.offline = false;
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)!.bookPositionMs).toBe(pos);
});

it('forget is refused offline', async () => {
  const drive = new FakeDrive();
  await listenOnA(drive, 0.2);
  const app = await bootDevice(drive, newDevice('B'));
  await app.ctx.sync.open(BOOK);
  drive.offline = true;
  await expect(app.ctx.services.forget(BOOK)).rejects.toThrow(/needs a connection/);
  drive.offline = false;
  expect(remoteRecord(drive)).not.toBeNull();
  expect(await app.ctx.local.get(`progress/${BOOK}`)).toBeDefined();
  expect(get(library).books[BOOK]).toBeDefined();
});

it('a forgotten book that is listened to again is sent, and shown here and on another device', async () => {
  const drive = new FakeDrive();
  const a = newDevice('A');
  let app = await bootDevice(drive, a);
  await openPlain(app);
  const pos = Math.round(totalMs() * 0.3);
  await app.ctx.controller.seekBook(pos * 2);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  await app.ctx.services.forget(BOOK);
  expect(remoteRecord(drive)).toBeNull();
  app = await bootDevice(drive, a);
  await openPlain(app);
  expect(get(controllerState)!.bookMs).toBe(0);
  await app.ctx.controller.seekBook(pos);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)!.bookPositionMs).toBe(pos);
  for (const device of [a, newDevice('B')]) {
    app = await bootDevice(drive, device);
    await app.ctx.openBook(get(library).books[BOOK]!);
    expect(get(controllerState)!.bookMs).toBe(pos);
  }
});

it('renaming the device persists and stamps the next save with the new name', async () => {
  // Plan 1.2 Task 13 (M9).
  const drive = new FakeDrive();
  const b = newDevice('B');
  let app = await bootDevice(drive, b);
  await openPlain(app);
  const next = await app.ctx.services.renameDevice('Study PC');
  expect(next.name).toBe('Study PC');
  expect(app.ctx.device.name).toBe('Study PC');
  await app.ctx.controller.seekBook(Math.round(totalMs() * 0.2));
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)!.deviceName).toBe('Study PC');
  // A reboot keeps it.
  app = await bootDevice(drive, b);
  expect(app.ctx.device.name).toBe('Study PC');
});
