/**
 * Settings persistence and sync (plan 1.1 Task 9; plan 1.2 Task 0, split out
 * of `ui/stores/app.ts`).
 *
 * Settings are cached locally (`settings`). Until a remote read has succeeded
 * this session, a change stays local as a pending diff (`settings-pending`),
 * so cached or default values can never overwrite Drive (#24).
 */
import type { Writable } from 'svelte/store';
import { get } from 'svelte/store';
import { loadSettings, saveSettings, type Settings } from '../core/sync/settingsStore';
import type { AppDataStore } from '../core/sync/syncEngine';
import type { KeyValueStore } from '../platform/types';

export const SETTINGS_KEY = 'settings';
export const SETTINGS_PENDING_KEY = 'settings-pending';
export const OVERRIDES_KEY = 'overrides';

export interface SettingsSync {
  /** Applies and stores a settings change (pending diff until a remote read succeeded). */
  persistSettings(next: Settings): Promise<void>;
  /** Reads Drive's settings, applies pending local changes over them, and writes once. */
  syncSettings(): Promise<void>;
}

export function createSettingsSync(deps: {
  remote: AppDataStore;
  local: KeyValueStore;
  settings: Writable<Settings>;
}): SettingsSync {
  const { remote, local, settings } = deps;
  /** `settings` has what Drive has, and the changes made here since. */
  let settingsRead = false;
  /** Counts the changes made here. */
  let changesMade = 0;

  /** Runs what it is given one after another. */
  const line = () => {
    let last: Promise<unknown> = Promise.resolve();
    return <T>(work: () => Promise<T>): Promise<T> => {
      const run = last.then(work);
      last = run.catch(() => {});
      return run;
    };
  };
  /** What is kept on this device. Never waits for Drive, so that a change is kept at once. */
  const keep = line();
  /** All that reads or writes Drive: a later change goes over an earlier one. */
  const send = line();

  const pendingChanges = () => keep(() => local.get<Partial<Settings>>(SETTINGS_PENDING_KEY));
  /** Drive has these settings: nothing is pending, unless a change was made since (`changesMade` is no longer `at`). */
  const keepSent = (sent: Settings, at: number) =>
    keep(async () => {
      if (changesMade !== at) return;
      await local.set(SETTINGS_KEY, sent);
      await local.del(SETTINGS_PENDING_KEY);
    });

  const readAndMerge = async (): Promise<void> => {
    const fromRemote = await loadSettings(remote); // throws offline
    const at = changesMade;
    const pending = await pendingChanges();
    const merged = { ...fromRemote, ...pending };
    if (pending && Object.keys(pending).length > 0) await saveSettings(remote, merged);
    // A change made meanwhile is still pending, and in line: it reads again, and goes over this.
    settingsRead = changesMade === at;
    if (!settingsRead) return;
    settings.set(merged);
    await keepSent(merged, at);
  };

  const sendChanges = async (): Promise<void> => {
    if (!settingsRead) return readAndMerge().catch(() => {});
    const at = changesMade;
    const now = get(settings);
    if (!(await pendingChanges())) return; // went along with an earlier one
    try {
      await saveSettings(remote, now);
      await keepSent(now, at);
    } catch {
      settingsRead = false; // re-read before the next write
    }
  };

  const persistSettings = async (next: Settings): Promise<void> => {
    const prev = get(settings);
    changesMade++;
    settings.set(next);
    // Record what changed first, so a failed write is retried by
    // syncSettings (on `online` or the next launch) over Drive's copy.
    await keep(async () => {
      await local.set(SETTINGS_KEY, next);
      const pending = { ...((await local.get<Partial<Settings>>(SETTINGS_PENDING_KEY)) ?? {}) };
      for (const k of Object.keys(next) as Array<keyof Settings>) {
        if (next[k] !== prev[k]) (pending as Record<string, unknown>)[k] = next[k];
      }
      // The folders are one setting: the first goes along, or another device's would be put in its place.
      if (pending.libraryRootIds) pending.libraryRootId = next.libraryRootId;
      await local.set(SETTINGS_PENDING_KEY, pending);
    });
    await send(sendChanges);
  };

  return { persistSettings, syncSettings: () => send(readAndMerge) };
}
