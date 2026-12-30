// @vitest-environment jsdom
/**
 * Plan 1.1 Task 4 — sync wiring (findings #1, #7, #10).
 *
 * Saving must actually reach Drive without anyone calling `flush()` by hand:
 * after saves, on pause, on page hide, and at startup. Coming back to the
 * foreground re-checks the open book, and the UI's progress map stays live.
 */
import { chosenBooks, EVERYTHING, LIBRARY_ORDER } from '../../src/ui/libraryChoice';
import { get } from 'svelte/store';
import { afterEach, expect, it, vi } from 'vitest';
import {
  controllerState,
  indexEntries,
  library,
  openResult,
  progressByBook,
  downloadedIds,
  streamingAvailable,
  STREAMING_UNAVAILABLE_MESSAGE,
} from '../../src/ui/stores/app';
import { ASK, BOOK, bootDevice, newDevice, openPlain, remoteRecord, placeAt, totalMs } from './devices';
import { FakeDrive } from './fakeDrive';

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

it('listening then pausing results in progress/<id>.json in Drive with that position', async () => {
  const drive = new FakeDrive();
  const app = await bootDevice(drive, newDevice('A'));
  await openPlain(app);
  app.player.emitState('playing');
  const pos = Math.round(totalMs() * 0.3);
  await app.ctx.controller.seekBook(pos);
  app.player.emitState('paused');
  await vi.waitFor(() => expect(remoteRecord(drive)?.bookPositionMs).toBe(pos));
});

it('pagehide saves and flushes', async () => {
  const drive = new FakeDrive();
  const app = await bootDevice(drive, newDevice('A'));
  await openPlain(app);
  app.player.emitState('playing');
  const pos = Math.round(totalMs() * 0.45);
  await app.ctx.controller.seekBook(pos);
  window.dispatchEvent(new Event('pagehide'));
  await vi.waitFor(() => expect(remoteRecord(drive)?.bookPositionMs).toBe(pos));
});

it('hiding the page saves and flushes', async () => {
  const drive = new FakeDrive();
  const app = await bootDevice(drive, newDevice('A'));
  await openPlain(app);
  app.player.emitState('playing');
  const pos = Math.round(totalMs() * 0.55);
  await app.ctx.controller.seekBook(pos);
  setVisibility('hidden');
  await vi.waitFor(() => expect(remoteRecord(drive)?.bookPositionMs).toBe(pos));
});

it('a write queued while offline is flushed at the next startup', async () => {
  const drive = new FakeDrive();
  const device = newDevice('A');
  let app = await bootDevice(drive, device);
  await openPlain(app);
  drive.offline = true;
  const pos = Math.round(totalMs() * 0.2);
  await app.ctx.controller.seekBook(pos);
  await app.ctx.controller.saveNow();
  drive.offline = false;
  expect(remoteRecord(drive)).toBeNull();

  app = await bootDevice(drive, device);
  await vi.waitFor(() => expect(remoteRecord(drive)?.bookPositionMs).toBe(pos));
});

it('device B sees device A’s position after coming back to the foreground', async () => {
  const drive = new FakeDrive();
  const app = await bootDevice(drive, newDevice('B'), ASK);
  await openPlain(app);
  await app.ctx.controller.seekBook(Math.round(totalMs() * 0.1));
  await app.ctx.controller.saveNow();
  await vi.waitFor(() => expect(remoteRecord(drive)).not.toBeNull());

  // While B is in the background, another device moves far ahead.
  setVisibility('hidden');
  const theirs = {
    ...remoteRecord(drive)!,
    ...placeAt(Math.round(totalMs() * 0.9)),
    deviceId: 'dev-a',
    deviceName: 'A',
    updatedAt: new Date(Date.now() + 60_000).toISOString(),
  };
  drive.writeAppData(`progress/${BOOK}.json`, JSON.stringify(theirs));

  setVisibility('visible');
  await vi.waitFor(() => expect(get(openResult)?.kind).toBe('other-device'));
  expect(get(controllerState)!.awaitingDecision).toBe(true);
});

it('marking finished moves the book to the Finished filter immediately', async () => {
  const drive = new FakeDrive();
  const app = await bootDevice(drive, newDevice('A'));
  await openPlain(app);
  await app.ctx.controller.markFinished(true);
  await vi.waitFor(() => expect(get(progressByBook)[BOOK]?.finished).toBe(true));
  const finished = chosenBooks(
    {
      tags: {},
      library: get(library),
      index: get(indexEntries),
      progress: get(progressByBook),
      downloaded: get(downloadedIds),
    },
    { ...EVERYTHING, status: 'finished' },
    '',
    LIBRARY_ORDER,
  ).map((b) => b.id);
  expect(finished).toContain(BOOK);
  await vi.waitFor(() => expect(remoteRecord(drive)?.finished).toBe(true));
});

it('bookmarks reach Drive without a manual flush', async () => {
  const drive = new FakeDrive();
  const app = await bootDevice(drive, newDevice('A'));
  await openPlain(app);
  await app.ctx.sync.saveBookmarks(BOOK, [
    { id: 'bm1', bookPositionMs: 5000, note: 'here', createdAt: new Date().toISOString() },
  ]);
  await vi.waitFor(() => expect(drive.appData(`bookmarks/${BOOK}.json`)?.text).toContain('bm1'));
});

it('without a service worker, opening a book is refused with the reason (plan 1.1 Task 6)', async () => {
  const drive = new FakeDrive();
  const app = await bootDevice(drive, newDevice('A'));
  streamingAvailable.set(false);
  try {
    await expect(app.ctx.openBook(get(library).books[BOOK]!)).rejects.toThrow(STREAMING_UNAVAILABLE_MESSAGE);
    expect(app.player.calls).not.toContain('load');
  } finally {
    streamingAvailable.set(true);
  }
});
