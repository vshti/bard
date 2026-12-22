/**
 * Plan 1.1 Task 6 (#12, #25): waiting for the service worker.
 * - a page loaded without a controller (first install, hard reload) reloads
 *   once, guarded by a sessionStorage flag so it can never loop;
 * - `ready` that never settles (some private windows) gives up after 5 s and
 *   reports streaming unavailable instead of hanging the app.
 */
import { get } from 'svelte/store';
import { describe, expect, it, vi } from 'vitest';
import { decideServiceWorker, streamingAvailable, updateReady, watchForUpdates } from '../../src/app/serviceWorker';
import {
  SW_RELOAD_FLAG,
  SW_TIMEOUT_MS,
  waitForServiceWorker,
  type SwEnv,
} from '../../src/ui/stores/app';

function memSession(): SwEnv['session'] & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

function swContainer(opts: { ready: Promise<unknown>; controller: unknown }) {
  const listeners = new Set<() => void>();
  return {
    ready: opts.ready,
    controller: opts.controller,
    addEventListener: (_t: 'controllerchange', fn: () => void) => void listeners.add(fn),
    removeEventListener: (_t: 'controllerchange', fn: () => void) => void listeners.delete(fn),
    fireControllerChange(): void {
      for (const fn of [...listeners]) fn();
    },
  };
}

describe('waitForServiceWorker', () => {
  it('is ready when a controller is present, and clears the reload flag', async () => {
    const session = memSession();
    session.map.set(SW_RELOAD_FLAG, '1');
    const reload = vi.fn();
    const sw = swContainer({ ready: Promise.resolve({}), controller: {} });
    expect(await waitForServiceWorker({ serviceWorker: sw, session, reload })).toBe('ready');
    expect(reload).not.toHaveBeenCalled();
    expect(session.map.has(SW_RELOAD_FLAG)).toBe(false);
  });

  it('reloads once when ready resolves with no controller', async () => {
    const session = memSession();
    const reload = vi.fn();
    const sw = swContainer({ ready: Promise.resolve({}), controller: null });
    expect(await waitForServiceWorker({ serviceWorker: sw, session, reload, claimWaitMs: 10 })).toBe('reloading');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(session.map.get(SW_RELOAD_FLAG)).toBe('1');
  });

  it('never reloads twice: still no controller after the reload means unavailable', async () => {
    const session = memSession();
    session.map.set(SW_RELOAD_FLAG, '1');
    const reload = vi.fn();
    const sw = swContainer({ ready: Promise.resolve({}), controller: null });
    expect(await waitForServiceWorker({ serviceWorker: sw, session, reload, claimWaitMs: 10 })).toBe('unavailable');
    expect(reload).not.toHaveBeenCalled();
  });

  it('a controller that arrives just after ready (clients.claim) needs no reload', async () => {
    const session = memSession();
    const reload = vi.fn();
    const sw = swContainer({ ready: Promise.resolve({}), controller: null });
    const result = waitForServiceWorker({ serviceWorker: sw, session, reload, claimWaitMs: 5_000 });
    await Promise.resolve();
    await Promise.resolve();
    sw.controller = {};
    sw.fireControllerChange();
    expect(await result).toBe('ready');
    expect(reload).not.toHaveBeenCalled();
  });

  it(`gives up after ${SW_TIMEOUT_MS} ms when ready never settles`, async () => {
    vi.useFakeTimers();
    try {
      const reload = vi.fn();
      const sw = swContainer({ ready: new Promise(() => {}), controller: null });
      const result = waitForServiceWorker({ serviceWorker: sw, session: memSession(), reload });
      await vi.advanceTimersByTimeAsync(SW_TIMEOUT_MS);
      expect(await result).toBe('unavailable');
      expect(reload).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('no service worker API at all is unavailable', async () => {
    expect(await waitForServiceWorker({ session: memSession(), reload: vi.fn() })).toBe('unavailable');
  });
});

describe('service worker follow-ups (plan 1.2 Task 14)', () => {
  it('late SW clears the banner', async () => {
    // m3: `ready` settles after the timeout; streaming comes back without a reload.
    let settle: () => void = () => {};
    const sw = swContainer({ ready: new Promise<void>((r) => (settle = r)), controller: null });
    streamingAvailable.set(true);
    const result = await decideServiceWorker({ serviceWorker: sw, session: memSession(), reload: vi.fn(), timeoutMs: 5 });
    expect(result).toBe('unavailable');
    expect(get(streamingAvailable)).toBe(false);
    (sw as { controller: unknown }).controller = {};
    settle();
    sw.fireControllerChange();
    await vi.waitFor(() => expect(get(streamingAvailable)).toBe(true));
  });

  it('update toast appears on controllerchange', () => {
    // m10: a controller replacing an existing one is an update; the first claim is not.
    updateReady.set(false);
    const first = swContainer({ ready: Promise.resolve(), controller: null });
    watchForUpdates(first);
    first.fireControllerChange();
    expect(get(updateReady)).toBe(false);
    first.fireControllerChange();
    expect(get(updateReady)).toBe(true);

    updateReady.set(false);
    const controlled = swContainer({ ready: Promise.resolve(), controller: {} });
    watchForUpdates(controlled);
    controlled.fireControllerChange();
    expect(get(updateReady)).toBe(true);
  });
});
