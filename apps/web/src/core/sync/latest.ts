/**
 * Picks the newest listening out of a "which position?" question (plan 1.5
 * Task 1). Pure; `tests/fixtures/latest-position.json` holds the shared cases
 * that the Android code (plan 3) must pass too.
 */
import {
  entryOf,
  listenedAtOf,
  SAME_PLACE_MS,
  sortEntries,
  timeOf,
  type ConflictEntry,
  type PendingOpenResult,
  type ProgressRecord,
} from './records';

export interface Latest {
  latest: ConflictEntry;
  /** Where Undo goes: this device's entry, else the next newest more than 30 s away. */
  previous: ConflictEntry | null;
}

function samePlace(a: ConflictEntry, b: ConflictEntry): boolean {
  return Math.abs(a.bookPositionMs - b.bookPositionMs) <= SAME_PLACE_MS;
}

/**
 * The question with this device's latest record in it, when that was listened
 * to later than what the question knows of this device: it may have been saved
 * after Drive was asked (plan 1.5 Task 2).
 */
export function withOwn(result: PendingOpenResult, own: ProgressRecord, deviceId: string): PendingOpenResult {
  const t = timeOf(listenedAtOf(own));
  if (result.kind === 'other-device') {
    const later = !result.local || t > timeOf(listenedAtOf(result.local));
    return later ? { ...result, local: own } : result;
  }
  if (own.deviceId !== deviceId) return result;
  const known = [...result.entries, ...(result.ownLatest ? [result.ownLatest] : [])];
  if (known.some((e) => e.deviceId === deviceId && timeOf(e.listenedAt) >= t)) return result;
  // As `SyncEngine.open` lists it: an entry of its own, or beside the one it is near.
  const entry: ConflictEntry = { ...entryOf(own), offline: true };
  if (result.entries.some((e) => samePlace(e, entry))) return { ...result, ownLatest: entry };
  return { ...result, entries: sortEntries([...result.entries, entry]) };
}

export function pickLatest(result: PendingOpenResult, deviceId: string): Latest {
  let entries: ConflictEntry[];
  let isHere: (e: ConflictEntry) => boolean;
  if (result.kind === 'conflict') {
    isHere = (e) => e.deviceId === deviceId;
    const own = result.ownLatest;
    entries = own ? [...result.entries.filter((e) => !isHere(e) || !samePlace(e, own)), own] : result.entries;
  } else {
    // The local copy is this device's place even when another device wrote it
    // (it was adopted, or applied by `open`).
    const here = result.local ? entryOf(result.local) : null;
    entries = here ? [here, entryOf(result.remote)] : [entryOf(result.remote)];
    isHere = (e) => e === here;
  }
  const sorted = sortEntries(entries);
  const newest = sorted[0]!;
  // Equal times: stay on this device's entry.
  const latest = sorted.find((e) => isHere(e) && timeOf(e.listenedAt) === timeOf(newest.listenedAt)) ?? newest;
  if (isHere(latest)) return { latest, previous: null }; // nothing moves
  const previous =
    sorted.find(isHere) ??
    sorted.find((e) => !samePlace(e, latest)) ??
    null;
  return { latest, previous };
}
