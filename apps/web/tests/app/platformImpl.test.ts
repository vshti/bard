// @vitest-environment jsdom
/**
 * Plan 3.1 Task 2: the composition root and the app context name interfaces,
 * never web classes, so another platform can supply its own.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { get } from 'svelte/store';
import { afterEach, expect, it, vi } from 'vitest';
import { webPlatform } from '../../src/app/web';
import { library, resetAppContext, streamingAvailable } from '../../src/ui/stores/app';
import { BOOK, CREDS, bootDevice, newDevice, tokens } from '../integration/devices';
import { FakeDrive } from '../integration/fakeDrive';
import { bootTestApp } from '../integration/harness';

afterEach(() => {
  resetAppContext();
  vi.unstubAllGlobals();
});

it.each(['src/app/compose.ts', 'src/ui/stores/app.ts'])('%s imports nothing from platform/web', (file) => {
  const source = readFileSync(join(process.cwd(), file), 'utf8');
  expect(source.match(/['"][^'"\n]*platform\/web\/[^'"\n]*['"]/g)).toBeNull();
});

it('compose.ts has no default platform: it does not import the web one', () => {
  const source = readFileSync(join(process.cwd(), 'src/app/compose.ts'), 'utf8');
  expect(source).not.toMatch(/['"]\.\/web['"]/);
});

it('an app without a service worker opens a book without waiting for one', async () => {
  const drive = new FakeDrive();
  const device = newDevice('A');
  await bootDevice(drive, device); // picks the folder and builds the library
  // A service worker that never gets ready: waiting for it would time out.
  const touched: string[] = [];
  vi.stubGlobal(
    'navigator',
    new Proxy(navigator, {
      has: (target, key) => key === 'serviceWorker' || key in target,
      get: (target, key) => {
        if (key === 'serviceWorker') {
          touched.push(key);
          return { ready: new Promise(() => {}), controller: null, addEventListener() {}, removeEventListener() {} };
        }
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  );

  const { ctx, player } = await bootTestApp({
    drive,
    kv: device.kv,
    credentials: CREDS,
    tokens: tokens(),
    platform: { usesServiceWorker: false },
    awaitReady: undefined, // the production wait, not the harness's stand-in
  });
  streamingAvailable.set(false); // and nothing may require it

  const opened = await ctx.openBook(get(library).books[BOOK]!);

  expect(opened.kind).toBe('none'); // opened: the book has no saved place yet
  expect(player.loaded).not.toBeNull();
  expect(touched).toEqual([]);
});

it('the web platform asks for credentials and can download', async () => {
  const drive = new FakeDrive();
  const { ctx } = await bootTestApp({ drive, platform: webPlatform });
  expect(ctx.auth.needsCredentials).toBe(true);
  expect(ctx.downloads.available).toBe(true);
});
