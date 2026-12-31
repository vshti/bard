/** The earlier readings of books (`core/library/readings.ts`), on this device and in Drive. How: `StampedStore`. */
import { mergeReadings, NO_READINGS, parseReadings, type Readings } from '../library/readings';
import { StampedStore, type StoreDeps } from './stampedStore';

export class ReadingsStore extends StampedStore<Readings> {
  constructor(deps: StoreDeps) {
    super({ what: 'the earlier readings of books', file: 'readings.json', local: 'bard-readings', none: NO_READINGS, parse: parseReadings, merge: mergeReadings }, deps);
  }

  /** Resolves once it is stored here. Rejects, with nothing changed, when it can't be, or a newer Bard's is there. */
  change(next: (all: Readings, now: Date) => Readings): Promise<void> {
    return this.edit(null, next);
  }
}
