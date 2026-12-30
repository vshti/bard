/**
 * Sync record shapes (plan Task 8).
 *
 * These are the JSON documents stored in `appDataFolder` as
 * `progress/<bookId>.json` and `bookmarks/<bookId>.json`. Every file in
 * appDataFolder carries `"schemaVersion": 1` (Global Constraints).
 */

/** One device's position inside a conflicted record. */
export interface ConflictEntry {
  bookPositionMs: number;
  partFileId: string;
  partOffsetMs: number;
  deviceId: string;
  deviceName: string;
  listenedAt: string;
  /**
   * Plan 1.2 Task 13 (M2): this device's listening that never reached Drive
   * (it was offline). Set only on entries `open()` adds; never stored.
   */
  offline?: true;
}

export interface ProgressRecord {
  schemaVersion: 1;
  bookId: string;
  partFileId: string;
  partOffsetMs: number;
  bookPositionMs: number;
  speed: number;
  finished: boolean;
  updatedAt: string;
  /** When this position was last listened to. Absent in older records: use `updatedAt`. */
  listenedAt?: string;
  deviceId: string;
  deviceName: string;
  pendingConflict?: ConflictEntry[];
  /**
   * R16: the device that set `finished` on this record without having weighed
   * its position, which stays `deviceId`'s. It tells that device a mark made
   * elsewhere from an old write of its own.
   */
  markedBy?: string;
  /** Reserved for EPUB (plan 4). */
  parId?: string;
}

export interface Bookmark {
  id: string;
  bookPositionMs: number;
  /** Plan 1.6.1: absent in bookmarks of older versions, which are found by their time in the book. */
  partFileId?: string;
  partOffsetMs?: number;
  note?: string;
  /** Plan 4.2: of a page in an ebook: what it is called, and whether it is kept beside the text. */
  name?: string;
  pinned?: boolean;
  createdAt: string;
  /** Set by every change since plan 4.2: of two versions the later change wins. */
  changedAt?: string;
  deleted?: boolean;
}

/**
 * What a result was weighed against. The answer to a question brings it back:
 * by then a later look can have found more, which the user has not seen.
 */
export interface Weighed {
  /** Drive's version, for a question. */
  version?: string | null;
  /** Plan 3.1: how often a place had come back from the native part; left out when never, as always on the web. */
  returns?: number;
  /**
   * R10: the user has answered a question about this book, and Drive had moved
   * on by then, or may have. This one is theirs too, also when following is on.
   */
  chosen?: boolean;
}

/** What `SyncEngine.open` hands back to the caller. */
export type OpenResult = Weighed & (
  | { kind: 'none' }
  | { kind: 'ok'; record: ProgressRecord }
  | { kind: 'other-device'; local: ProgressRecord | null; remote: ProgressRecord }
  | {
      kind: 'conflict';
      record: ProgressRecord;
      entries: ConflictEntry[];
      /**
       * Plan 1.5 Task 1: this device's later listening that never reached
       * Drive, when it is within 30 s of a place in `entries`. Only `pickLatest`
       * reads it, in place of an own entry there; the prompt does not.
       */
      ownLatest?: ConflictEntry;
    }
);

/** An open result that leaves open where the book resumes. */
export type PendingOpenResult = Extract<OpenResult, { kind: 'other-device' | 'conflict' }>;

/** `listenedAt` of a book's first record at position 0: opened or marked, never listened to. */
export const NEVER_LISTENED = '1970-01-01T00:00:00.000Z';

/** When the record's position was last listened to (plan 1.5 Task 1). */
export function listenedAtOf(r: ProgressRecord): string {
  return r.listenedAt ?? r.updatedAt;
}

/** Whether the listener has reset the book and nothing was heard or read since: it counts as never begun. */
export function isReset(r: ProgressRecord | undefined): boolean {
  return !!r && !r.finished && !r.partFileId && r.bookPositionMs <= 0 && listenedAtOf(r) !== NEVER_LISTENED;
}

/** The earliest time a Date can hold; finite, so subtracting it is never NaN. */
const OLDEST_MS = -8.64e15;

/** An ISO date as a comparable number; an unreadable date is the oldest. */
export function timeOf(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? OLDEST_MS : t;
}

/** A record's position as a conflict entry. */
export function entryOf(r: ProgressRecord): ConflictEntry {
  return {
    bookPositionMs: r.bookPositionMs,
    partFileId: r.partFileId,
    partOffsetMs: r.partOffsetMs,
    deviceId: r.deviceId,
    deviceName: r.deviceName,
    listenedAt: listenedAtOf(r),
  };
}

/** The one that counts, with the file and time in it that an older version may have dropped. */
function mergeBookmark(x: Bookmark, y: Bookmark): Bookmark {
  const [kept, other] = wins(x, y) === x ? [x, y] : [y, x];
  if (kept.partFileId !== undefined || other.partFileId === undefined) return kept;
  const { bookPositionMs, partFileId, partOffsetMs } = other;
  return { ...kept, bookPositionMs, partFileId, partOffsetMs };
}

function wins(x: Bookmark, y: Bookmark): Bookmark {
  if (x.deleted && !y.deleted) return x;
  if (y.deleted && !x.deleted) return y;
  const [xAt, yAt] = [x.changedAt ?? '', y.changedAt ?? ''];
  if (xAt !== yAt) return yAt > xAt ? y : x;
  // Never changed, or by an older Bard: the newer createdAt wins; ties keep x (stable order).
  return y.createdAt > x.createdAt ? y : x;
}

/**
 * Union of two bookmark lists by id. A `deleted` tombstone beats a live
 * bookmark with the same id; the result is sorted by position.
 */
export function mergeBookmarks(a: Bookmark[], b: Bookmark[]): Bookmark[] {
  const byId = new Map<string, Bookmark>();
  for (const bookmark of [...a, ...b]) {
    const existing = byId.get(bookmark.id);
    byId.set(bookmark.id, existing ? mergeBookmark(existing, bookmark) : { ...bookmark });
  }
  return [...byId.values()].sort((x, y) => x.bookPositionMs - y.bookPositionMs);
}
/**
 * Conflict entries newest listening first (plan 1.2 Task 0: the one sort the
 * engine and the prompt share). Compares parsed instants, so timestamps
 * written with different offsets still order correctly; unreadable dates go last.
 */
export function sortEntries<T extends { listenedAt: string }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => timeOf(b.listenedAt) - timeOf(a.listenedAt));
}
