/**
 * Picks the newest listening out of a "which position?" question (plan 1.5
 * Task 1). Pure; `tests/fixtures/latest-position.json` holds the shared cases
 * that the Android code (plan 3) must pass too.
 */
import {
  entryOf,
  listenedAtOf,
  sortEntries,
  timeOf,
  type ConflictEntry,
  type OpenResult,
  type PendingOpenResult,
  type ProgressRecord,
} from './records';
import { samePlace, type BookParts } from './place';

export interface Latest {
  latest: ConflictEntry;
  /** Where Undo goes: this device's entry, else the next newest more than 30 s away. */
  previous: ConflictEntry | null;
}

/**
 * The question with this device's latest record in it, when that was listened
 * to later than what the question knows of this device: it may have been saved
 * after Drive was asked (plan 1.5 Task 2).
 */
export function withOwn(result: PendingOpenResult, own: ProgressRecord, deviceId: string, book?: BookParts): PendingOpenResult {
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
  if (result.entries.some((e) => samePlace(e, entry, book))) return { ...result, ownLatest: entry };
  return { ...result, entries: sortEntries([...result.entries, entry]) };
}

/**
 * Plan 3.1: a place came back from the native part, but Drive can't be read to
 * ask anew. The question before, with the local copy as it is now in it; null
 * when that leaves nothing to ask, as the other device's place is where the
 * native part went on.
 */
export function withReturned(
  question: PendingOpenResult,
  here: OpenResult,
  deviceId: string,
  book?: BookParts,
): PendingOpenResult | null {
  const { returns } = here;
  const add = (conflict: ConflictQuestion, places: ConflictEntry[]): PendingOpenResult => {
    const far = places.filter((p) => !conflict.entries.some((e) => samePlace(e, p, book)));
    return { ...conflict, returns, entries: sortEntries([...conflict.entries, ...far]) };
  };
  if (here.kind === 'conflict') {
    const before = question.kind === 'conflict' ? question.entries : [question.remote, question.local].flatMap((r) => (r ? [entryOf(r)] : []));
    return add(here, before);
  }
  if (here.kind !== 'ok') return { ...question, returns };
  const { record } = here;
  if (question.kind === 'other-device') {
    return samePlace(record, question.remote, book) ? null : { ...question, returns, local: record };
  }
  return withOwn(add(question, [{ ...entryOf(record), offline: true }]), record, deviceId, book);
}

type ConflictQuestion = Extract<OpenResult, { kind: 'conflict' }>;

export function pickLatest(result: PendingOpenResult, deviceId: string, book?: BookParts): Latest {
  let entries: ConflictEntry[];
  let isHere: (e: ConflictEntry) => boolean;
  if (result.kind === 'conflict') {
    isHere = (e) => e.deviceId === deviceId;
    const own = result.ownLatest;
    entries = own ? [...result.entries.filter((e) => !isHere(e) || !samePlace(e, own, book)), own] : result.entries;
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
    sorted.find((e) => !samePlace(e, latest, book)) ??
    null;
  return { latest, previous };
}
