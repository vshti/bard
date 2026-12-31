/** The hidden books (`core/library/hidden.ts`), on this device and in Drive. How: `StampedStore`. */
import { changeHidden, hiddenIds, mergeHidden, NONE_HIDDEN, parseHidden, type HiddenBooks } from '../library/hidden';
import { StampedStore, type StoreDeps } from './stampedStore';

export class HiddenStore extends StampedStore<HiddenBooks> {
  constructor(deps: StoreDeps) {
    super({ what: 'the hidden books', file: 'hidden.json', local: 'bard-hidden', none: NONE_HIDDEN, parse: parseHidden, merge: mergeHidden }, deps);
  }

  /** Called with all that are hidden, whenever that changed. */
  onChange(fn: (ids: Set<string>) => void): () => void {
    return this.watch((all) => fn(hiddenIds(all)));
  }

  /** Resolves once it is stored here. Rejects, with nothing changed, when it can't be, or a newer Bard's is there. */
  change(bookIds: string[], hidden: boolean): Promise<void> {
    return this.edit(bookIds, (all, now) => changeHidden(all, bookIds, hidden, now));
  }
}
