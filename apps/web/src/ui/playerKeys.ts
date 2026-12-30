/**
 * Plan 6.1: a keyboard plays and pauses with the spacebar, and skips with the arrows left and right, wherever a book
 * is in the player; on the full player, up and down are the volume, and Escape closes it. An open ebook has its own keys (`Reader.svelte`).
 */
import { get } from 'svelte/store';
import { leavePlayer, playerLayer } from './playerLayer';
import { showFlash, skipStep } from './skip';
import { controllerState, hiddenBooks, volumeRev, type AppContext } from './stores/app';

/** A key that is held skips no faster than this: the place would be gone in a second. */
const REPEAT_MS = 400;
const VOLUME_STEP = 0.05;

/** Menus, sheets and questions have the keys while they are open. */
const OVER = '[role="dialog"], [role="alertdialog"], [role="menu"], .sheet, .popover, .drawer';
/** These have a use of their own for these keys. */
/** `data-own-arrows`: a slider that keeps the arrows also when it was only clicked, as they would do something else. */
const OWN_KEYS = 'input:not([type="range"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="tab"]';

export function installPlayerKeys(ctx: Pick<AppContext, 'controller'>, isElsewhere: () => boolean): () => void {
  const { controller } = ctx;
  let skippedAt = -Infinity;
  /**
   * The focus is moved by Tab, not by clicks. `:focus-visible` can't tell: with any key it becomes true for a button
   * that was clicked.
   */
  let tabs = false;

  function act(e: KeyboardEvent, onPlayer: boolean): (() => void) | null {
    const skip = (side: 'back' | 'forward') => (): void => {
      if (e.repeat && e.timeStamp - skippedAt < REPEAT_MS) return;
      skippedAt = e.timeStamp;
      skipStep(ctx, side);
    };
    const louder = (by: number) => (): void => {
      const volume = Math.round(Math.min(1, Math.max(0, controller.volume + by)) * 100) / 100;
      controller.setVolume(volume);
      volumeRev.update((n) => n + 1);
      showFlash({ kind: 'volume', percent: Math.round(volume * 100) });
    };
    switch (e.key) {
      case ' ': return () => void (e.repeat || controller.togglePlay());
      case 'ArrowLeft': return skip('back');
      case 'ArrowRight': return skip('forward');
      case 'ArrowUp': return onPlayer && controller.canSetVolume ? louder(VOLUME_STEP) : null;
      case 'ArrowDown': return onPlayer && controller.canSetVolume ? louder(-VOLUME_STEP) : null;
      default: return null;
    }
  }

  const onPointer = (): void => void (tabs = false);

  /** What lies over the player closes with the same key, perhaps before `onKey` hears of it. */
  let wasOver = false;
  const noteOver = (e: KeyboardEvent): void => void (e.key === 'Escape' && (wasOver = !!document.querySelector(`${OVER}, .maps-panel`)));

  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Tab') tabs = true;
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (e.key === 'Escape') {
      if (!wasOver && !isElsewhere() && !e.isComposing && get(playerLayer.phase) === 'open') {
        e.preventDefault();
        leavePlayer();
      }
      return;
    }
    const st = get(controllerState);
    if (!st?.bookId || isElsewhere()) return;
    if (!st.playing && get(hiddenBooks).has(st.bookId)) return; // no player shows it
    const phase = get(playerLayer.phase);
    if ((phase !== 'closed' && phase !== 'open') || document.querySelector(OVER)) return;
    const at = e.target instanceof HTMLElement ? e.target : null;
    if (at?.closest(OWN_KEYS)) return;
    if (e.key !== ' ' && at?.closest('[data-own-arrows]')) return;
    // What was reached by the keyboard keeps its keys. A button that was clicked only has the focus left over.
    const control = at?.closest<HTMLElement>(e.key === ' ' ? 'button, summary, [role="button"], input' : 'input') ?? null;
    if (control && tabs) return;
    const run = act(e, phase === 'open');
    if (!run) return;
    e.preventDefault();
    control?.blur(); // or the button would be pressed as the key comes up
    run();
  }

  window.addEventListener('keydown', noteOver, true);
  window.addEventListener('keydown', onKey);
  window.addEventListener('pointerdown', onPointer, true);
  return () => {
    window.removeEventListener('keydown', noteOver, true);
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('pointerdown', onPointer, true);
  };
}
