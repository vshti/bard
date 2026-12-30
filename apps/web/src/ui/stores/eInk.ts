/**
 * Plan 4b: the e-ink mode. Black on white, nothing moves, and page buttons. Of this device, so not synced. The class
 * on `<html>` is all that `eInk.css` needs; what moves or draws by itself asks `isEInk`.
 */
import { derived, get, writable, type Readable, type Writable } from 'svelte/store';
import { CLEAR_EVERY_KEY, E_INK_KEY, INK_NIGHT_KEY, VOLUME_TURNS_KEY } from '../../platform/web/storageKeys';

/** Nothing is stored before a choice, so that a device can still be met for the first time. */
export function chosen<T extends string>(key: string, values: readonly T[]): Writable<T | null> {
  let first: string | null = null;
  try {
    first = localStorage.getItem(key);
  } catch {
    // In memory only.
  }
  const store = writable<T | null>(values.includes(first as T) ? (first as T) : null);
  let started = false;
  store.subscribe((v) => {
    if (!started) return void (started = true);
    try {
      if (v === null) localStorage.removeItem(key);
      else localStorage.setItem(key, v);
    } catch {
      // In memory only.
    }
  });
  return store;
}
const ON_OFF = ['true', 'false'] as const;
const word = (on: boolean): 'true' | 'false' => (on ? 'true' : 'false');

const mode = chosen(E_INK_KEY, ON_OFF);
export const eInk: Readable<boolean> = derived(mode, (m) => m === 'true');
export const isEInk = (): boolean => get(mode) === 'true';
/** Bard turned it on by itself just now, and says so once. */
export const eInkNews: Writable<boolean> = writable(false);

export function setEInk(on: boolean): void {
  mode.set(word(on));
  eInkNews.set(false);
}

const nightChoice = chosen(INK_NIGHT_KEY, ON_OFF);
/** White on black, all but the page of a book, which has its own (`inkNight` in `reader/look.ts`). Stored while the mode is off. */
export const appInkNight: Readable<boolean> = derived(nightChoice, (n) => n === 'true');
export const setAppInkNight = (night: boolean): void => nightChoice.set(word(night));
/** What lies outside a book is dark: always, but for black on white. */
export const appDark: Readable<boolean> = derived([eInk, appInkNight], ([ink, night]) => !ink || night);

/** Makers whose devices all have such a screen. */
const E_INK_MAKERS: ReadonlySet<string> = new Set(['onyx']);
/** At each start of the app: on, unless the reader ever chose. */
export function meetDevice(maker: string): void {
  if (get(mode) !== null || !E_INK_MAKERS.has(maker.trim().toLowerCase())) return;
  mode.set('true');
  eInkNews.set(true);
}

const volumeChoice = chosen(VOLUME_TURNS_KEY, ON_OFF);
/** Volume buttons turn pages: as the mode is, until it is chosen. */
export const volumeTurns: Readable<boolean> = derived([volumeChoice, eInk], ([c, ink]) => (c === null ? ink : c === 'true'));
export const setVolumeTurns = (on: boolean): void => volumeChoice.set(word(on));

export const CLEAR_EVERY = ['never', '5', '10', '20', 'chapter'] as const;
export type ClearEvery = (typeof CLEAR_EVERY)[number];
const clearChoice = chosen(CLEAR_EVERY_KEY, CLEAR_EVERY);
export const clearEvery: Readable<ClearEvery> = derived(clearChoice, (c) => c ?? 'chapter');
export const setClearEvery = (every: ClearEvery): void => clearChoice.set(every);

/** After a turn: `turns` since the screen was last cleared, this one counted. */
export function clearDue(every: ClearEvery, turns: number, newChapter: boolean): boolean {
  if (every === 'never') return false;
  return every === 'chapter' ? newChapter : turns >= Number(every);
}

if (typeof document !== 'undefined') {
  const bar = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const dark = bar?.content;
  derived([eInk, appInkNight], (both) => both).subscribe(([on, night]) => {
    document.documentElement.classList.toggle('e-ink', on);
    document.documentElement.classList.toggle('ink-night', on && night);
    if (bar && dark) bar.content = !on ? dark : night ? '#000000' : '#ffffff';
  });
}
