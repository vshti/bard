/**
 * Plan 3.1 (R13): checks what the native part gives back. It repeats a return
 * until told that it was taken, so one unreadable file there could keep Bard
 * from opening any book, for ever. Each part counts by itself: a good place is
 * taken even beside a bad one.
 */
import { timeOf, type ProgressRecord } from '../../core/sync/records';
import type { KeptPlace, NativeReturn } from './bridge';

type Fields = Record<string, unknown>;

const isFields = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTime = (v: unknown): boolean => typeof v === 'string' && Number.isFinite(Date.parse(v));
/** A length or a moment in ms. */
const isMs = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isId = (v: unknown): boolean => typeof v === 'string' && v !== '';
const orNull = (v: unknown, test: (v: unknown) => boolean): boolean => v === null || test(v);

const isPlace = (v: Fields): boolean => isId(v.partFileId) && isMs(v.partOffsetMs) && isMs(v.bookPositionMs);
const isHeard = (v: Fields): boolean => isPlace(v) && isTime(v.listenedAt);
const isSpeed = (v: unknown): boolean => typeof v === 'number' && v > 0 && v < 10;

function isRecord(v: unknown, bookId: string): v is ProgressRecord {
  if (!isFields(v) || v.schemaVersion !== 1 || v.bookId !== bookId) return false;
  // A book marked at its start may have no file in it.
  if (typeof v.partFileId !== 'string' || !isMs(v.partOffsetMs) || !isMs(v.bookPositionMs)) return false;
  if (!isSpeed(v.speed) || typeof v.finished !== 'boolean' || !isTime(v.updatedAt)) return false;
  if (typeof v.deviceId !== 'string' || typeof v.deviceName !== 'string') return false;
  if (v.listenedAt !== undefined && !isTime(v.listenedAt)) return false;
  const pending = v.pendingConflict;
  if (pending === undefined) return true;
  return (
    Array.isArray(pending) &&
    pending.every((e) => isFields(e) && isHeard(e) && typeof e.deviceId === 'string' && typeof e.deviceName === 'string')
  );
}

const isKnown = (v: unknown, bookId: string): v is NonNullable<NativeReturn['known']> =>
  isFields(v) && isId(v.version) && typeof v.heard === 'boolean' && isRecord(v.record, bookId);

const isKept = (v: unknown): v is KeptPlace =>
  isFields(v) &&
  isHeard(v) &&
  timeOf(v.listenedAt as string) > 0 &&
  isSpeed(v.speed) &&
  typeof v.finished === 'boolean' &&
  orNull(v.base, isId);

const isMoved = (v: unknown): v is NonNullable<NativeReturn['moved']> =>
  isFields(v) && orNull(v.from, isKept) && isMs(v.toMs) && typeof v.deviceName === 'string';

const isSleep = (v: unknown): boolean =>
  isFields(v) && ((v.kind === 'endOfChapter' && (v.chapter === undefined || (isMs(v.chapter) && Number.isInteger(v.chapter)))) || (v.kind === 'minutes' && isMs(v.endsAtMs)));

const isSpot = (v: unknown): boolean => isFields(v) && isId(v.fileId) && isMs(v.offsetMs);
const isAwake = (v: unknown): boolean => isFields(v) && isSpot(v.set) && isSpot(v.touched);

const isLive = (v: unknown): v is NonNullable<NativeReturn['live']> =>
  isFields(v) &&
  Array.isArray(v.fileIds) &&
  v.fileIds.every(isId) &&
  Number.isInteger(v.partIndex) &&
  (v.partIndex as number) >= 0 &&
  (v.partIndex as number) < v.fileIds.length &&
  isMs(v.offsetMs) &&
  typeof v.playing === 'boolean' &&
  isSpeed(v.speed) &&
  typeof v.finished === 'boolean' &&
  orNull(v.sleep, isSleep) &&
  orNull(v.pausedAtMs, isMs) &&
  orNull(v.lookedAtMs, isMs) &&
  (v.nightOff === undefined || v.nightOff === true) &&
  orNull(v.awake ?? null, isAwake); // an older app gives none

/** The parts that can be read, and those that can't, or null when there are none. */
export function readReturn(raw: unknown): { place: NativeReturn | null; unreadable: unknown } {
  if (raw === null || raw === undefined) return { place: null, unreadable: null };
  if (!isFields(raw) || !isId(raw.bookId)) return { place: null, unreadable: raw };
  const bookId = raw.bookId as string;
  const bad: Fields = {};
  const part = <T>(name: string, test: (v: unknown) => v is T): T | null => {
    const value = raw[name];
    if (value === null || value === undefined) return null;
    if (test(value)) return value;
    bad[name] = value;
    return null;
  };
  const place: NativeReturn = {
    bookId,
    known: part('known', (v) => isKnown(v, bookId)),
    kept: part('kept', isKept),
    moved: part('moved', isMoved),
    live: part('live', isLive),
  };
  return { place, unreadable: Object.keys(bad).length > 0 ? { bookId, ...bad } : null };
}
