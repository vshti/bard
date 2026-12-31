// @vitest-environment jsdom
/** A backup of the whole app: all is back after Drive lost Bard's folder, and no place goes back or is lost. */
import { get } from 'svelte/store';
import { expect, test, vi } from 'vitest';
import { controllerState, hiddenBooks, library, progressByBook, settings } from '../../src/ui/stores/app';
import { BOOK, bootDevice, newDevice, openPlain, remoteRecord, totalMs, type Device } from './devices';
import { FakeDrive } from './fakeDrive';
import type { BootedApp } from './harness';

async function hearTo(app: BootedApp, share: number): Promise<number> {
  const pos = Math.round(totalMs() * share);
  await app.ctx.controller.seekBook(pos);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  return pos;
}
async function used(drive: FakeDrive, device: Device): Promise<{ app: BootedApp; pos: number; file: Blob }> {
  const app = await bootDevice(drive, device);
  await openPlain(app);
  const pos = await hearTo(app, 0.4);
  await app.ctx.edits.change(BOOK, { title: { value: 'My own title' } });
  await app.ctx.services.setHidden([BOOK], true);
  await app.ctx.persistSettings({ ...get(settings), skipForwardMs: 60_000 });
  return { app, pos, file: (await app.ctx.backups!.make()).file };
}

test('all is back on a new device after Drive lost the folder', async () => {
  const drive = new FakeDrive();
  const { pos, file } = await used(drive, newDevice('A'));
  drive.removeAllAppData();

  const app = await bootDevice(drive, newDevice('B'));
  expect([remoteRecord(drive), get(hiddenBooks).has(BOOK)]).toEqual([null, false]);
  const found = await app.ctx.backups!.look(file);
  expect(found.news).toEqual(expect.arrayContaining(['Your place in 1 book', 'Your edits to 1 book', 'Hidden books', 'Settings and library folders']));
  expect(remoteRecord(drive)).toBeNull(); // looking changes nothing
  await found.restore();
  expect(remoteRecord(drive)!.bookPositionMs).toBe(pos);
  expect(get(progressByBook)[BOOK]?.bookPositionMs).toBe(pos);
  expect(get(library).books[BOOK]!.title).toBe('My own title');
  expect(get(hiddenBooks).has(BOOK)).toBe(true);
  expect(get(settings).skipForwardMs).toBe(60_000);
  expect((await app.ctx.backups!.look(file)).news).toEqual([]);
  await openPlain(app);
  expect(get(controllerState)!.bookMs).toBe(pos);
});

test('a place heard since stays, in Drive and in the open book', async () => {
  const drive = new FakeDrive();
  const { app, file } = await used(drive, newDevice('A'));
  const later = await hearTo(app, 0.2); // nearer the start, and later
  const found = await app.ctx.backups!.look(file);
  expect(found.news).toEqual([]);
  await found.restore();
  expect(remoteRecord(drive)!.bookPositionMs).toBe(later);
  expect(get(controllerState)!.bookMs).toBe(later);
});

test('a place heard between looking and restoring stays too', async () => {
  const drive = new FakeDrive();
  const { file } = await used(drive, newDevice('A'));
  drive.removeAllAppData();
  const app = await bootDevice(drive, newDevice('B'));
  const found = await app.ctx.backups!.look(file);
  await openPlain(app);
  const later = await hearTo(app, 0.7);
  await found.restore();
  expect(remoteRecord(drive)!.bookPositionMs).toBe(later);
});

test('the device that heard further than the backup keeps its place when Drive lost it', async () => {
  const drive = new FakeDrive();
  const a = newDevice('A');
  let { app, file } = await used(drive, a);
  const later = await hearTo(app, 0.6);
  drive.removeAllAppData();
  app = await bootDevice(drive, a);
  await (await app.ctx.backups!.look(file)).restore();
  expect(remoteRecord(drive)!.bookPositionMs).toBe(later);
});

test('without Drive there is no backup rather than one with holes, and a restore goes on where it stopped', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const drive = new FakeDrive();
  const { app, pos, file } = await used(drive, newDevice('A'));
  drive.offline = true;
  await expect(app.ctx.backups!.make()).rejects.toMatchObject({ why: 'offline' });
  await expect(app.ctx.backups!.look(file)).rejects.toMatchObject({ why: 'offline' });
  await expect(app.ctx.backups!.look(new Blob(['{}']))).rejects.toMatchObject({ why: 'not-one' });
  drive.offline = false;
  drive.removeAllAppData();
  const b = await bootDevice(drive, newDevice('B'));
  const found = await b.ctx.backups!.look(file);
  drive.offline = true;
  await expect(found.restore()).rejects.toMatchObject({ why: 'offline' });
  drive.offline = false;
  await found.restore();
  expect(remoteRecord(drive)!.bookPositionMs).toBe(pos);
  vi.restoreAllMocks();
});

test('the file holds no key and no token', async () => {
  const { file } = await used(new FakeDrive(), newDevice('A'));
  const text = await file.text();
  expect(text).not.toMatch(/seeded-|test-secret|test-client/);
});
