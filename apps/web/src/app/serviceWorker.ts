/**
 * Service-worker gate (plan 1.2 Task 0, split out of `ui/stores/app.ts`).
 *
 * A10 + plan 1.1 Task 6: no `/stream/` or `/local/` URL is handed out until a
 * service worker controls the page.
 */
import { writable, type Writable } from 'svelte/store';

import { SW_RELOAD_KEY } from '../platform/web/storageKeys';
export const SW_TIMEOUT_MS = 5000;
export const SW_RELOAD_FLAG = SW_RELOAD_KEY;

export const STREAMING_UNAVAILABLE_MESSAGE =
  "Streaming isn't available in this browser window. Downloads and private windows may be restricted.";

/** Plan 1.1 Task 6: false when the service worker never took control (banner + refused playback). */
export const streamingAvailable: Writable<boolean> = writable(true);

/** Plan 1.2 Task 14 (m10): a new service worker took over this page; the toast offers a reload. */
export const updateReady: Writable<boolean> = writable(false);

export type SwResult = 'ready' | 'reloading' | 'unavailable';

/** Thrown by `openBook` when no service worker can serve audio URLs. */
export class StreamingUnavailableError extends Error {
  constructor() {
    super(STREAMING_UNAVAILABLE_MESSAGE);
    this.name = 'StreamingUnavailableError';
  }
}

/** What `waitForServiceWorker` needs from the browser (injected in tests). */
export interface SwEnv {
  serviceWorker?: {
    ready: Promise<unknown>;
    controller: unknown;
    addEventListener(type: 'controllerchange', fn: () => void): void;
    removeEventListener(type: 'controllerchange', fn: () => void): void;
  };
  session?: { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
  reload: () => void;
  timeoutMs?: number;
  /** How long to wait after `ready` for `clients.claim()` to set a controller. */
  claimWaitMs?: number;
}

/**
 * A10 + plan 1.1 Task 6 (#12, #25): wait for the service worker before
 * handing out `/stream/` or `/local/` URLs, so the first media fetch is
 * intercepted.
 * - `ready` racing a 5 s timeout: some private windows never settle it.
 * - `ready` but no controller (a hard reload bypasses the SW; on first
 *   install `clients.claim()` may lag): wait briefly for `controllerchange`,
 *   then reload once. A sessionStorage flag guarantees it never loops.
 */
export async function waitForServiceWorker(env: SwEnv): Promise<SwResult> {
  const sw = env.serviceWorker;
  if (!sw) return 'unavailable';
  const timeoutMs = env.timeoutMs ?? SW_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  const outcome = await Promise.race([sw.ready.then(() => 'ready' as const, () => 'timeout' as const), timedOut]);
  clearTimeout(timer);
  if (outcome === 'timeout') return 'unavailable';

  if (!sw.controller) {
    await new Promise<void>((resolve) => {
      const done = (): void => {
        sw.removeEventListener('controllerchange', done);
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(done, env.claimWaitMs ?? 1000);
      sw.addEventListener('controllerchange', done);
    });
  }
  if (sw.controller) {
    env.session?.removeItem(SW_RELOAD_FLAG);
    return 'ready';
  }
  if (env.session && env.session.getItem(SW_RELOAD_FLAG) === null) {
    env.session.setItem(SW_RELOAD_FLAG, '1');
    env.reload();
    return 'reloading';
  }
  return 'unavailable';
}

/**
 * Plan 1.2 Task 14 (m10): a `controllerchange` while a controller already
 * exists means a new version took over (`skipWaiting` + `clientsClaim`).
 * The first claim after install is not an update. Never reloads by itself.
 */
export function watchForUpdates(sw: NonNullable<SwEnv['serviceWorker']>): () => void {
  let hadController = !!sw.controller;
  const onChange = (): void => {
    if (hadController) updateReady.set(true);
    hadController = true;
  };
  sw.addEventListener('controllerchange', onChange);
  return () => sw.removeEventListener('controllerchange', onChange);
}

/**
 * Waits as `waitForServiceWorker` does and sets `streamingAvailable`.
 * Plan 1.2 Task 14 (m3): an "unavailable" verdict is not final — a service
 * worker that becomes ready or takes control later turns streaming back on.
 */
export async function decideServiceWorker(env: SwEnv): Promise<SwResult> {
  const result = await waitForServiceWorker(env);
  streamingAvailable.set(result !== 'unavailable');
  const sw = env.serviceWorker;
  if (result === 'unavailable' && sw) {
    const recover = (): void => {
      if (!sw.controller) return;
      sw.removeEventListener('controllerchange', recover);
      streamingAvailable.set(true);
    };
    sw.addEventListener('controllerchange', recover);
    void sw.ready.then(recover, () => {});
  }
  return result;
}

let swReadyPromise: Promise<SwResult> | null = null;

/** Test isolation: forget the decided SW state. */
export function resetServiceWorker(): void {
  swReadyPromise = null;
  streamingAvailable.set(true);
  updateReady.set(false);
}

/** Production wrapper: real browser env; sets `streamingAvailable`. */
export function ensureServiceWorker(): Promise<SwResult> {
  if (!swReadyPromise) {
    swReadyPromise = (async () => {
      if (typeof navigator === 'undefined') return 'unavailable' as const;
      let session: SwEnv['session'];
      try {
        session = sessionStorage;
      } catch {
        session = undefined; // storage blocked
      }
      const serviceWorker = 'serviceWorker' in navigator ? navigator.serviceWorker : undefined;
      if (serviceWorker) watchForUpdates(serviceWorker);
      return decideServiceWorker({ serviceWorker, session, reload: () => location.reload() });
    })();
  }
  return swReadyPromise;
}
