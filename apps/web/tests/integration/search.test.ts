// @vitest-environment jsdom
/** The search from anywhere, in the whole app: bookmarks of every book and device, and going to one. */
import { get } from 'svelte/store';
import { afterEach, expect, it, vi } from 'vitest';
import { controllerState, jumpOffer, library, openAndShow, openResult } from '../../src/ui/stores/app';
import { BOOK, bootDevice, newDevice, openPlain, remoteRecord, totalMs } from './devices';
import { FakeDrive } from './fakeDrive';

afterEach(() => void (location.hash = ''));

it('finds what another device has marked, also without having opened that book here, and stores nothing by it', async () => {
  const drive = new FakeDrive();
  const a = await bootDevice(drive, newDevice('A'));
  await openPlain(a);
  await a.ctx.services.addBookmark(BOOK, 60_000, 'the lamp');
  const [gone] = await a.ctx.services.addBookmark(BOOK, 90_000, 'taken away');
  await a.ctx.services.deleteBookmark(BOOK, (await a.ctx.services.loadBookmarks(BOOK)).find((m) => m.note === 'taken away')!.id);
  expect(gone).toBeDefined();
  await vi.waitFor(() => expect(JSON.parse(drive.appData(`bookmarks/${BOOK}.json`)!.text).bookmarks.some((b: { deleted?: boolean }) => b.deleted)).toBe(true));

  const b = await bootDevice(drive, newDevice('B'));
  expect(await b.ctx.services.everyBookmark()).toEqual([]);
  const found = await b.ctx.services.everyBookmark({ alsoDrive: true });
  expect(found.map((m) => [m.bookId, m.mark.note])).toEqual([[BOOK, 'the lamp']]);
  expect(await b.ctx.local.keys('bookmarks/')).toEqual([]);
  expect((await b.ctx.services.everyBookmark()).length).toBe(1); // kept until Bard closes
});

it('goes to a bookmark, with a way back', async () => {
  const drive = new FakeDrive();
  const app = await bootDevice(drive, newDevice('A'));
  await openPlain(app);
  const mark = Math.round(totalMs() * 0.7);
  const at = Math.round(totalMs() * 0.2);
  const [m] = await app.ctx.services.addBookmark(BOOK, mark);
  await app.ctx.controller.seekBook(at);
  app.player.emitState('playing');
  await openAndShow(get(library).books[BOOK]!, { as: 'listen', at: m });
  expect(get(controllerState)!.bookMs).toBe(mark);
  expect(location.hash).toBe('#/player');
  expect(get(openResult)).toBeNull();
  if (mark - at >= 60_000) expect(get(jumpOffer)).toMatchObject({ toMs: mark, backMs: at });
  app.player.emitState('paused');
  await vi.waitFor(() => expect(remoteRecord(drive)?.bookPositionMs).toBe(mark));
});
