/** The chapters that were found in audiobooks (`core/library/foundChapters.ts`), on this device and in Drive. How: `StampedStore`. */
import { FOUND_FILE, mergeFound, NONE_FOUND, parseFound, setFound, type AllFound, type FoundChapters } from '../library/foundChapters';
import { StampedStore, type StoreDeps } from './stampedStore';

export class FoundStore extends StampedStore<AllFound> {
  constructor(deps: StoreDeps) {
    super({ what: 'the chapters that were found', file: FOUND_FILE, local: 'bard-found-chapters', none: NONE_FOUND, parse: parseFound, merge: mergeFound }, deps);
  }

  /** Resolves once it is stored here. Rejects, with nothing changed, when it can't be, or a newer Bard's is there. */
  change(bookId: string, to: Omit<FoundChapters, 'at'>): Promise<void> {
    return this.edit([bookId], (all, now) => setFound(all, bookId, to, now));
  }
}
