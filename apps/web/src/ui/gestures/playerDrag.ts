/** Plan 1.7 Task 3: the drags that move the full player, down from itself and up from the small one. */
import { get } from 'svelte/store';
import { growFrom, playerLayer, travelDistance } from '../playerLayer';
import { isEInk } from '../stores/eInk';
import { openResult } from '../stores/app';
import { COMMIT_FRACTION, type DragOptions } from './drag';

// The question ends a running drag, wherever the finger is.
openResult.subscribe((asked) => {
  if (asked) playerLayer.cancel();
});

export function playerDrag(direction: 'up' | 'down'): DragOptions {
  const up = direction === 'up';
  let way = 1;
  let from = 0;
  let px = 0;

  function allowed(): boolean {
    if (get(openResult)) return false;
    const phase = get(playerLayer.phase);
    // The scene can be caught on its way; the small player is out of reach then.
    return up ? phase === 'closed' : phase === 'open' || phase === 'settling';
  }

  /** The window has another height: the way has too, and the scene stays where the finger holds it. */
  function resized(): void {
    const was = way;
    way = Math.max(1, travelDistance());
    from = 1 - ((1 - from) * was) / way;
    follow();
  }

  function follow(): void {
    if (isEInk()) return; // it goes when the finger lifts
    playerLayer.drag(from + ((up ? 1 : -1) * px) / way);
  }

  return {
    direction,
    canStart: allowed,
    length: () => {
      way = Math.max(1, travelDistance());
      from = get(playerLayer.progress);
      // Caught on its way, what is already gone counts towards COMMIT_FRACTION.
      const gone = up ? from : 1 - from;
      return way * (1 - gone / COMMIT_FRACTION);
    },
    // Asked again: things may have changed since the press. The layer ignores a drag it was not given.
    onStart: () => {
      px = 0;
      if (allowed()) {
        growFrom(null);
        playerLayer.grab();
      }
      window.addEventListener('resize', resized);
    },
    onMove: (distance) => {
      px = distance;
      follow();
    },
    onEnd: (commit) => {
      window.removeEventListener('resize', resized);
      if (commit) playerLayer.release(up ? 'open' : 'closed');
      else playerLayer.cancel();
    },
    onCancel: () => {
      window.removeEventListener('resize', resized);
      playerLayer.cancel();
    },
  };
}
