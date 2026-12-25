/**
 * Plan 1.7 Task 1: the one place that recognises a drag, by finger or by a held
 * mouse button. A press becomes a drag after DRAG_SLOP_PX mostly in its own
 * direction; until then it is left to the page (click, scroll, selection).
 */

export const DRAG_SLOP_PX = 10;
/** From here on, a finger going the gesture's way must not start the browser's own scrolling. */
const HOLD_BACK_PX = 3;
export const COMMIT_FRACTION = 0.3;
export const FLICK_PX_PER_MS = 0.5;

const VELOCITY_WINDOW_MS = 100;
/** A touch click may come a little after the release. */
const CLICK_WAIT_MS = 50;
const NEVER_FROM = 'input, textarea, select, [contenteditable], [data-no-drag]';

/** `distance` and `velocity` are positive in the gesture's direction. */
export function shouldCommit(m: { distance: number; length: number; velocity: number }): boolean {
  if (m.velocity > FLICK_PX_PER_MS) return true;
  if (m.velocity < -FLICK_PX_PER_MS) return false;
  return m.distance >= m.length * COMMIT_FRACTION;
}

export type DragDirection = 'up' | 'down' | 'right';

export interface DragOptions {
  direction: DragDirection;
  /** Asked at pointerdown; false leaves the press alone. */
  canStart?: (e: PointerEvent) => boolean;
  /** Full travel in px, read when the drag starts. */
  length: () => number;
  onStart: () => void;
  /** Px along the direction since the drag started, never below 0. */
  onMove: (distance: number) => void;
  onEnd: (commit: boolean) => void;
  onCancel: () => void;
}

interface Press {
  id: number;
  x: number;
  y: number;
  direction: DragDirection;
  scrollers: Element[];
  /** Where the finger was, along the direction. */
  samples: { t: number; along: number }[];
  started: boolean;
  length: number;
  distance: number;
  /** Puts text selection back; set while dragging. */
  restore?: () => void;
}

/**
 * The action whose drag is running. Nested nodes all hear a press; the first to
 * start takes it. That is the innermost: its node and window listeners were
 * reached first.
 */
let owner: { cancel(): void } | null = null;
/** The slider that a finger holds: it keeps no other drag from starting. */
let held: { cancel(): void } | null = null;
/** Cancels the running drag, as if its finger had been lost; what the finger still does counts for nothing. False without one. */
export function cancelDrag(): boolean {
  const running = owner ?? held;
  running?.cancel();
  return running !== null;
}
/** A second pointer's press, which ended another and starts nothing on any node. */
let spent: PointerEvent | null = null;

export interface SliderHold {
  /** A finger is on the slider. */
  press(): void;
  /** It is lifted, or the slider is taken from it. A `change` for that comes right after. */
  release(): void;
  /** Whether what the slider says counts for nothing: the drag was cancelled, and its finger may still be there. */
  readonly cancelled: boolean;
}

/** Lets `cancelDrag` cancel the drag of a range input, which the browser runs by itself. `reset` shows the old value again. */
export function sliderHold(reset: () => void): SliderHold {
  let cancelled = false;
  const self = {
    cancel(): void {
      held = null;
      cancelled = true;
      reset();
    },
  };
  return {
    press() {
      cancelled = false;
      held = self;
    },
    release() {
      if (held === self) held = null;
      setTimeout(() => {
        if (held !== self) cancelled = false;
      });
    },
    get cancelled() {
      return cancelled;
    },
  };
}

/** The elements from `target` up to `node` that scroll on the gesture's axis. */
function scrollersOf(target: Element, node: Element, direction: DragDirection): Element[] {
  const found: Element[] = [];
  for (let el: Element | null = target; el; el = el === node ? null : el.parentElement) {
    const style = getComputedStyle(el);
    const overflow = direction === 'right' ? style.overflowX : style.overflowY;
    if (overflow !== 'auto' && overflow !== 'scroll') continue;
    const more = direction === 'right' ? el.scrollWidth > el.clientWidth : el.scrollHeight > el.clientHeight;
    if (more) found.push(el);
  }
  return found;
}

