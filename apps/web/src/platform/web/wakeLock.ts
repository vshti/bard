/**
 * Plan 1.5 Task 4: keeps the screen on through the Screen Wake Lock API.
 *
 * The browser lets go of the lock by itself whenever the page is hidden, and
 * sometimes at other moments (low battery). It is asked again when the page
 * becomes visible, never in a loop while it stays visible.
 *
 * WebKit also refuses the first request of a page load when the last tap is
 * more than a few seconds old, as it is after a book that was slow to open.
 * That says nothing about the device either: the next tap or key asks again.
 */
import type { ScreenLock } from '../types';

export function createScreenLock({
  onRefused,
  nav = navigator,
  doc = document,
}: {
  onRefused: () => void;
  nav?: Navigator;
  doc?: Document;
}): ScreenLock {
  // Missing in older browsers and on insecure pages, whatever the types say.
  const supported = typeof (nav as Partial<Navigator>).wakeLock?.request === 'function';
  let wanted = false;
  let disposed = false;
  /** One request at a time; `wanted` is read again when it is answered. */
  let pending = false;
  /** The page was hidden during the request, so its answer says nothing about the device. */
  let interrupted = false;
  let held: WakeLockSentinel | null = null;

  /** Without `userActivation` there is no telling, so a refusal counts. */
  const tappedJustNow = (): boolean => (nav as Partial<Navigator>).userActivation?.isActive ?? true;

  // `pointerup`, not `click`: the player swallows some clicks. Adding the same
  // listener again does nothing, so they never stack.
  const onGesture = (): void => void ask();
  function awaitGesture(): void {
    doc.addEventListener('pointerup', onGesture, true);
    doc.addEventListener('keydown', onGesture, true);
  }
  function stopAwaitingGesture(): void {
    doc.removeEventListener('pointerup', onGesture, true);
    doc.removeEventListener('keydown', onGesture, true);
  }

  const letGo = (lock: WakeLockSentinel): void => void lock.release().catch(() => {});

  async function ask(): Promise<void> {
    // WebKit can release a lock without the event, so `released` is read too.
    if (!wanted || pending || (held && !held.released) || doc.visibilityState !== 'visible') return;
    pending = true;
    interrupted = false;
    const tapped = tappedJustNow();
    let lock: WakeLockSentinel | null = null;
    try {
      lock = await nav.wakeLock.request('screen');
    } catch {
      // Refused: handled below.
    }
    pending = false;
    if (lock && !wanted) return letGo(lock);
    if (lock) stopAwaitingGesture();
    if (lock && !lock.released) {
      held = lock;
      lock.addEventListener('release', () => {
        if (held === lock) held = null;
      });
      return;
    }
    if (interrupted) return ask(); // does nothing while the page is still hidden
    if (!lock && wanted) {
      // A tap during the request is as good as the next one.
      if (!tapped) return tappedJustNow() ? ask() : awaitGesture();
      wanted = false;
      stopAwaitingGesture();
      onRefused();
    }
  }

  function onVisibility(): void {
    if (doc.visibilityState !== 'visible') interrupted = true;
    else void ask();
  }

  function set(on: boolean): void {
    if (!supported || disposed) return;
    wanted = on;
    if (on) return void ask();
    stopAwaitingGesture();
    const lock = held;
    held = null;
    if (lock) letGo(lock);
  }

  if (supported) doc.addEventListener('visibilitychange', onVisibility);

  return {
    supported,
    set,
    dispose() {
      set(false);
      disposed = true;
      doc.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
