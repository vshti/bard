/**
 * Plan 1.7 Task 2: the full player is a layer over the last other screen. This
 * is the one owner of how far open it is: buttons, Back and drags all move it
 * through here, and the address changes once, when the movement has ended.
 */
import { writable, type Readable } from 'svelte/store';
import { reducedMotion } from './motion';

export type LayerPhase = 'closed' | 'dragging' | 'settling' | 'open';

export interface PlayerLayer {
  phase: Readable<LayerPhase>;
  /** 0 = mini player, 1 = full player. */
  progress: Readable<number>;
  /** The address now is, or is no longer, the player. Animates there unless it already is, or `instant`. */
  routeChanged(open: boolean, instant?: boolean): void;
  /** Starts a drag from wherever the layer is, also mid-animation. */
  grab(): void;
  /** Clamped to 0..1; ignored unless dragging. */
  drag(progress: number): void;
  /** Settles open or closed, then calls `navigate` if the address differs. Ignored unless dragging. */
  release(target: 'open' | 'closed'): void;
  /**
   * Ends a drag at the side the layer came from, or was going to when caught.
   * `instant` ends any movement, at once, at the side the address says.
   */
  cancel(instant?: boolean): void;
}

/** A slow frame (the player being built) counts for no more, so it does not eat the movement. */
const MAX_FRAME_MS = 50;

export function settleMs(remaining: number): number {
  return 150 + 300 * remaining;
}

/** `cubic-bezier(0.3, 0.7, 0.2, 1)`, as the player's other movements have in app.css. */
function ease(x: number): number {
  const at = (a: number, b: number, t: number): number => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (at(0.3, 0.2, mid) < x) lo = mid;
    else hi = mid;
  }
  return at(0.7, 1, (lo + hi) / 2);
}

export function createPlayerLayer(deps: {
  navigate: (target: 'open' | 'closed') => void;
  reducedMotion: () => boolean;
}): PlayerLayer {
  const phase = writable<LayerPhase>('closed');
  const progress = writable(0);
  let now: LayerPhase = 'closed';
  let at = 0;
  /** Whether the address is the player. */
  let address = false;
  let heading = false;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function set(p: LayerPhase): void {
    now = p;
    phase.set(p);
  }

  function move(p: number): void {
    at = p;
    progress.set(p);
  }

  function stop(): void {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  }

  function finish(): void {
    stop();
    move(heading ? 1 : 0);
    set(heading ? 'open' : 'closed');
    if (address !== heading) deps.navigate(heading ? 'open' : 'closed');
  }

  function settle(open: boolean, instant = false): void {
    stop();
    heading = open;
    const from = at;
    const way = (open ? 1 : 0) - from;
    const ms = settleMs(Math.abs(way));
    if (instant || deps.reducedMotion()) {
      finish();
      return;
    }
    let elapsed = 0;
    let last = performance.now();
    const step = (): void => {
      const t = performance.now();
      elapsed += Math.min(t - last, MAX_FRAME_MS);
      last = t;
      if (elapsed >= ms) {
        finish();
        return;
      }
      // Asked for before anyone is told: whoever hears of the progress may stop it.
      frame = requestAnimationFrame(step);
      arm();
      move(from + way * ease(elapsed / ms));
    };
    // A page in the background gets no frames, but the book plays on and the movement must end.
    const arm = (): void => {
      clearTimeout(timer);
      const due = performance.now() + ms - elapsed;
      timer = setTimeout(() => {
        // Late: the page was busy (building the player), and a frame may be waiting behind this.
        if (performance.now() > due) timer = setTimeout(finish, MAX_FRAME_MS);
        else finish();
      }, ms - elapsed);
    };
    frame = requestAnimationFrame(step);
    arm();
    set('settling');
  }

  return {
    phase,
    progress,
    routeChanged(open, instant = false) {
      address = open;
      const there = now === 'dragging' ? false : heading === open;
      if (there && (!instant || now !== 'settling')) return;
      settle(open, instant);
    },
    grab() {
      stop();
      set('dragging');
    },
    drag(p) {
      if (now === 'dragging') move(Math.min(1, Math.max(0, p)));
    },
    release(target) {
      if (now === 'dragging') settle(target === 'open');
    },
    cancel(instant = false) {
      // `heading` is still what it was before the drag: a new address would have ended the drag.
      if (now === 'dragging' || (instant && now === 'settling')) settle(instant ? address : heading, instant);
    },
  };
}