/** Whether nothing is left to scroll the way the drag pulls. */
function atEdge(el: Element, direction: DragDirection): boolean {
  if (direction === 'down') return el.scrollTop <= 0;
  if (direction === 'right') return el.scrollLeft <= 0;
  // A zoomed page leaves a fraction of a pixel at the bottom.
  return el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
}

function stopSelecting(): () => void {
  const { style } = document.documentElement;
  const names = ['user-select', '-webkit-user-select'];
  const before = names.map((name) => style.getPropertyValue(name));
  for (const name of names) style.setProperty(name, 'none');
  window.getSelection()?.removeAllRanges();
  return () => names.forEach((name, i) => style.setProperty(name, before[i]!));
}

/**
 * Eats the click that a drag's release brings, if one comes. It outlives the
 * action on purpose: `onEnd` may remove the node before the click is sent.
 */
function swallowClick(): void {
  const eat = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    disarm();
  };
  const disarm = () => {
    clearTimeout(timer);
    window.removeEventListener('click', eat, true);
    window.removeEventListener('pointerdown', disarm, true);
  };
  window.addEventListener('click', eat, true);
  window.addEventListener('pointerdown', disarm, true);
  const timer = setTimeout(disarm, CLICK_WAIT_MS);
}

/**
 * For a drag cancelled with its pointer still down: the release, whenever it
 * comes, must not click either. Stops waiting once that pointer is gone.
 */
function swallowClickOnRelease(id: number): void {
  const names = ['pointerup', 'pointercancel', 'pointerdown', 'pointermove'];
  const watch = (e: Event) => {
    const p = e as PointerEvent;
    if (p.pointerId !== id || (p.type === 'pointermove' && p.buttons !== 0)) return;
    for (const name of names) window.removeEventListener(name, watch, true);
    if (p.type === 'pointerup') swallowClick();
  };
  for (const name of names) window.addEventListener(name, watch, true);
}

