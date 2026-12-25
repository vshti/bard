// @vitest-environment jsdom
/**
 * Plan 1.2 Task 0: the composition root takes a `PlatformImpl`, so Tauri and
 * Capacitor can supply their own player, store, downloads and auth without
 * forking the web wiring.
 */
import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { startAppWith } from '../../src/app/compose';
import { webPlatform } from '../../src/app/web';
import { resetAppContext } from '../../src/ui/stores/app';
import { FakeDrive } from '../integration/fakeDrive';
import { FakePlayer } from '../fakes/fakePlayer';
import { freshIndexedDB } from '../integration/harness';
import { MemFs } from '../fakes/memFs';

afterEach(() => {
  resetAppContext();
  vi.unstubAllGlobals();
});

it('startAppWith accepts a custom PlatformImpl (fake player factory is used)', async () => {
  vi.stubGlobal('crypto', webcrypto);
  freshIndexedDB();
  resetAppContext();
  const drive = new FakeDrive();
  const player = new FakePlayer();
  const createPlayer = vi.fn(() => player);

  const ctx = await startAppWith({
    platform: { ...webPlatform, createPlayer },
    deps: { fetchFn: drive.fetch, fileSinks: new MemFs() },
    awaitReady: async () => {},
  });

  expect(createPlayer).toHaveBeenCalledTimes(1);
  // The controller registers its Media Session handlers on the player it was given.
  expect(player.handlers).not.toBeNull();
  expect(ctx.controller).toBeDefined();
});
