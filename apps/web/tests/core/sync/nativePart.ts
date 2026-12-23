/**
 * Plan 3.1: a stand-in for the native part of the Android app (`Sender.kt` and
 * its store): one attempt to send a place, as `native-place.json` describes it.
 */
import type { Handoff, KeptPlace, NativeReturn } from '../../../src/platform/capacitor/bridge';
import { listenedAtOf, type ProgressRecord } from '../../../src/core/sync/records';

export type InDrive = { text: string; version: string } | null | 'unreachable' | 'unauthorized';
export type Attempt = { action: 'write'; record: ProgressRecord } | { action: 'keep' | 'retry' | 'nothing' };

const FIELDS = new Set([
  'schemaVersion', 'bookId', 'partFileId', 'partOffsetMs', 'bookPositionMs', 'speed', 'finished', 'updatedAt',
  'listenedAt', 'deviceId', 'deviceName', 'pendingConflict', 'markedBy', 'parId',
]);

/** The record, or null when it can't be read, is newer than this code, or holds a conflict. */
function plainRecord(text: string): ProgressRecord | null {
  try {
    const r = JSON.parse(text) as ProgressRecord;
    if (r.schemaVersion !== 1 || r.pendingConflict?.length) return null;
    return Object.keys(r).every((k) => FIELDS.has(k)) ? r : null;
  } catch {
    return null;
  }
}

export function attempt(
  handoff: Pick<Handoff, 'device' | 'book' | 'record' | 'base' | 'unsent' | 'question'>,
  known: NativeReturn['known'],
  listened: KeptPlace | null,
  drive: InDrive,
  now: string,
): Attempt {
  const base = known ? known.version : handoff.base;
  const record = known ? known.record : handoff.record;
  if (!listened && (known || !handoff.unsent)) return { action: 'nothing' };
  if (handoff.question) return { action: 'keep' };
  if (drive === 'unreachable' || drive === 'unauthorized') return { action: 'retry' };
  if ((drive?.version ?? null) !== base || (drive && !plainRecord(drive.text))) return { action: 'keep' };
  const { markedBy: _mark, ...rest } = record ?? {};
  const place = listened ?? { ...record!, listenedAt: listenedAtOf(record!) };
  return {
    action: 'write',
    record: {
      ...rest,
      schemaVersion: 1,
      bookId: handoff.book.id,
      partFileId: place.partFileId,
      partOffsetMs: place.partOffsetMs,
      bookPositionMs: place.bookPositionMs,
      speed: place.speed,
      finished: place.finished,
      listenedAt: place.listenedAt,
      updatedAt: now,
      deviceId: handoff.device.id,
      deviceName: handoff.device.name,
    },
  };
}
