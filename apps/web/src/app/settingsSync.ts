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
  /** A remote settings read has succeeded this session. */
  let settingsRead = false;
  /** Counts the changes made here. */
  let changesMade = 0;

  const syncSettings = async (): Promise<void> => {
    const before = changesMade;
    const fromRemote = await loadSettings(remote); // throws offline
    settingsRead = true;
    const pending = await local.get<Partial<Settings>>(SETTINGS_PENDING_KEY);
    // A change made and sent meanwhile is newer than this answer, which would bring a removed folder back.
    if (changesMade !== before && !pending) return;
    let merged = fromRemote;
    if (pending && Object.keys(pending).length > 0) {
      merged = { ...fromRemote, ...pending };
      await saveSettings(remote, merged);
      await local.del(SETTINGS_PENDING_KEY);
    }
    settings.set(merged);
    await local.set(SETTINGS_KEY, merged);
  };

  const persistSettings = async (next: Settings): Promise<void> => {
    const prev = get(settings);
    changesMade++;
    settings.set(next);
    await local.set(SETTINGS_KEY, next);
    // Record what changed first, so a failed write is retried by
    // syncSettings (on `online` or the next launch) over Drive's copy.
    const pending = { ...((await local.get<Partial<Settings>>(SETTINGS_PENDING_KEY)) ?? {}) };
    for (const k of Object.keys(next) as Array<keyof Settings>) {
      if (next[k] !== prev[k]) (pending as Record<string, unknown>)[k] = next[k];
    }
    // The folders are one setting: the first goes along, or another device's would be put in its place.
    if (pending.libraryRootIds) pending.libraryRootId = next.libraryRootId;
    await local.set(SETTINGS_PENDING_KEY, pending);
    if (settingsRead) {
      try {
        await saveSettings(remote, next);
        await local.del(SETTINGS_PENDING_KEY);
      } catch {
        settingsRead = false; // re-read before the next write
      }
      return;
    }
    await syncSettings().catch(() => {});
  };

  return { persistSettings, syncSettings };
}
