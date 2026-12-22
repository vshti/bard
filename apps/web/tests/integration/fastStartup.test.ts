// @vitest-environment jsdom
/**
 * Plan 1.2 Task 8 — startup renders from cache; network work runs after.
 */
import { get } from 'svelte/store';
import { expect, it } from 'vitest';
import { library, libraryStatus, progressByBook } from '../../src/ui/stores/app';
import { BOOK, CREDS, bootDevice, newDevice, openPlain, tokens, totalMs } from './devices';
import { FakeDrive } from './fakeDrive';
import { bootTestApp } from './harness';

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
