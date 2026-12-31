/** The hidden books (`core/library/hidden.ts`), on this device and in Drive: see `BookListStore`. */
import type { KeyValueStore } from '../../platform/types';
import { changeHidden, hiddenIds, mergeHidden, NONE_HIDDEN, parseHidden, type HiddenBooks } from '../library/hidden';
import { BookListStore } from './bookListStore';
import type { AppDataStore } from './syncEngine';

export class HiddenStore extends BookListStore<HiddenBooks> {
  constructor(deps: { remote: AppDataStore; local: KeyValueStore; now?: () => Date }) {
    super({ file: 'hidden.json', key: 'bard-hidden', none: NONE_HIDDEN, parse: parseHidden, merge: mergeHidden }, deps);
  }

  /** Called with all that are hidden, whenever that changed. */
  onChange(fn: (ids: Set<string>) => void): () => void {
    return this.onList((all) => fn(hiddenIds(all)));
  }

  /** Resolves once it is stored here. Rejects, with nothing changed, when it can't be, or a newer Bard's is there. */
  change(bookIds: string[], hidden: boolean): Promise<void> {
    return this.edit((all, now) => changeHidden(all, bookIds, hidden, now));
  }
}