export { reducedMotion };

/** The address of the screen under the player. App.svelte keeps it up to date. */
let under = '#/';

export function setUnder(hash: string): void {
  under = hash;
}

let swapped: { state: unknown } | null = null;
/** Plan 4.3: from the player to the book's page, or back, in the same entry: Back leads to where the first of the two was opened. */
export function swapLayer(hash: string): void {
  if (location.hash === hash) return;
  swapped = { state: history.state };
  location.replace(hash);
}

/**
 * Notes in the player's history entry which address came before it, `null` for
 * none of Bard's. The note is there again after Back, Forward and a reload; an
 * entry that has one keeps it.
 */
export function notePlayerEntry(from: string | null): void {
  if (swapped) {
    history.replaceState(swapped.state, '');
    swapped = null;
    return;
  }
  if (history.state?.from === undefined) history.replaceState({ ...history.state, from }, '');
}

/** Longer than any address takes to change. */
const LEAVE_MS = 1000;
let leaving: ReturnType<typeof setTimeout> | undefined;

function left(): void {
  clearTimeout(leaving);
  leaving = undefined;
  window.removeEventListener('hashchange', left);
}

/**
 * Closes the player onto the screen that lies under it: by Back when that came
 * before, else in the place of the player's entry, so that no Back leads into
 * the player again. Asked twice before the address has changed, it goes once.
 */
export function leavePlayer(): void {
  if (leaving !== undefined) return;
  leaving = setTimeout(left, LEAVE_MS);
  window.addEventListener('hashchange', left);
  if (history.state?.from === under) history.back();
  else location.replace(under || '#'); // '' would load the page again
}

/** The app's own: opens with the player's address, closes to the screen underneath. */
export const playerLayer: PlayerLayer = createPlayerLayer({
  navigate: (target) => {
    if (target === 'open') location.hash = '#/player';
    else leavePlayer();
  },
  reducedMotion,
});

/** How far the scene moves: from the window's top to the small player's, or out of the window without one. */
export function travelDistance(): number {
  return document.querySelector('.mini, .pbar')?.getBoundingClientRect().top ?? window.innerHeight;
}

/** The scene is solid from 30 % of the way; the small player fades the other way. */
export function sceneOpacity(progress: number): number {
  return Math.min(1, progress / 0.3);
}

/** Transform that lays `from` over `to` at progress 0 and is 'none' at 1. */
/** Plan 10: the cover a book was opened by. The player's own grows out of it, where it is still in sight. */
let opener: Element | null = null;
export function growFrom(cover: Element | null): void {
  opener = cover;
}
/** Where that cover is now. Forgotten once the player is open: the way back leads to the small player. */
export function openerRect(): DOMRect | null {
  const at = opener?.isConnected ? opener.getBoundingClientRect() : null;
  return at && at.width > 0 && at.bottom > 0 && at.top < window.innerHeight ? at : null;
}

export function glide(from: DOMRect, to: DOMRect, progress: number): string {
  if (progress >= 1) return 'none';
  const left = 1 - progress;
  const x = to.x + to.width / 2 - (from.x + from.width / 2);
  const y = to.y + to.height / 2 - (from.y + from.height / 2);
  const scale = 1 + (to.width / from.width - 1) * left;
  return `translate(${(x * left).toFixed(3)}px, ${(y * left).toFixed(3)}px) scale(${scale.toFixed(5)})`;
}
