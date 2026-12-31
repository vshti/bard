/**
 * Bard as an app of its own (Android, Windows) brings its new versions itself: it looks for one now and then, and loads
 * and installs it when the listener says so. The website does it with its service worker (`serviceWorker.ts`).
 */
import { get, writable, type Writable } from 'svelte/store';
import type { AppUpdates, UpdateTrouble } from '../platform/types';
import type { AppContext } from '../ui/stores/app';

export type AppUpdate =
  | { is: 'none' }
  | { is: 'there'; version: string }
  /** `part`: how much of it is here, 0 to 1. */
  | { is: 'loading'; version: string; part: number }
  | { is: 'installing'; version: string }
  | { is: 'failed'; version: string; why: UpdateTrouble };

export const appUpdate: Writable<AppUpdate> = writable({ is: 'none' });
/** The version whose notice was put away. Settings still offers it. */
export const updateDismissed: Writable<string | null> = writable(null);

/** The start of Bard has better things to do. */
const FIRST_MS = 10_000;
const EVERY_MS = 6 * 3_600_000;
/** Longer than this the place may not hold it up: it is stored on this device long before. */
const SAVE_MS = 5_000;

const TROUBLES: readonly string[] = ['offline', 'full', 'not-allowed', 'failed'] satisfies UpdateTrouble[];
export function troubleOf(e: unknown): UpdateTrouble {
  const code = typeof e === 'string' ? e : (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && TROUBLES.includes(code) ? (code as UpdateTrouble) : 'failed';
}

const isBusy = (): boolean => ['loading', 'installing'].includes(get(appUpdate).is);

/** True when there is a new one. Rejects when it can't be told. */
export async function lookForUpdate(updates: AppUpdates): Promise<boolean> {
  const version = await updates.check();
  if (isBusy()) return true;
  const now = get(appUpdate);
  if (version === null) appUpdate.set({ is: 'none' });
  // One that failed keeps its message as long as there is no newer one.
  else if (now.is === 'none' || now.version !== version) appUpdate.set({ is: 'there', version });
  return version !== null;
}

/** Loads it, pauses and stores the place, and installs it: with that Bard ends. */
export async function updateNow(ctx: Pick<AppContext, 'appUpdates' | 'controller'>): Promise<void> {
  const now = get(appUpdate);
  if (!ctx.appUpdates || now.is === 'none' || isBusy()) return;
  const { version } = now;
  updateDismissed.set(null);
  appUpdate.set({ is: 'loading', version, part: 0 });
  try {
    await ctx.appUpdates.load((part) => appUpdate.update((u) => (u.is === 'loading' ? { ...u, part } : u)));
    appUpdate.set({ is: 'installing', version });
    await Promise.race([ctx.controller.pausePlaying().catch(() => {}), new Promise((r) => setTimeout(r, SAVE_MS))]);
    await ctx.appUpdates.install();
  } catch (e) {
    appUpdate.set({ is: 'failed', version, why: troubleOf(e) });
  }
}

/** Looks soon after the start, and when Bard is seen again after some hours. Until what it returns is called. */
export function watchForAppUpdates(updates: AppUpdates): () => void {
  let looked = -Infinity;
  const look = (): void => {
    if (document.visibilityState !== 'visible' || Date.now() - looked < EVERY_MS) return;
    const before = looked;
    looked = Date.now();
    void lookForUpdate(updates).catch(() => (looked = before)); // offline: the next time it is seen
  };
  let again: ReturnType<typeof setInterval> | undefined;
  const first = setTimeout(() => {
    look();
    again = setInterval(look, EVERY_MS / 6);
    document.addEventListener('visibilitychange', look);
  }, FIRST_MS);
  return () => {
    clearTimeout(first);
    clearInterval(again);
    document.removeEventListener('visibilitychange', look);
  };
}

/** A version is the time of its last change, in UTC: year, month and day, hour and minute. Null for one made by hand. */
export function dateOfVersion(version: string): Date | null {
  const [, year, day, time] = /^(\d{2})\.(\d{3,4})\.(\d{1,4})$/.exec(version) ?? [];
  if (!year) return null;
  const [d, t] = [Number(day), Number(time)];
  return new Date(Date.UTC(2000 + Number(year), Math.floor(d / 100) - 1, d % 100, Math.floor(t / 100), t % 100));
}
export function versionText(version: string): string {
  return dateOfVersion(version)?.toLocaleString('en', { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) ?? version;
}
