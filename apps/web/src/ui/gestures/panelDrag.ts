/** Plan 1.7 Task 4: a sheet or drawer that a drag moves out of view, which closes it. */
import { tick } from 'svelte';
import { isEInk } from '../stores/eInk';
import { reducedMotion, settleMs } from '../playerLayer';
import { COMMIT_FRACTION, draggable, type DragOptions } from './drag';

const EASING = 'cubic-bezier(0.3, 0.7, 0.2, 1)';

type Attach = (node: HTMLElement) => () => void;

export interface PanelDrag {
  /** On the panel itself, which exists only while it is open. */
  panel: Attach;
  /** On a part that drags it even when the panel is scrolled. */
  handle: Attach;
  /** On what fades with it. */
  backdrop: Attach;
  /** On its way out: `onClose` comes at the end, and nothing else may ask for it. */
  closing(): boolean;
}

/** For keys pressed while a panel is on its way out: they do nothing in it, and the browser keeps its own (F5, Ctrl+R). */
export function holdBackKey(e: KeyboardEvent): void {
  if (['Enter', ' ', 'Tab', 'Escape'].includes(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) e.preventDefault();
}

/** `onClose` is asked for as it is needed; without one, nothing moves. */
export function panelDrag(direction: 'down' | 'right', onClose: () => (() => void) | undefined): PanelDrag {
  let panel: HTMLElement | null = null;
  let backdrop: HTMLElement | null = null;
  let closing = false;
  /** Px out of its place: now, and when the drag took it. */
  let at = 0;
  let from = 0;
  /** Px until it is out of view. */
  let way = 1;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function measure(): void {
    if (panel) way = Math.max(1, direction === 'right' ? panel.offsetWidth : panel.offsetHeight);
  }

  /** Where it is seen, also in the middle of a movement. */
  function seen(): number {
    const m = panel && /^matrix\((.+)\)$/.exec(getComputedStyle(panel).transform);
    return m ? Math.max(0, Number(m[1]!.split(',')[direction === 'right' ? 4 : 5])) : 0;
  }

  function place(px: number): void {
    at = px;
    if (panel) panel.style.transform = `translate${direction === 'right' ? 'X' : 'Y'}(${px}px)`;
    if (backdrop) backdrop.style.opacity = String(Math.max(0, 1 - px / way));
  }

  function glide(ms: number): void {
    if (panel) panel.style.transition = ms ? `transform ${ms}ms ${EASING}` : '';
    if (backdrop) backdrop.style.transition = ms ? `opacity ${ms}ms ${EASING}` : '';
  }

  /** At rest nothing may stay: a transform would hold the panel's fixed children. */
  function clear(): void {
    clearTimeout(timer);
    for (const name of ['transform', 'transition', 'pointer-events']) panel?.style.removeProperty(name);
    for (const name of ['opacity', 'transition']) backdrop?.style.removeProperty(name);
  }

  function settle(to: number, done: () => void): void {
    clearTimeout(timer);
    const left = Math.min(1, Math.abs(to - at) / way);
    if (left === 0 || reducedMotion()) {
      done();
      return;
    }
    const ms = settleMs(left);
    void panel?.offsetHeight; // the movement starts from here, not from the last frame
    glide(ms);
    place(to);
    timer = setTimeout(done, ms);
  }

  function back(): void {
    if (panel) settle(0, clear);
  }

  function close(): void {
    closing = true;
    if (panel) panel.style.pointerEvents = 'none';
    measure(); // it may have grown meanwhile
    settle(way, () => {
      const closed = panel;
      onClose()?.();
      void tick().then(() => {
        if (!panel || panel !== closed) return;
        // Still open: "Discard your changes?" was declined, or it shows something else now.
        closing = false;
        panel.style.pointerEvents = '';
        glide(0);
        measure();
        place(way);
        back();
      });
    });
  }

  const options: DragOptions = {
    direction,
    canStart: () => !closing && !!onClose(),
    length: () => {
      measure();
      from = seen();
      // Caught on its way, what is already gone counts towards COMMIT_FRACTION.
      return way - from / COMMIT_FRACTION;
    },
    onStart: () => {
      clearTimeout(timer);
      // An entry animation would win over the drag; cancelled, it does not start again.
      for (const node of [panel, backdrop]) node?.getAnimations?.().forEach((a) => a.cancel());
      glide(0);
      place(from);
    },
    // On an e-ink screen it stays where it is until the finger lifts.
    onMove: (px) => void (isEInk() || place(from + px)),
    onEnd: (commit) => (commit ? close() : back()),
    onCancel: back,
  };
  const handle = draggable(() => options);

  return {
    handle,
    panel(node) {
      panel = node;
      const off = handle(node);
      return () => {
        panel = null; // so that a running drag ends in nothing
        off();
        clearTimeout(timer);
        closing = false;
      };
    },
    backdrop(node) {
      backdrop = node;
      return () => void (backdrop = null);
    },
    closing: () => closing,
  };
}
