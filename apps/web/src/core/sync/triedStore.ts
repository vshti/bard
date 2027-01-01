/** The books that are only tried (`core/library/tried.ts`), on this device and in Drive. How: `StampedStore`. */
import { changeTried, triedIds, mergeTried, NONE_TRIED, parseTried, type TriedBooks } from '../library/tried';
import { StampedStore, type StoreDeps } from './stampedStore';

export class TriedStore extends StampedStore<TriedBooks> {
  constructor(deps: StoreDeps) {
    super({ what: 'the tried books', file: 'tried.json', local: 'bard-tried', none: NONE_TRIED, parse: parseTried, merge: mergeTried }, deps);
  }

  /** Called with all that are tried, whenever that changed. */
  onChange(fn: (ids: Set<string>) => void): () => void {
    return this.watch((all) => fn(triedIds(all)));
  }

  /** Resolves once it is stored here. Rejects, with nothing changed, when it can't be, or a newer Bard's is there. */
  change(bookIds: string[], tried: boolean): Promise<void> {
    return this.edit(bookIds, (all, now) => changeTried(all, bookIds, tried, now));
  }
}
