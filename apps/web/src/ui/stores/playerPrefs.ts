/**
 * Plan 1.3 Task 0: player preferences — writable stores backed by
 * localStorage. Each reads its initial value from storage and writes back on
 * change. Invalid or missing values give the default. If localStorage is
 * unavailable, the store works in memory only.
 */
import { writable, type Writable } from 'svelte/store';
import {
  ANIMATED_PLAYER_KEY,
  KEEP_SCREEN_ON_KEY,
  PLAYER_BACKGROUND_KEY,
  PLAYER_CONTROLS_KEY,
  TAP_HINT_KEY,
} from '../../platform/web/storageKeys';

export type ControlsMode = 'auto' | 'pin' | 'hide';

/** Plan 1.4 Task 5: the cover's colours, the same darker, or flat near-black. */
export type PlayerBackground = 'cover' | 'cover-dark' | 'minimal';

const VALID_BACKGROUNDS: ReadonlySet<string> = new Set(['cover', 'cover-dark', 'minimal']);

const VALID_MODES: ReadonlySet<string> = new Set(['auto', 'pin', 'hide']);

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // In-memory fallback; no-op.
  }
}

function persistedStore<T>(key: string, defaultValue: T, parse: (raw: string) => T | null): Writable<T> {
  const raw = readStorage(key);
  const initial = raw !== null ? (parse(raw) ?? defaultValue) : defaultValue;
  const store = writable<T>(initial);
  store.subscribe((v) => writeStorage(key, String(v)));
  return store;
}

const parseBoolean = (raw: string): boolean | null => (raw === 'true' ? true : raw === 'false' ? false : null);

export const controlsMode: Writable<ControlsMode> = persistedStore<ControlsMode>(
  PLAYER_CONTROLS_KEY,
  'auto',
  (raw) => (VALID_MODES.has(raw) ? (raw as ControlsMode) : null),
);

export const playerBackground: Writable<PlayerBackground> = persistedStore<PlayerBackground>(
  PLAYER_BACKGROUND_KEY,
  'cover',
  (raw) => (VALID_BACKGROUNDS.has(raw) ? (raw as PlayerBackground) : null),
);

export const animatedPlayer: Writable<boolean> = persistedStore<boolean>(ANIMATED_PLAYER_KEY, true, parseBoolean);

/** Plan 1.5 Task 4: keep the screen on while the player is open. */
export const keepScreenOn: Writable<boolean> = persistedStore<boolean>(KEEP_SCREEN_ON_KEY, false, parseBoolean);

export const tapHintCount: Writable<number> = persistedStore<number>(TAP_HINT_KEY, 0, (raw) => {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
});