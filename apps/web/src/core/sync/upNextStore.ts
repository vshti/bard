/** The "Up next" list (`core/library/upNext.ts`), on this device and in Drive: see `BookListStore`. */
import type { KeyValueStore } from '../../platform/types';
import { mergeUpNext, NOTHING_NEXT, parseUpNext, type UpNext } from '../library/upNext';
import { BookListStore } from './bookListStore';
import type { AppDataStore } from './syncEngine';

export class UpNextStore extends BookListStore<UpNext> {
  constructor(deps: { remote: AppDataStore; local: KeyValueStore; now?: () => Date }) {
    super({ file: 'upNext.json', key: 'bard-up-next', none: NOTHING_NEXT, parse: parseUpNext, merge: mergeUpNext }, deps);
  }
}
