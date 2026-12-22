// @vitest-environment jsdom
/**
 * Plan 1.1 Task 2 — the library always shows (findings #4, #22).
 *
 * The library store must be built from the cached tree on every launch,
 * whether or not Drive reports changes, and whether or not Drive is
 * reachable at all. Choosing "My Drive" as the root stores the real folder
 * id, never the `root` alias (A4).
 */
import { get } from 'svelte/store';
import { expect, it } from 'vitest';
import { IdbStore } from '../../src/platform/web/storage';
import { authState, library, libraryStatus } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { FakeDrive, MY_DRIVE_ID } from './fakeDrive';
import { bootTestApp } from './harness';

const CREDS = { clientId: 'test-client', clientSecret: 'test-secret' };
const tokens = () => ({
  accessToken: 'seeded-access',
  expiresAt: Date.now() + 3_600_000,
  refreshToken: 'seeded-refresh',
});

async function firstLaunch(kv: IdbStore, drive: FakeDrive): Promise<string[]> {
  const app = await bootTestApp({ drive, kv, credentials: CREDS, tokens: tokens() });
  await app.ctx.setRootId(ids.root);
  expect(await app.ctx.refreshLibrary()).toBe(true);
  return Object.keys(get(library).books).sort();
}

it('relaunch with no Drive changes shows the same library', async () => {
  const kv = new IdbStore();
  const drive = new FakeDrive();
  const before = await firstLaunch(kv, drive);
  expect(before.length).toBeGreaterThan(0);

  await bootTestApp({ drive, kv, credentials: CREDS, tokens: tokens() });
  expect(Object.keys(get(library).books).sort()).toEqual(before);
  expect(get(libraryStatus)).toBe('ok');
});

it('relaunch offline shows the cached library and marks the status offline', async () => {
  const kv = new IdbStore();
  const drive = new FakeDrive();
  const before = await firstLaunch(kv, drive);

  drive.offline = true;
  await bootTestApp({ drive, kv, credentials: CREDS, tokens: tokens() });
  expect(Object.keys(get(library).books).sort()).toEqual(before);
  expect(get(libraryStatus)).toBe('offline');
});

it('an expired sign-in still shows the cached library', async () => {
  const kv = new IdbStore();
  const drive = new FakeDrive();
  const before = await firstLaunch(kv, drive);

  // Access token expired and Google rejects the refresh token (unknown to FakeDrive).
  await bootTestApp({
    drive,
    kv,
    credentials: CREDS,
    tokens: { accessToken: 'old', expiresAt: Date.now() - 1000, refreshToken: 'revoked' },
  });
  expect(Object.keys(get(library).books).sort()).toEqual(before);
  expect(get(authState)).not.toBe('signed-in');
});

it('choosing My Drive stores the real root id, never the alias', async () => {
  const drive = new FakeDrive();
  const app = await bootTestApp({ drive, credentials: CREDS, tokens: tokens() });
  await app.ctx.setRootId('root');
  expect(app.ctx.getRootId()).toBe(MY_DRIVE_ID);
});
