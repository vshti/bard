/**
 * Settings + overrides (plan Task 8 via Addendum A7; shape per A14).
 *
 * Both live as single JSON files in appDataFolder: `settings.json` and
 * `overrides.json`, each with `"schemaVersion": 1`. Settings are a plain
 * last-write-wins document; overrides are read-modify-written through a
 * mutator so concurrent edits from two devices don't clobber each other's
 * entries (last writer still wins per key, but the file is re-read first).
 */
import type { Overrides } from '../types';
import type { AppDataStore } from './syncEngine';

export interface Settings {
  schemaVersion: 1;
  skipBackMs: number;
  skipForwardMs: number;
  autoDeleteFinished: boolean;
  skipSilence: boolean;
  volumeBoost: boolean;
  /** Plan 1.5: continue from the newest listening on any device; off = ask. */
  followLastPosition: boolean;
  /** Plan 9: list what is listened to and read, for the statistics. */
  countReading: boolean;
  /** Plan 9: how many days in a row, among the statistics. */
  showDaysInRow: boolean;
  /** The listener's devices talk to each other directly while Bard is open on them. */
  linkDevices: boolean;
  /** A14: the first library folder, and the only one older versions know; unset = first run. */
  libraryRootId?: string;
  /** Plan 4.1: all library folders. Read with `rootIdsOf` and set with `withRoots`, which keep the two in step. */
  libraryRootIds?: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  schemaVersion: 1,
  skipBackMs: 15_000,
  skipForwardMs: 30_000,
  autoDeleteFinished: false,
  skipSilence: false,
  volumeBoost: false,
  followLastPosition: true,
  countReading: true,
  showDaysInRow: true,
  linkDevices: false,
};

const DEFAULT_OVERRIDES: Overrides = { schemaVersion: 1, split: [], merge: [] };

/**
 * Missing, corrupt, or wrong-schemaVersion files fall back to defaults.
 * A failed read (offline, 5xx) rethrows (plan 1.1 Task 9, #24): it says
 * nothing about the file, so callers must not treat it as "use defaults".
 */
export async function loadSettings(remote: AppDataStore): Promise<Settings> {
  const file = await remote.get('settings.json');
  if (!file) return { ...DEFAULT_SETTINGS };
  try {
    const parsed = JSON.parse(file.text) as Partial<Settings>;
    if (parsed.schemaVersion !== 1) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(remote: AppDataStore, settings: Settings): Promise<void> {
  await remote.put('settings.json', JSON.stringify(settings));
}

/** As `loadSettings`: missing/corrupt → defaults; a failed read rethrows. */
export async function loadOverrides(remote: AppDataStore): Promise<Overrides> {
  const file = await remote.get('overrides.json');
  if (!file) return { ...DEFAULT_OVERRIDES, split: [], merge: [] };
  try {
    const parsed = JSON.parse(file.text) as Partial<Overrides>;
    if (parsed.schemaVersion !== 1) return { ...DEFAULT_OVERRIDES, split: [], merge: [] };
    return {
      schemaVersion: 1,
      split: parsed.split ?? [],
      merge: parsed.merge ?? [],
    };
  } catch {
    return { ...DEFAULT_OVERRIDES, split: [], merge: [] };
  }
}

/** Re-reads the remote file, applies the mutator, writes the result back. A failed read rethrows; nothing is written. */
export async function saveOverrides(
  remote: AppDataStore,
  mutator: (overrides: Overrides) => void,
): Promise<void> {
  const current = await loadOverrides(remote);
  mutator(current);
  await remote.put('overrides.json', JSON.stringify(current));
}