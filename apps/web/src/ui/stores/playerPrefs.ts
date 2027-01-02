/**
 * Plan 1.3 Task 0: player preferences — writable stores backed by
 * localStorage. Each reads its initial value from storage and writes back on
 * change. Invalid or missing values give the default. If localStorage is
 * unavailable, the store works in memory only.
 */
import { writable, type Writable } from 'svelte/store';
import {
  ANIMATED_PLAYER_KEY,
  BEDTIME_KEY,
  BEDTIME_OFF_KEY,
  DOWNLOAD_ON_WIFI_ONLY_KEY,
  KEEP_CURRENT_KEY,
  KEEP_SCREEN_ON_KEY,
  PAUSE_ON_UNPLUG_KEY,
  PLAYER_BACKGROUND_KEY,
  PLAYER_CONTROLS_KEY,
  REST_SIZE_KEY,
  RESUME_AFTER_CALL_KEY,
  SHAKE_TO_EXTEND_KEY,
  LOCK_LINES_KEY,
  SLEEP_AT_SCENE_KEY,
  SLEEP_LENGTHS_KEY,
  SOUND_DELAY_KEY,
  TAP_HINT_KEY,
  TEXT_BESIDE_KEY,
  TRAY_COVER_KEY,
  TRAY_TEXT_KEY,
  VOICE_PHONE_KEY,
} from '../../platform/web/storageKeys';
import type { PairedDevice, TrayText } from '../../platform/types';
import { parseBedtime, USUAL_BEDTIME, type Bedtime } from '../../app/bedtime';

export type ControlsMode = 'auto' | 'pin' | 'hide';

/** Plan 1.4 Task 5: the user's picture of the book (without one as `cover`), the cover's colours, the same darker, or flat near-black. */
export type PlayerBackground = 'picture' | 'cover' | 'cover-dark' | 'minimal';

const VALID_BACKGROUNDS: ReadonlySet<string> = new Set(['picture', 'cover', 'cover-dark', 'minimal']);

const VALID_TEXTS: ReadonlySet<string> = new Set(['three', 'one', 'none']);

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

