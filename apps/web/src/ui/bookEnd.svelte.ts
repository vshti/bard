/** That a book has just ended here, for its ending. */
import { fromStore, writable, type Writable } from 'svelte/store';
import { getAppContext, progressByBook } from './stores/app';

/** The book whose ending shows. */
export const ending: Writable<string | null> = writable(null);

/**
 * The book `openId` once it is finished while it is open, by this device: opening an old one says nothing. `isPlaying`
 * tells of a book that is over before anything was known of it. Call it while a component is being set up.
 */
export function bookEnd(openId: () => string | null, isPlaying: () => boolean): { readonly id: string | null; clear(): void } {
  const progress = fromStore(progressByBook);
  /** Undefined: nothing is known of it, as while Bard starts, or of one that has just begun. */
  const record = $derived(progress.current[openId() ?? '']);
  let before: { id: string | null; finished: boolean | undefined; heard: boolean } = { id: null, finished: undefined, heard: false };
  let ended = $state<string | null>(null);
  $effect(() => {
    const id = openId();
    const now = { id, finished: record?.finished, heard: isPlaying() || (before.id === id && before.heard) };
    if (now.id !== before.id || !now.finished) ended = null;
    else if (before.finished === false || (before.finished === undefined && before.heard)) {
      const own = getAppContext()?.device?.id;
      if (own === undefined || record!.deviceId === own || record!.markedBy === own) ended = now.id;
    }
    before = now;
  });
  return {
    get id() {
      return ended;
    },
    clear() {
      ended = null;
    },
  };
}
