/**
 * Plan 1.3 Task 6: controls visibility (auto-hide).
 *
 * `createIdleTracker` is a small refcounted idle timer: activity shows the
 * chrome and re-arms; any active hold ('menu', 'drag', 'focus') blocks
 * hiding; releasing the last hold re-arms. `controlsShown` combines the
 * stored mode with the idle state. The timeout values (2500 ms wide /
 * 4000 ms narrow) are consumer decisions — this module just takes one.
 */
import { writable, type Readable } from 'svelte/store';

export type ControlsMode = import('./stores/playerPrefs').ControlsMode;

export interface IdleTracker {
  /** True while the chrome should be shown. */
  visible: Readable<boolean>;
  /** Show, then re-arm the timeout. Does not override an active hold. */
  activity(): void;
  /** Block hiding until every reason is released. */
  hold(reason: string): void;
  /** Release one hold; re-arms the timer when the last one goes. */
  release(reason: string): void;
  /** Stop all timers and freeze the current visibility. */
  dispose(): void;
}

export interface IdleTrackerOptions {
  timeoutMs: number;
  initiallyVisible: boolean;
  setTimer?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export function createIdleTracker(opts: IdleTrackerOptions): IdleTracker {
  const setTimer = opts.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = opts.clearTimer ?? ((id) => clearTimeout(id));

  let visible = opts.initiallyVisible;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const holds = new Set<string>();

  // A plain writable: the tracker owns the value and pushes updates, so no
  // start/stop lifecycle is involved.
  const store = writable<boolean>(visible);

  function setVisible(v: boolean): void {
    if (visible === v) return;
    visible = v;
    store.set(v);
  }

  function cancelTimer(): void {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  }

  function arm(): void {
    cancelTimer();
    if (disposed || holds.size > 0) return;
    timer = setTimer(() => {
      timer = null;
      // A hold may have started while the timer was pending.
      if (holds.size === 0) setVisible(false);
    }, opts.timeoutMs);
  }

  // Arm once up front so a tracker that starts visible still hides when idle.
  arm();

  return {
    visible: store,
    activity(): void {
      if (disposed) return;
      setVisible(true);
      arm();
    },
    hold(reason: string): void {
      if (disposed) return;
      holds.add(reason);
      cancelTimer();
    },
    release(reason: string): void {
      if (disposed) return;
      if (holds.delete(reason) && holds.size === 0) arm();
    },
    dispose(): void {
      disposed = true;
      cancelTimer();
      holds.clear();
    },
  };
}

/** Whether the chrome shows: pin always, hide never, auto follows idle. */
export function controlsShown(mode: ControlsMode, idleVisible: boolean): boolean {
  return mode === 'pin' || (mode === 'auto' && idleVisible);
}