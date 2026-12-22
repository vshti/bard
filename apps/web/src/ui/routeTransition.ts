/**
 * Expanding and collapsing the player. The browser's View Transitions fade
 * the old screen into the new one (so the app's theme melts into the player's
 * live background and back) while the small cover glides into the big one:
 * both carry the name `book-cover` in app.css, but only while `CLASS` is set.
 * Browsers without the API swap at once, as before.
 */
import { tick } from 'svelte';

const CLASS = 'player-transition';
let latest = 0;

/** Where the list was when the player opened over it. */
let left: { hash: string; y: number } | null = null;

/** Call before the switch, with the address of the screen being left. */
export function rememberScroll(hash: string): void {
  left = { hash, y: window.scrollY };
}

/**
 * The browser restores the scroll position as soon as the address changes,
 * which is before a transition has put the list back; so it is done here.
 */
function restoreScroll(): void {
  if (left && left.hash === location.hash) window.scrollTo(0, left.y);
}

/** Runs `apply`, which must switch the route, inside a transition. */
export function withPlayerTransition(apply: () => void): void {
  if (typeof document.startViewTransition !== 'function') {
    apply();
    return;
  }
  const mine = ++latest;
  const root = document.documentElement;
  root.classList.add(CLASS);
  const t = document.startViewTransition(async () => {
    apply();
    await tick();
    restoreScroll();
  });
  // The page takes no clicks while the browser animates it, so a press ends
  // the animation. That press itself does nothing: a double click on the small
  // cover must not also press the control that appears under the pointer.
  const skip = (): void => t.skipTransition();
  window.addEventListener('pointerdown', skip, { once: true });
  const done = (): void => {
    window.removeEventListener('pointerdown', skip);
    // A newer transition replaced this one and still needs the class.
    if (mine === latest) root.classList.remove(CLASS);
  };
  // `ready` rejects when the browser skips the animation (a hidden tab, a
  // second switch). The route has still changed, so there is nothing to do.
  t.ready.catch(() => {});
  t.finished.then(done, done);
}
