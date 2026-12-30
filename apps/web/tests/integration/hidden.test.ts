// @vitest-environment jsdom
/** Hidden books: the same on every device, out of all lists, and nothing of them is lost. */
import { get } from 'svelte/store';
import { expect, test, vi } from 'vitest';
import { continueBook } from '../../src/ui/libraryView';
import { trayBook } from '../../src/ui/tray';
import { controllerState, downloadedIds, hiddenBooks, indexEntries, justHidden, library, openAndShow, progressByBook, shownLibrary } from '../../src/ui/stores/app';
import { BOOK, bootDevice, newDevice, openPlain, remoteRecord, totalMs } from './devices';
import { FakeDrive } from './fakeDrive';

const cont = () => continueBook({ library: get(shownLibrary), index: get(indexEntries), progress: get(progressByBook), downloaded: get(downloadedIds) })?.id;

test('hidden here, it is hidden on another device from its first screen on, and comes back with its place', async () => {
  const drive = new FakeDrive();
  const [a, b] = [newDevice('A'), newDevice('B')];
  let app = await bootDevice(drive, a);
  await openPlain(app);
  const pos = Math.round(totalMs() * 0.4);
  await app.ctx.controller.seekBook(pos);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  expect(cont()).toBe(BOOK);
  await app.ctx.services.setHidden([BOOK], true);
  expect([cont(), get(shownLibrary).books[BOOK]]).toEqual([undefined, undefined]);
  expect(get(library).books[BOOK]).toBeDefined();
  await app.ctx.hidden.sync();

  app = await bootDevice(drive, b);
  await vi.waitFor(() => expect(get(hiddenBooks).has(BOOK)).toBe(true));
  drive.offline = true;
  app = await bootDevice(drive, b);
  expect(get(shownLibrary).books[BOOK]).toBeUndefined();
  drive.offline = false;
  await app.ctx.services.setHidden([BOOK], false);
  await app.ctx.hidden.sync();
  expect(cont()).toBe(BOOK);

  app = await bootDevice(drive, a);
  await vi.waitFor(() => expect(get(shownLibrary).books[BOOK]).toBeDefined());
  expect(remoteRecord(drive)!.bookPositionMs).toBe(pos);
});

test('one that plays is paused, and the small players let go of it; Undo brings all back', async () => {
  const app = await bootDevice(new FakeDrive(), newDevice('A'));
  await openAndShow(get(library).books[BOOK]!);
  await vi.waitFor(() => expect(app.player.calls).toContain('play'));
  app.player.emitState('playing');
  expect(get(controllerState)!.playing).toBe(true);
  expect(get(trayBook)?.bookId).toBe(BOOK);
  const hiding = app.ctx.services.setHidden([BOOK], true);
  await vi.waitFor(() => expect(app.player.calls).toContain('pause'));
  app.player.emitState('paused');
  await hiding;
  expect(get(controllerState)!.playing).toBe(false);
  expect(get(trayBook)).toBeNull();
  await app.ctx.services.setHidden(get(justHidden)!.ids, false);
  expect([get(justHidden), get(trayBook)?.bookId]).toEqual([null, BOOK]);
});
