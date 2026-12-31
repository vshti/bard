/** The "Up next" list (`core/library/upNext.ts`), on this device and in Drive. How: `StampedStore`. */
import { mergeUpNext, NOTHING_NEXT, parseUpNext, type UpNext } from '../library/upNext';
import { StampedStore, type StoreDeps } from './stampedStore';

export class UpNextStore extends StampedStore<UpNext> {
  constructor(deps: StoreDeps) {
    super({ what: 'the "Up next" list', file: 'upNext.json', local: 'bard-up-next', none: NOTHING_NEXT, parse: parseUpNext, merge: mergeUpNext }, deps);
  }

  /** Resolves once it is stored here. Rejects, with nothing changed, when it can't be, or a newer Bard's is there. */
  change(next: (all: UpNext, now: Date) => UpNext): Promise<void> {
    return this.edit(null, next); // a move may give others new numbers too
  }
}
