/** The openings and credits that are left out (`core/library/edges.ts`), on this device and in Drive. How: `StampedStore`. */
import { changeEdges, mergeEdges, NO_EDGES, parseEdges, type AllEdges, type Edges } from '../library/edges';
import { StampedStore, type StoreDeps } from './stampedStore';

export class EdgeStore extends StampedStore<AllEdges> {
  constructor(deps: StoreDeps) {
    super({ what: 'the openings and credits', file: 'edges.json', local: 'bard-edges', none: NO_EDGES, parse: parseEdges, merge: mergeEdges }, deps);
  }

  /** `id`: see `edgesIdOf`. Resolves once it is stored here. Rejects, with nothing changed, when it can't be, or a newer Bard's is there. */
  change(id: string, to: Partial<Edges>): Promise<void> {
    return this.edit([id], (all, now) => changeEdges(all, id, to, now));
  }
}
