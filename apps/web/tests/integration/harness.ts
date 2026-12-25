/**
 * Integration harness (plan 1.1 Task 0).
 *
 * `bootTestApp()` runs the real app graph — `startAppWith` → `bootstrap` →
 * stores — against a `FakeDrive`, faking only what the browser would
 * normally provide: the network (`fetch`), OPFS, the audio element, and the
 * service worker. IndexedDB is the real `idb` code path on fake-indexeddb
 * with a fresh factory per boot (no state leaks between boots in one file);
 * pass `kv` to inject a different local store.
 *
 * Requires the jsdom environment (`// @vitest-environment jsdom`): the cover
 * cache uses `URL.createObjectURL` and `auth` uses `sessionStorage`/
 * `BroadcastChannel`, and fake-indexeddb's scheduling relies on escaping to
 * the outer realm's `setImmediate`, which only works there.
 *
 * Timers: real timers by default. `fakeTimers: true` installs fake timers
 * **without** `setImmediate` — sinon's default `toFake` list fakes
 * `setImmediate`, and fake-indexeddb schedules its IndexedDB callbacks
 * through it, so a bare `vi.useFakeTimers()` hangs every DB operation
 * (verified empirically; see docs/decisions.md).
 */
import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { vi } from 'vitest';
import type {
  Credentials,
  KeyValueStore,
} from '../../src/platform/types';
import { TokenStore, type StoredTokens } from '../../src/platform/web/tokenStore';
import {
  authState,
  controllerState,
  coverUrls,
  DEFAULT_SETTINGS,
  downloadStates,
  downloadedIds,
  indexEntries,
  library,
  openResult,
  positionMove,
  progressByBook,
  resetAppContext,
  settings,
  startAppWith,
  type AppContext,
} from '../../src/ui/stores/app';
import type { PlatformImpl } from '../../src/app/compose';
import { webPlatform } from '../../src/app/web';
import { SETTINGS_KEY } from '../../src/app/settingsSync';
import type { Settings } from '../../src/core/sync/settingsStore';
import { IdbStore } from '../../src/platform/web/storage';
import type { FakeDrive } from './fakeDrive';
import { FakePlayer } from '../fakes/fakePlayer';
import { MemFs } from '../fakes/memFs';

export { MemFs };

export interface BootOptions {
  drive: FakeDrive;
  /** Plan 1.2 Task 8: wait for `ctx.startupNetwork()` before returning (default true). */
  awaitNetwork?: boolean;
  /** Local key-value store (default: fresh `IdbStore` on fake-indexeddb). */
  kv?: KeyValueStore;
  /** Pre-seed OAuth client credentials before boot (default: none). */
  credentials?: Credentials;
  /** Pre-seed the auth database before boot (default: none — first run). */
  tokens?: StoredTokens;
  /** Clock stamped onto sync records (default: system clock). */
  now?: () => Date;
  /** Filesystem for downloads (default: fresh `MemFs`). */
  fileSinks?: MemFs;
  /** Player (default: fresh `FakePlayer`). */
  player?: FakePlayer;
  /** Plan 1.5: laid over the settings in Drive and in the local cache before boot. */
  settings?: Partial<Settings>;
  /** OAuth callback URL processed during boot (default: none). */
  callbackUrl?: string;
  /** Install fake timers minus `setImmediate` (default: real timers). */
  fakeTimers?: boolean;
  /** The player that `platform` makes, in place of a `FakePlayer`. */
  ownPlayer?: boolean;
  /** Laid over the web platform (default: the web platform as it is). */
  platform?: Partial<PlatformImpl>;
  /**
   * Replaces the service-worker wait (default: resolves at once, as 'ready').
   * Passing `undefined` leaves the production wait in place.
   */
  awaitReady?: () => Promise<'ready' | 'reloading' | 'unavailable' | void>;
}

export interface BootedApp {
  ctx: AppContext;
  player: FakePlayer;
  fileSinks: MemFs;
  /** URLs `auth.signIn()` was asked to navigate to. */
  navUrls: string[];
}

/**
 * Swap in a brand-new IndexedDB factory so nothing leaks between boots in
 * one test file. `bootTestApp` calls it; tests that boot via `startApp()`
 * directly (no harness) must call it first.
 */
export function freshIndexedDB(): void {
  (globalThis as unknown as { indexedDB: unknown }).indexedDB = new IDBFactory();
}

export async function bootTestApp(opts: BootOptions): Promise<BootedApp> {
  if (opts.fakeTimers) {
    // `setImmediate` stays real — fake-indexeddb needs it (see file header).
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
  }

  // PKCE needs a working WebCrypto; node's is deterministic and always present.
  vi.stubGlobal('crypto', webcrypto);
  // jsdom has no object URLs; the cover cache uses them.
  const urlCtor = URL as unknown as {
    createObjectURL?: (blob: Blob) => string;
    revokeObjectURL?: (url: string) => void;
  };
  urlCtor.createObjectURL ??= () => 'blob:fake';
  urlCtor.revokeObjectURL ??= () => {};
  // Fresh IndexedDB per boot: no state leaks between boots in one file.
  freshIndexedDB();

  // Seed auth state into the fresh database (before boot reads it).
  if (opts.credentials) await new TokenStore().setCredentials(opts.credentials);
  if (opts.tokens) await new TokenStore().setTokens(opts.tokens);

  if (opts.settings) await seedSettings(opts.drive, opts.kv ?? new IdbStore(), opts.settings);

  // Store singletons back to initial values so assertions start clean.
  resetAppContext();
  library.set({ rootId: '', books: {}, series: {}, top: [] });
  indexEntries.set({});
  progressByBook.set({});
  downloadedIds.set(new Set());
  authState.set('no-credentials');
  controllerState.set(null);
  settings.set({ ...DEFAULT_SETTINGS });
  coverUrls.set({});
  downloadStates.set({});
  openResult.set(null);
  positionMove.set(null);

  const fileSinks = opts.fileSinks ?? new MemFs();
  const player = opts.player ?? new FakePlayer();
  const navUrls: string[] = [];

  const ctx = await startAppWith({
    platform: { ...webPlatform, ...opts.platform },
    deps: {
      fetchFn: opts.drive.fetch,
      kv: opts.kv,
      fileSinks,
      player: opts.ownPlayer ? undefined : player,
      navigate: (url) => navUrls.push(url),
      now: opts.now,
    },
    callbackUrl: opts.callbackUrl,
    // No service worker in tests; `ensureServiceWorker` is replaced.
    awaitReady: 'awaitReady' in opts ? opts.awaitReady : async () => {},
  });
  // Plan 1.2 Task 8: startup resolves from cache; most tests want the
  // network work done too, as before. `awaitNetwork: false` skips the wait.
  if (opts.awaitNetwork !== false) await ctx.startupNetwork?.();

  return { ctx, player, fileSinks, navUrls };
}

async function seedSettings(drive: FakeDrive, kv: KeyValueStore, over: Partial<Settings>): Promise<void> {
  const file = drive.appData('settings.json');
  const inDrive = { ...DEFAULT_SETTINGS, ...(file ? (JSON.parse(file.text) as Settings) : {}), ...over };
  if (file) drive.writeAppData('settings.json', JSON.stringify(inDrive));
  else drive.addFile('appDataFolder', { name: 'settings.json', text: JSON.stringify(inDrive) });
  await kv.set(SETTINGS_KEY, { ...inDrive, ...(await kv.get<Settings>(SETTINGS_KEY)), ...over });
}
