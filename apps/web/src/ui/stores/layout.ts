/**
 * Plan 1.1 Task 8: layout switches driven from script, not only CSS, so the
 * right controls are mounted (tab bar + mini player below 900 px, the
 * desktop player bar at ≥ 900 px) and tests can stub `matchMedia` (A1).
 */
import { readable, writable, type Readable, type Writable } from 'svelte/store';

export const WIDE_QUERY = '(min-width: 900px)';

function readableMq(query: string): Readable<boolean> {
  return readable(false, (set) => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    set(mq.matches);
    const onChange = (e: MediaQueryListEvent): void => set(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  });
}

export const isWide: Readable<boolean> = readableMq(WIDE_QUERY);

/** The screen is held upright, or the window is higher than wide. */
export const isUpright: Readable<boolean> = readableMq('(orientation: portrait)');

/** A phone on its side, or as low a window: the player's controls stand beside the cover. As in app.css. */
export const isLow: Readable<boolean> = readableMq('(orientation: landscape) and (min-width: 540px) and (max-height: 500px)');

/** The search from anywhere is open (`SearchPanel`). */
export const searchOpen: Writable<boolean> = writable(false);

export type PlayerSheet = '' | 'speed' | 'sleep' | 'chapters' | 'bookmarks' | 'volume' | 'said' | 'text' | 'menu' | 'background' | 'size' | 'edges' | 'step';

/** Plan 6.4: the maps of the book lie open beside the player, or over it where there is no room beside. */
export const mapsOpen: Writable<boolean> = writable(false);

/** Which player sheet is open — shared by the full player and the desktop bar. */
export const playerSheet: Writable<PlayerSheet> = writable('');

/**
 * Plan 1.3 Task 7: the element a player sheet was opened from. On wide
 * screens PlayerMenu anchors a Popover to it; on narrow screens (or when the
 * opener is gone, e.g. the player bar's anchor-less openers) it stays a Sheet.
 */
export const sheetAnchor: Writable<HTMLElement | null> = writable(null);

/**
 * Plan 1.3 Task 6: the player sets this while its controls are hidden (idle
 * or "Hidden" mode). App.svelte adds `.chrome-hidden` to the sidebar only
 * while the player is open, so the fade never affects other screens.
 */
export const playerChromeHidden: Writable<boolean> = writable(false);

/**
 * Plan 1.2 Task 9 (L1, M11): hash navigations since the app loaded. A
 * screen's back control uses `history.back()` only when there is an in-app
 * page to go back to, otherwise it goes to its fallback.
 */
let inAppNavigations = 0;
if (typeof window !== 'undefined') window.addEventListener('hashchange', () => (inAppNavigations += 1));

export function goBack(fallback: string): void {
  if (inAppNavigations > 0) history.back();
  else location.hash = fallback;
}