export function persistedStore<T>(key: string, defaultValue: T, parse: (raw: string) => T | null, text: (v: T) => string = String): Writable<T> {
  const raw = readStorage(key);
  const initial = raw !== null ? (parse(raw) ?? defaultValue) : defaultValue;
  const store = writable<T>(initial);
  let isChange = false; // what nobody chose isn't written
  store.subscribe((v) => {
    if (isChange) writeStorage(key, text(v));
    isChange = true;
  });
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

export const trayText: Writable<TrayText> = persistedStore<TrayText>(TRAY_TEXT_KEY, 'three', (raw) => (VALID_TEXTS.has(raw) ? (raw as TrayText) : null));

/** The small player's cover also stands dimmed behind its lines. */
export const trayCover: Writable<boolean> = persistedStore<boolean>(TRAY_COVER_KEY, false, parseBoolean);

/** Where the text of a book that has one stands in the player: `auto` is under the cover on an upright screen, and beside it otherwise. */
export type TextPlace = 'off' | 'beside' | 'under' | 'auto';

const VALID_PLACES: ReadonlySet<string> = new Set(['off', 'beside', 'under', 'auto']);

/** At first it was only on or off: on was beside the cover, and off was chosen, as what nobody chose isn't written. */
const parsePlace = (raw: string): TextPlace | null => (raw === 'true' ? 'beside' : raw === 'false' ? 'off' : VALID_PLACES.has(raw) ? (raw as TextPlace) : null);

export const textPlace: Writable<TextPlace> = persistedStore<TextPlace>(TEXT_BESIDE_KEY, 'auto', parsePlace);

/** How much larger the player is while its controls are hidden: 0 as with them, 100 as large as fits. */
export const restSize: Writable<number> = persistedStore<number>(REST_SIZE_KEY, 0, (raw) => {
  const size = Number(raw);
  return raw !== '' && size >= 0 && size <= 100 ? size : null;
});

export const animatedPlayer: Writable<boolean> = persistedStore<boolean>(ANIMATED_PLAYER_KEY, true, parseBoolean);

/** Plan 1.5 Task 4: keep the screen on while the player is open. */
export const keepScreenOn: Writable<boolean> = persistedStore<boolean>(KEEP_SCREEN_ON_KEY, false, parseBoolean);

/** Plan 3.1 Task 11: of the phone, so not synced. The hand-over tells them to the part that plays. */
export const pauseOnUnplug: Writable<boolean> = persistedStore<boolean>(PAUSE_ON_UNPLUG_KEY, true, parseBoolean);
export const resumeAfterCall: Writable<boolean> = persistedStore<boolean>(RESUME_AFTER_CALL_KEY, true, parseBoolean);
/** Plan 3.2: a shake of the phone adds to the sleep timer. */
/** A sleep timer of minutes waits for the end of the scene, in a book whose scenes are known. */
export const sleepAtScene: Writable<boolean> = persistedStore<boolean>(SLEEP_AT_SCENE_KEY, true, parseBoolean);
export const shakeToExtend: Writable<boolean> = persistedStore<boolean>(SHAKE_TO_EXTEND_KEY, true, parseBoolean);
/** What is being said, on the lock screen. Off from the start: there everybody can read it. */
export const lockLines: Writable<boolean> = persistedStore<boolean>(LOCK_LINES_KEY, false, parseBoolean);
/** Plan 3.2: of the phone too; the downloads tell it to the part that makes them. */
export const downloadOnWifiOnly: Writable<boolean> = persistedStore<boolean>(DOWNLOAD_ON_WIFI_ONLY_KEY, true, parseBoolean);

/**
 * The books that are under way are downloaded without being asked for. From the start only in the Android app, which can
 * tell Wi-Fi from mobile data; its demo counts what it asks Drive for.
 */
export const keepCurrentDownloaded: Writable<boolean> = persistedStore<boolean>(KEEP_CURRENT_KEY, import.meta.env.MODE === 'android', parseBoolean);

const parseLengths = (raw: string): number[] | null => {
  try {
    const all: unknown = JSON.parse(raw);
    return Array.isArray(all) ? all.filter((m): m is number => Number.isInteger(m) && m > 0) : null;
  } catch {
    return null;
  }
};
/** The last lengths of the sleep timer, the newest at the end. */
export const sleepLengths: Writable<number[]> = persistedStore<number[]>(SLEEP_LENGTHS_KEY, [], parseLengths, JSON.stringify);
export const bedtime: Writable<Bedtime> = persistedStore<Bedtime>(BEDTIME_KEY, USUAL_BEDTIME, parseBedtime, JSON.stringify);
/** A timer was switched off at night: none starts by itself before this moment. */
export const bedtimeOffUntil: Writable<number> = persistedStore<number>(BEDTIME_OFF_KEY, 0, (raw) => {
  const at = Number(raw);
  return Number.isFinite(at) ? at : null;
});

export const tapHintCount: Writable<number> = persistedStore<number>(TAP_HINT_KEY, 0, (raw) => {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
});
function parsePhone(raw: string): PairedDevice | null {
  try {
    const { address, name } = JSON.parse(raw) as Partial<PairedDevice>;
    return typeof address === 'string' && typeof name === 'string' ? { address, name } : null;
  } catch {
    return null;
  }
}
/** The paired phone whose voice the page here goes along with. */
export const voicePhone: Writable<PairedDevice | null> = persistedStore<PairedDevice | null>(VOICE_PHONE_KEY, null, parsePhone, (v) => (v ? JSON.stringify(v) : ''));

/** In step with another device: the sound of this one comes so late, in milliseconds. */
export const soundDelay: Writable<number> = persistedStore<number>(SOUND_DELAY_KEY, 0, (raw) => (Number.isFinite(Number(raw)) ? Number(raw) : null));
