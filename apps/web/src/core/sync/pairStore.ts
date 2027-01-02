/** Which audiobook is the voice of which ebook (`core/pairing/pairs.ts`), on this device and in Drive. How: `StampedStore`. */
import { changePair, mergePairs, NO_PAIRS, parsePairs, settlePair, type AllPairs, type Outcome } from '../pairing/pairs';
import { StampedStore, type StoreDeps } from './stampedStore';

export class PairStore extends StampedStore<AllPairs> {
  constructor(deps: StoreDeps) {
    super({ what: 'the paired books', file: 'pairs.json', local: 'bard-pairs', none: NO_PAIRS, parse: parsePairs, merge: mergePairs }, deps);
  }

  /** Resolves once it is stored here. Rejects, with nothing changed, when it can't be, or a newer Bard's is there. `to` null: no longer. */
  change(ebookId: string, to: string | null): Promise<void> {
    return this.edit([ebookId], (all, now) => changePair(all, ebookId, to, now));
  }

  settle(ebookId: string, to: string, done: Outcome): Promise<void> {
    return this.edit([ebookId], (all) => settlePair(all, ebookId, to, done));
  }
}
