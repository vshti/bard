/**
 * What the reader said is fine in the library check-up, by the key of `core/library/checkup.ts`, on this device and in
 * Drive. The same list as of the hidden books, which don't show either.
 */
import { changeHidden, hiddenIds, mergeHidden, NONE_HIDDEN, parseHidden, type HiddenBooks } from '../library/hidden';
import { StampedStore, type StoreDeps } from './stampedStore';

export const SETTLED_FILE = 'checkup.json';

export class SettledStore extends StampedStore<HiddenBooks> {
  constructor(deps: StoreDeps) {
    super({ what: 'what is fine in the library', file: SETTLED_FILE, local: 'bard-checkup', none: NONE_HIDDEN, parse: parseHidden, merge: mergeHidden }, deps);
  }

  onChange(fn: (keys: Set<string>) => void): () => void {
    return this.watch((all) => fn(hiddenIds(all)));
  }

  /** Resolves once it is stored here. Rejects, with nothing changed, when it can't be, or a newer Bard's is there. */
  change(key: string, isFine: boolean): Promise<void> {
    return this.edit([key], (all, now) => changeHidden(all, [key], isFine, now));
  }
}
