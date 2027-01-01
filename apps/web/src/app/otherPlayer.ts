/** What a linked device plays, from moment to moment: it says so once a second, and between two words the clock goes on. */
import type { IndexEntry } from '../core/library/index';
import type { LinkedDevice } from './links';

/** Nothing was heard for so long: the place stands still. */
const AHEAD_MS = 4_000;

export interface OtherSpot {
  partIndex: number;
  offsetMs: number;
  bookMs: number;
}

/** Null while this device doesn't know that file of the book. */
export function spotOf(d: Pick<LinkedDevice, 'said' | 'heardAt'>, entry: Pick<IndexEntry, 'parts'> | undefined, now = Date.now()): OtherSpot | null {
  const { said } = d;
  const partIndex = entry?.parts.findIndex((p) => p.fileId === said?.file) ?? -1;
  if (!said || !entry || partIndex < 0) return null;
  const passed = said.sounds ? Math.min(Math.max(0, now - d.heardAt), AHEAD_MS) * (said.rate ?? 1) : 0;
  const offsetMs = (said.ms ?? 0) + passed;
  const before = entry.parts.slice(0, partIndex).reduce((sum, p) => sum + p.durationMs, 0);
  return { partIndex, offsetMs, bookMs: before + offsetMs };
}