/** Svelte action. */
export function drag(node: HTMLElement, options: DragOptions): { update(o: DragOptions): void; destroy(): void } {
  const self = {
    cancel(): void {
      if (press) swallowClickOnRelease(press.id);
      cancel();
    },
  };
  let press: Press | null = null;

  function down(e: PointerEvent): void {
    if (e === spent || press) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target;
    if (!(target instanceof Element) || target.closest(NEVER_FROM)) return;
    if (options.canStart && !options.canStart(e)) return;
    const { direction } = options;
    const scrollers = scrollersOf(target, node, direction);
    if (!scrollers.every((el) => atEdge(el, direction))) return;
    press = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      direction,
      scrollers,
      samples: [{ t: e.timeStamp, along: 0 }],
      started: false,
      length: 0,
      distance: -1,
    };
    listen(true);
  }

  function listen(on: boolean): void {
    const set = on ? window.addEventListener : window.removeEventListener;
    for (const [name, handler] of [
      ['pointerdown', again],
      ['pointermove', move],
      ['pointerup', up],
      ['pointercancel', lost],
      ['dragstart', prevent],
    ] as const) {
      set.call(window, name, handler as EventListener, true);
    }
  }

  function end(): Press | null {
    const p = press;
    if (!p) return null;
    press = null;
    if (owner === self) owner = null;
    listen(false);
    p.restore?.();
    return p;
  }

  function cancel(): void {
    if (end()?.started) options.onCancel();
  }

  /** How far (x, y) is from where the press began: in its direction, and across it. */
  function offset(p: Press, x: number, y: number): { along: number; cross: number } {
    const dx = x - p.x;
    const dy = y - p.y;
    if (p.direction === 'right') return { along: dx, cross: Math.abs(dy) };
    return { along: p.direction === 'down' ? dy : -dy, cross: Math.abs(dx) };
  }

  /** Takes the finger to (x, y): decides at the slop, then reports the way. */
  function advance(x: number, y: number, t: number): void {
    const p = press;
    if (!p) return;
    const { along, cross } = offset(p, x, y);
    p.samples.push({ t, along });
    // Keep one sample from before the window, to know where it opened.
    while (p.samples.length > 2 && p.samples[1]!.t <= t - VELOCITY_WINDOW_MS) p.samples.shift();

    if (!p.started) {
      if (Math.max(Math.abs(along), cross) < DRAG_SLOP_PX) return;
      if (owner || along <= cross || !p.scrollers.every((el) => atEdge(el, p.direction))) {
        end();
        return;
      }
      owner = self;
      p.started = true;
      p.length = options.length();
      p.restore = stopSelecting();
      try {
        node.setPointerCapture(p.id);
      } catch {
        // No such pointer any more, or no capture at all (jsdom): window still hears it.
      }
      options.onStart();
      if (press !== p) return;
    }
    const distance = Math.max(0, along - DRAG_SLOP_PX);
    if (distance === p.distance) return;
    p.distance = distance;
    options.onMove(distance);
  }

  /** Px/ms over the last VELOCITY_WINDOW_MS. */
  function velocity({ samples }: Press): number {
    const last = samples[samples.length - 1]!;
    const [a, b] = samples as [Press['samples'][number], Press['samples'][number]];
    const from = last.t - VELOCITY_WINDOW_MS;
    if (a.t >= from) return last.t > a.t ? (last.along - a.along) / (last.t - a.t) : 0;
    // Where it was as the window opened: between two moves of one motion, or,
    // after a longer silence, still resting at the earlier one.
    const moving = b.t - a.t <= VELOCITY_WINDOW_MS;
    const then = moving ? a.along + ((b.along - a.along) * (from - a.t)) / (b.t - a.t) : a.along;
    return (last.along - then) / VELOCITY_WINDOW_MS;
  }

  function again(e: PointerEvent): void {
    // The same id again is a mouse whose release never arrived: a new press.
    if (e.pointerId !== press?.id) {
      spent = e;
      if (press?.started) swallowClickOnRelease(press.id);
    }
    cancel();
  }

  function move(e: PointerEvent): void {
    if (e.pointerId !== press?.id) return;
    // Released outside the window.
    if (e.pointerType === 'mouse' && e.buttons === 0) cancel();
    else advance(e.clientX, e.clientY, e.timeStamp);
  }

  function up(e: PointerEvent): void {
    if (e.pointerId !== press?.id) return;
    if (press.started) advance(e.clientX, e.clientY, e.timeStamp);
    const p = end();
    if (!p?.started) return;
    swallowClick();
    const commit = shouldCommit({ distance: p.distance, length: p.length, velocity: velocity(p) });
    options.onEnd(commit);
  }

  function lost(e: PointerEvent): void {
    if (e.pointerId === press?.id) cancel();
  }

  function prevent(e: Event): void {
    e.preventDefault();
  }

  /** An undecided press that may well become a drag. */
  function likely(p: Press, x: number, y: number): boolean {
    const { along, cross } = offset(p, x, y);
    return !owner && along >= HOLD_BACK_PX && along > cross && p.scrollers.every((el) => atEdge(el, p.direction));
  }

  // Stops native scrolling. It may run before or after the pointermove of the
  // same move, so it decides by itself. At the slop it can be too late: Safari
  // has probably begun its own pan by then, and would cancel the pointer.
  function touch(e: TouchEvent): void {
    const finger = e.touches.length === 1 ? e.touches[0] : undefined;
    if (finger) advance(finger.clientX, finger.clientY, e.timeStamp);
    if (!press || !e.cancelable) return;
    if (press.started || (finger && likely(press, finger.clientX, finger.clientY))) e.preventDefault();
  }

  // On the node from the outset: added at the press it would be too late to
  // cancel that press's scroll.
  node.addEventListener('pointerdown', down);
  node.addEventListener('touchmove', touch, { passive: false });

  return {
    update(o: DragOptions) {
      options = o;
    },
    destroy() {
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('touchmove', touch);
      cancel();
    },
  };
}

/**
 * For `{@attach draggable(() => ({ … }))}`. The options are asked for as they
 * are needed, never while attaching: a change of state neither ends a running
 * drag nor goes unnoticed.
 */
export function draggable(options: () => DragOptions): (node: HTMLElement) => () => void {
  return (node) =>
    drag(node, {
      get direction() {
        return options().direction;
      },
      canStart: (e) => options().canStart?.(e) ?? true,
      length: () => options().length(),
      onStart: () => options().onStart(),
      onMove: (distance) => options().onMove(distance),
      onEnd: (commit) => options().onEnd(commit),
      onCancel: () => options().onCancel(),
    }).destroy;
}
