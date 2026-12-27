// @vitest-environment jsdom
/**
 * Plan 1.1 Task 5 (moved here from Task 2): a downloaded book is still there,
 * and still counts as downloaded, after relaunching with no network.
 */
import { get } from 'svelte/store';
import { expect, it } from 'vitest';
import { CHUNK_BYTES } from '../../src/platform/web/downloads';
import { downloadedIds, indexEntries, library, libraryStatus, progressByBook } from '../../src/ui/stores/app';
import { continueBook } from '../../src/ui/libraryView';
import { BOOK, CREDS, bootDevice, newDevice, openPlain, tokens, totalMs } from './devices';
import { FakeDrive } from './fakeDrive';
import { MemFs, bootTestApp } from './harness';

it('relaunch offline shows downloaded books', async () => {
  const drive = new FakeDrive();
  // Three chunks. At its full 800 MB `MemFs`, which copies the file for each chunk, takes half a minute.
  drive.getFileRecord(BOOK)!.size = String(2.5 * CHUNK_BYTES);
  const device = newDevice('A');
  const fileSinks = new MemFs();
  await bootDevice(drive, device); // first run: pick the folder, build the library
  const app = await bootTestApp({ drive, kv: device.kv, credentials: CREDS, tokens: tokens(), fileSinks });
  await app.ctx.downloads.download(get(library).books[BOOK]!);
  expect(get(downloadedIds).has(BOOK)).toBe(true);

  drive.offline = true;
  await bootTestApp({ drive, kv: device.kv, credentials: CREDS, tokens: tokens(), fileSinks });
  expect(get(library).books[BOOK]).toBeDefined();
  expect(get(downloadedIds).has(BOOK)).toBe(true);
  expect(get(libraryStatus)).toBe('offline');
});

it('offline relaunch keeps the Continue hero, progress and Finished', async () => {
  const drive = new FakeDrive();
  const device = newDevice('A');
  const app = await bootDevice(drive, device);
  await app.ctx.loadProgress();
  await openPlain(app);
  const pos = Math.round(totalMs() * 0.4);
  await app.ctx.controller.seekBook(pos);
  await app.ctx.controller.saveNow();
  const other = Object.keys(get(library).books).find((id) => id !== BOOK)!;
  await app.ctx.services.markFinished(other, true);
  await app.ctx.sync.flush();
  await app.ctx.loadProgress();

  drive.offline = true;
  await bootTestApp({ drive, kv: device.kv, credentials: CREDS, tokens: tokens() });
  const view = get(progressByBook);
  expect(view[BOOK]?.bookPositionMs).toBe(pos);
  expect(view[other]?.finished).toBe(true);
  const cont = continueBook({ library: get(library), index: get(indexEntries), progress: view, downloaded: get(downloadedIds) });
  expect(cont?.id).toBe(BOOK);
});
