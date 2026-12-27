// @vitest-environment jsdom
/**
 * Plan 1.2 Task 8 — startup renders from cache; network work runs after.
 */
import { get } from 'svelte/store';
import { beforeEach, expect, it, vi } from 'vitest';
import { coverUrls, indexEntries, library, libraryStatus, progressByBook } from '../../src/ui/stores/app';
import { BOOK, CREDS, bootDevice, newDevice, openPlain, tokens, totalMs, type Device } from './devices';
import { ids } from '../fixtures/library-tree';
import { FakeDrive } from './fakeDrive';
import { bootTestApp } from './harness';

let urls = 0;
beforeEach(() => void Object.assign(URL, { createObjectURL: () => `blob:${++urls}` }));

/** Holds every Drive request (once armed) until `release()`. Patch before boot. */
function holdAll(drive: FakeDrive) {
  const inner = drive.fetch;
  let armed = false;
  let held = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  Object.defineProperty(drive, 'fetch', {
    value: (async (input, init) => {
      if (armed) {
        held++;
        await gate;
      }
      return inner(input, init);
    }) as typeof fetch,
  });
  return { arm: () => (armed = true), held: () => held, release: () => release() };
}

async function seededDevice(drive: FakeDrive) {
  const device = newDevice('A');
  const app = await bootDevice(drive, device);
  await openPlain(app);
  const pos = Math.round(totalMs() * 0.3);
  await app.ctx.controller.seekBook(pos);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  await app.ctx.loadProgress();
  return { device, pos };
}

it('with a cached library, startAppWith resolves and the library store is filled while every Drive request is held', async () => {
  const drive = new FakeDrive();
  const { device, pos } = await seededDevice(drive);
  const hold = holdAll(drive);
  hold.arm();
  const booting = bootTestApp({ drive, kv: device.kv, credentials: CREDS, tokens: tokens(), awaitNetwork: false });
  const result = await Promise.race([booting, new Promise((r) => setTimeout(() => r('timeout'), 2000))]);
  expect(result).not.toBe('timeout');
  expect(get(library).books[BOOK]).toBeDefined();
  expect(get(progressByBook)[BOOK]?.bookPositionMs).toBe(pos);
  expect(get(libraryStatus)).toBe('refreshing');
  hold.release();
  await (result as Awaited<typeof booting>).ctx.startupNetwork();
  expect(hold.held()).toBeGreaterThan(0);
});

it('the network refresh still runs and updates the library after startup', async () => {
  const drive = new FakeDrive();
  const { device } = await seededDevice(drive);
  drive.renameFile(BOOK, 'Tress, Renamed.m4b');
  const app = await bootTestApp({ drive, kv: device.kv, credentials: CREDS, tokens: tokens(), awaitNetwork: false });
  expect(get(library).books[BOOK]?.title).toBe('Tress of the Emerald Sea');
  await app.ctx.startupNetwork();
  expect(get(library).books[BOOK]?.title).toBe('Tress, Renamed');
  expect(get(libraryStatus)).toBe('ok');
});

/** Has a cover file of its own. */
const ALLOY = ids.alloy;

/** Starts Bard on a device that was used before, while Drive answers nothing. */
async function startHeld(drive: FakeDrive, device: Device) {
  const hold = holdAll(drive);
  hold.arm();
  const { ctx } = await bootTestApp({ drive, kv: device.kv, credentials: CREDS, tokens: tokens(), awaitNetwork: false });
  return async () => {
    hold.release();
    await ctx.startupNetwork();
  };
}

it('the covers kept on the device show while every Drive request is held, and stay when Drive answers', async () => {
  const drive = new FakeDrive();
  const device = newDevice('A');
  await bootDevice(drive, device);
  await vi.waitFor(() => expect(get(coverUrls)[ALLOY]).toBeDefined());
  const release = await startHeld(drive, device);
  await vi.waitFor(() => expect(get(coverUrls)[ALLOY]).toBeDefined());
  const before = get(coverUrls)[ALLOY];
  await release();
  await vi.waitFor(() => expect(get(libraryStatus)).toBe('ok'));
  await new Promise((r) => setTimeout(r, 100));
  expect(get(coverUrls)[ALLOY]).toBe(before);
});

it('what another device read of a book shows at the next start, before Drive answers', async () => {
  const drive = new FakeDrive();
  const a = await bootDevice(drive, newDevice('A'));
  await openPlain(a);
  await a.ctx.index.save();
  const b = newDevice('B');
  await bootDevice(drive, b);
  const release = await startHeld(drive, b);
  expect(get(indexEntries)[BOOK]?.parts.length).toBeGreaterThan(0);
  await release();
});

it('a start with books that are all known tells the screens of them once, not of each', async () => {
  const drive = new FakeDrive();
  const { device } = await seededDevice(drive);
  const count = Object.keys(get(library).books).length;
  await vi.waitFor(() => expect(Object.keys(get(indexEntries))).toHaveLength(count), 5_000); // it waits while a book is opened
  const app = await bootDevice(drive, device);
  await app.ctx.index.save();
  const again = await bootTestApp({ drive, kv: device.kv, credentials: CREDS, tokens: tokens(), awaitNetwork: false });
  let changes = -1;
  const stop = indexEntries.subscribe(() => changes++);
  const covers = vi.spyOn(again.ctx.books, 'showCover');
  await again.ctx.startupNetwork();
  await vi.waitFor(() => expect(covers).toHaveBeenCalledTimes(count)); // each was looked at
  stop();
  expect(count).toBeGreaterThan(5);
  expect(changes).toBeLessThan(5);
});

it('the covers of the library wait while a book is opened, but not the cover of that book', async () => {
  const drive = new FakeDrive();
  const first = await bootDevice(drive, newDevice('A'));
  first.ctx.primeCovers();
  await vi.waitFor(() => expect(get(coverUrls)[ALLOY]).toBeDefined());
  const book = get(library).books[ALLOY]!;
  const app = await bootDevice(drive, newDevice('B'));
  coverUrls.set({});
  const opening = app.ctx.openBook(book);
  const load = vi.spyOn(app.ctx.index, 'ensure');
  app.ctx.primeCovers();
  await opening;
  await vi.waitFor(() => expect(get(coverUrls)[ALLOY]).toBeDefined());
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(load.mock.calls.filter(([b]) => b.id !== ALLOY)).toEqual([]);
  await vi.waitFor(() => expect(load.mock.calls.some(([b]) => b.id !== ALLOY)).toBe(true), 4_000);
});
