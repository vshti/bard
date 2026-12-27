/**
 * Settings persistence and sync (plan 1.1 Task 9; plan 1.2 Task 0, split out
 * of `ui/stores/app.ts`).
 *
 * Settings are cached locally (`settings`). A change is a pending diff
 * (`settings-pending`) until it is in Drive, and is always laid over what Drive
 * has just then: neither cached values (#24) nor those of a session that was
 * open for long can overwrite what another device has changed.
 */
import type { Writable } from 'svelte/store';
import { get } from 'svelte/store';
import { rootIdsOf, withRoots } from '../core/library/roots';
import { loadSettings, saveSettings, type Settings } from '../core/sync/settingsStore';
import type { AppDataStore } from '../core/sync/syncEngine';
import type { KeyValueStore } from '../platform/types';

export const SETTINGS_KEY = 'settings';
export const SETTINGS_PENDING_KEY = 'settings-pending';
export const OVERRIDES_KEY = 'overrides';

/** Who waits for Drive waits no longer: a write has no limit of its own, and the start of the library waits for this. */
const PATIENCE_MS = 60_000;

/** Resolves or rejects with `work`, or resolves when that takes too long. The work goes on. */
function patiently(work: Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, PATIENCE_MS);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * Drive's settings, with the folders of this device when it has none of them: this version always writes the list, so
 * an older Bard that was open has written the file. The folder picked there still counts, as in `rootIdsOf`.
 */
function withFolders(theirs: Settings, { libraryRootIds }: Settings): Settings {
  if (theirs.libraryRootIds || !libraryRootIds) return theirs;
  return withRoots(theirs, rootIdsOf({ libraryRootId: theirs.libraryRootId, libraryRootIds }));
}

export interface SettingsSync {
  /** Applies and stores a settings change, and sends it over Drive's settings; without an answer it stays pending. */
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
    const theirs = withFolders(await loadSettings(remote), get(settings)); // throws offline
    const at = changesMade;
    const pending = await pendingChanges();
    const merged = { ...theirs, ...pending };
    // Before the write, which may take for ever. After a change made meanwhile it would undo that on
    // screen: that one is still pending, and in line: it reads again, and goes over this.
    if (changesMade === at) settings.set(merged);
    if (pending && Object.keys(pending).length > 0) await saveSettings(remote, merged);
    await keepSent(merged, at);
  };

  const sendChanges = async (): Promise<void> => {
    if (await pendingChanges()) await readAndMerge().catch(() => {}); // or it went along with an earlier one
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
    await patiently(send(sendChanges));
  };

  return { persistSettings, syncSettings: () => patiently(send(readAndMerge)) };
}
