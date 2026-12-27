// @vitest-environment jsdom
/**
 * Plan 1.1 Task 1 — incremental refresh integration tests.
 *
 * The second launch must refresh incrementally through
 * `changes.list?pageToken=…` (FakeDrive answers 400 `Required parameter:
 * pageToken` to anything else, so a `syncToken`-sending client cannot pass),
 * and a stale stored token must self-heal into a full scan instead of
 * stranding the library (finding #3 + A4).
 */
import { get } from 'svelte/store';
import { expect, it } from 'vitest';
import { TREES_KEY, type KeptTrees } from '../../src/core/library/scan';
import { IdbStore } from '../../src/platform/web/storage';
import { library } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { FakeDrive } from './fakeDrive';
import { bootTestApp } from './harness';

const CREDS = { clientId: 'test-client', clientSecret: 'test-secret' };

const tokens = () => ({
  accessToken: 'seeded-access',
  expiresAt: Date.now() + 3_600_000,
  refreshToken: 'seeded-refresh',
});

it('second launch performs an incremental refresh via changes.list?pageToken=…', async () => {
  // One shared kv store across both launches: the cached tree and changes
  // token survive, exactly like a real relaunch.
  const kv = new IdbStore();
  const drive = new FakeDrive();

  const first = await bootTestApp({ drive, kv, credentials: CREDS, tokens: tokens() });
  await first.ctx.setRootId(ids.root);
  expect(await first.ctx.refreshLibrary()).toBe(true); // first run: full scan

  // The user trashes a book on another device between launches.
  drive.trashFile('f-tww');

  const second = await bootTestApp({ drive, kv, credentials: CREDS, tokens: tokens() });
  // The signed-in boot refreshes on its own: the trashed book is gone and the
  // rest of the library is intact. (Positive control: a failed refresh would
  // leave the store empty after the harness reset, not merely unchanged.)
  const lib = get(library);
  expect(lib.books['f-tww']).toBeUndefined();
  expect(lib.books['f-tress']).toBeDefined();
  expect(lib.books['f-alloy']).toBeDefined();
  // Every changes.list call carried a pageToken and never a syncToken.
  const changesCalls = drive.requests.filter((r) => r.url.includes('/changes?'));
  expect(changesCalls.length).toBeGreaterThan(0);
  for (const r of changesCalls) {
    const u = new URL(r.url);
    expect(u.searchParams.get('pageToken')).toBeTruthy();
    expect(u.searchParams.has('syncToken')).toBe(false);
  }
});

it('a stale changes token self-heals into a full scan', async () => {
  const kv = new IdbStore();
  const drive = new FakeDrive();
  const app = await bootTestApp({ drive, kv, credentials: CREDS, tokens: tokens() });
  await app.ctx.setRootId(ids.root);
  expect(await app.ctx.refreshLibrary()).toBe(true);

  // A token Drive no longer knows (e.g. the library sat idle past its life).
  await kv.set(TREES_KEY, { ...(await kv.get<KeptTrees>(TREES_KEY))!, token: 'stale-token' });
  // A real change lands at the same time, so a self-healing full scan must
  // pick it up — re-serving the cached tree would not.
  drive.trashFile('f-tww');

  await expect(app.ctx.refreshLibrary()).resolves.toBe(true);
  const lib = get(library);
  expect(lib.books['f-tww']).toBeUndefined();
  expect(lib.books['f-tress']).toBeDefined();
  // The token was re-issued and is usable again.
  const fresh = (await kv.get<KeptTrees>(TREES_KEY))!.token;
  expect(fresh).toBeTruthy();
  expect(fresh).not.toBe('stale-token');
});