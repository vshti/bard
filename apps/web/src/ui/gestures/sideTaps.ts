/**
 * Plan 6.1: a finger on the player, as on YouTube. Two quick taps on the left or right half skip back or forward, and
 * each further one again; a finger held still plays faster until it lifts. Not for a mouse, which has the buttons.
 */

/** From one tap to the next. */
const DOUBLE_MS = 300;
/** Once it skips, a further tap may take longer. */
const NEXT_MS = 700;
const TAP_MS = 300;
const HOLD_MS = 500;
const SLOP_PX = 10;
/** So near the tap before, a control that this one brought up is not meant. */
const NEAR_PX = 60;
const CONTROLS = 'button, input, a, select, textarea, [role="slider"]';

export type Side = 'back' | 'forward';

export interface SideTapOptions {
  /** Whether taps and holds count now. */
  active: () => boolean;
  /** Whether the controls are hidden: a tap brings them up, under the finger. */
  resting: () => boolean;
  onSkip: (side: Side) => void;
  /** Asked when the finger has been still for long enough; false leaves it alone. */
  onHold: () => boolean;
  onRelease: () => void;
}

interface Tap {
  side: Side;
  x: number;
  y: number;
  atMs: number;
  /** The controls came with it, or with one before it. */
  woke: boolean;
  /** It skipped. */
  counted: boolean;
}

export interface SideTaps {
  attach: (node: HTMLElement) => () => void;
  /** A finger is held, and moving it moves nothing. */
  readonly holding: boolean;
}

export function createSideTaps(options: SideTapOptions): SideTaps {
  let press: (Omit<Tap, 'atMs' | 'counted'> & { id: number; fromMs: number; second: boolean }) | null = null;
  let last: Tap | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let holding = false;
  /** The touch under way was a second tap or a hold: no click may come of it. */
  let ours = false;

  function letGo(): void {
    clearTimeout(timer);
    press = null;
    if (!holding) return;
    holding = false;
    options.onRelease();
  }

  function down(e: PointerEvent, node: HTMLElement): void {
    ours = false;
    if (press || !e.isPrimary) {
      // A second finger.
      letGo();
      last = null;
      return;
    }
    if (e.pointerType === 'mouse' || !options.active()) return void (last = null);
    const box = node.getBoundingClientRect();
    const side: Side = e.clientX < box.left + box.width / 2 ? 'back' : 'forward';
    const soon = last?.side === side && e.timeStamp - last.atMs <= (last.counted ? NEXT_MS : DOUBLE_MS) ? last : null;
    if ((e.target as Element).closest(CONTROLS)) {
      const near = soon?.woke && Math.hypot(e.clientX - soon.x, e.clientY - soon.y) <= NEAR_PX;
      if (!near) return void (last = null);
    }
    press = { id: e.pointerId, side, x: e.clientX, y: e.clientY, fromMs: e.timeStamp, woke: soon?.woke || options.resting(), second: !!soon };
    ours = press.second;
    if (!soon) last = null;
    timer = setTimeout(() => {
      last = null;
      if (!options.active() || !options.onHold()) return;
      holding = true;
      ours = true;
    }, HOLD_MS);
  }

  function move(e: PointerEvent): void {
    if (e.pointerId !== press?.id || holding || Math.hypot(e.clientX - press.x, e.clientY - press.y) < SLOP_PX) return;
    last = null;
    letGo();
  }

  function up(e: PointerEvent): void {
    if (e.pointerId !== press?.id) return;
    const { side, x, y, fromMs, woke, second } = press;
    const isTap = !holding && e.timeStamp - fromMs <= TAP_MS;
    letGo();
    last = isTap ? { side, x, y, atMs: e.timeStamp, woke, counted: second } : null;
    if (isTap && second) options.onSkip(side);
  }

  function cancel(): void {
    last = null;
    letGo();
  }

  function attach(node: HTMLElement): () => void {
    const onDown = (e: PointerEvent): void => down(e, node);
    /** At its start, a slider under the second tap would move already. */
    const onTouch = (e: TouchEvent): void => {
      if (ours && e.cancelable) e.preventDefault();
    };
    /** A long press on a picture brings up a menu of its own. */
    const onMenu = (e: Event): void => {
      if (press) e.preventDefault();
    };
    node.addEventListener('pointerdown', onDown, true);
    node.addEventListener('touchstart', onTouch, { passive: false });
    node.addEventListener('touchend', onTouch, { passive: false });
    node.addEventListener('contextmenu', onMenu);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('blur', cancel);
    window.addEventListener('visibilitychange', cancel, true);
    return () => {
      cancel();
      node.removeEventListener('pointerdown', onDown, true);
      node.removeEventListener('touchstart', onTouch);
      node.removeEventListener('touchend', onTouch);
      node.removeEventListener('contextmenu', onMenu);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('visibilitychange', cancel, true);
    };
  }

  return {
    attach,
    get holding() {
      return holding;
    },
  };
}
