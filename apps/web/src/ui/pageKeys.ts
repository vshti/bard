/**
 * Plan 4b: the page buttons of an e-reader. They come as page keys, or as volume keys that the Android app hands over.
 * On a page the reader turns; in a list they move by a window, at once.
 */
import { derived, get, writable } from 'svelte/store';
import { playerLayer } from './playerLayer';
import type { AppContext } from './stores/app';
import { eInk, isEInk, volumeTurns } from './stores/eInk';

/** A book is open, with nothing over its page. */
export const readerTakesKeys = writable(false);

/** So much of the window that a line or a row of covers is seen again. */
const STEP = 0.85;

/** A press this long is meant to go on. */
export const HOLD_MS = 600;
/** Then a page stays for so long: an e-ink screen has drawn it, and the eye has met it. */
export const FLIP_EVERY_MS = 400;

/** The pace of a page button that is held. Its repeats come faster than an e-ink screen can follow. */
export class Pace {
  private since = Infinity;
  private last = 0;
  press(now = performance.now()): void {
    this.since = this.last = now;
  }
  /** Whether this repeat is one to turn at. */
  isDue(now = performance.now()): boolean {
    return now - this.since >= HOLD_MS && now - this.last >= FLIP_EVERY_MS;
  }
  turned(now = performance.now()): void {
    this.last = now;
  }
}
const pace = new Pace();

/** A question, or a picture of a book: it is over everything, and no page moves under it. */
const isAsked = (): boolean => document.querySelector('[aria-modal="true"]:not(.sheet)') !== null;
/** These have a use of their own for the keys. */
const OWN_KEYS = 'input, select, textarea';

/** What scrolls: the sheet or menu that is open, else the page of the app, unless the player lies over it. */
function scroller(): Element | null {
  const over = [...document.querySelectorAll('.sheet, .popover, .drawer')].at(-1);
  if (!over) return get(playerLayer.phase) === 'closed' ? document.scrollingElement : null;
  return [over, ...over.querySelectorAll('*')].find((el) => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) ?? null;
}

function onKey(e: KeyboardEvent): void {
  if (e.key !== 'PageDown' && e.key !== 'PageUp') return;
  if (e.defaultPrevented || !isEInk() || get(readerTakesKeys) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (isAsked() || (e.target instanceof Element && e.target.matches(OWN_KEYS))) return;
  const el = scroller();
  if (!el) return;
  e.preventDefault();
  if (!e.repeat) pace.press();
  else if (!pace.isDue()) return;
  pace.turned();
  el.scrollTop += (e.key === 'PageDown' ? 1 : -1) * STEP * el.clientHeight;
}

/** Volume keys are taken where there are pages. In the player they are for the volume. */
const taken = derived([volumeTurns, eInk, readerTakesKeys, playerLayer.phase], ([turns, ink, reads, phase]) => turns && (reads || (ink && phase === 'closed')));

export function installPageKeys(ctx: Pick<AppContext, 'pageKeys'>): () => void {
  window.addEventListener('keydown', onKey);
  const { pageKeys } = ctx;
  const stops = pageKeys
    ? [
        pageKeys.handle((by, hold) => {
          const key = by > 0 ? 'PageDown' : 'PageUp';
          if (hold === 'over') window.dispatchEvent(new KeyboardEvent('keyup', { key }));
          // On a phone a long press stays one page: there the slider is quicker.
          else if (!isAsked() && !(hold && !isEInk())) window.dispatchEvent(new KeyboardEvent('keydown', { key, repeat: !!hold, cancelable: true }));
        }),
        taken.subscribe((on) => pageKeys.take(on)),
      ]
    : [];
  return () => {
    window.removeEventListener('keydown', onKey);
    for (const stop of stops) stop();
    pageKeys?.take(false);
  };
}
