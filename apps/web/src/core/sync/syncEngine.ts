/**
 * Sync engine (plan Task 8 + Addendum A7).
 *
 * Progress and bookmarks live in Drive's hidden `appDataFolder` as
 * `progress/<bookId>.json` and `bookmarks/<bookId>.json`. Writes are queued
 * locally and flushed when online; a flush never silently overwrites another
 * device's newer position — it appends the queued position to the remote
 * record's `pendingConflict` instead, and `open` surfaces that as a conflict
 * for the user to resolve.
 *
 * Local keys (A7):
 * - `progress/<bookId>`   local copy of the progress record
 * - `bookmarks/<bookId>`  local copy of the bookmark list
 * - `syncbase/<fileName>` last remote `version` seen for that file
 * - `syncq/<fileName>`    queued write plus its `baseVersion`
 * - `chosen/<fileName>`   the user answered a question, and Drive has not taken that answer yet (R10)
 * - `forgot/<bookId>`     where a native part keeps places too: when the user deleted the progress here (plan 3.1)
 * - `taken/<bookId>`      what `takeBack` stored last (plan 3.1)
 */
import type { KeptPlace, NativeReturn, Progress } from '../../platform/capacitor/bridge';
import type { KeyValueStore } from '../../platform/types';
import {
  AuthExpiredError,
  DriveApiError,
  RateLimitError,
  WriteHeldBackError,
  type DriveClient,
} from '../drive/driveClient';
import {
  entryOf,
  listenedAtOf,
  mergeBookmarks,
  NEVER_LISTENED,
  sortEntries,
  timeOf,
  type Bookmark,
  type ConflictEntry,
  type OpenResult,
  type ProgressRecord,
  type Weighed,
} from './records';
import { equalPlace, filePlaceOf, samePlace, type BookParts, type FilePlace, type Place } from './place';

/**
 * The remote record store the engine talks to. A7: `driveAppDataStore`
 * adapts `DriveClient`'s appDataFolder methods to this shape.
 */
export interface AppDataStore {
  get(name: string): Promise<{ text: string; version: string } | null>;
  /** A store that tries more than once asks `mayWrite` before each attempt, and throws `WriteHeldBackError` on a no. */
  put(name: string, text: string, mayWrite?: () => Promise<boolean>): Promise<{ version: string }>;
  /** Drive can have several files of one name: all of them go, or with `version` only the one that still has it. */
  del(name: string, version?: string): Promise<void>;
  list(prefix: string): Promise<Array<{ name: string; version: string }>>;
}

export function driveAppDataStore(drive: DriveClient): AppDataStore {
  return {
    get: (name) => drive.appDataGet(name),
    put: (name, text, mayWrite) => drive.appDataPut(name, text, mayWrite),
    del: (name, version) => drive.appDataDelete(name, version),
    list: (prefix) => drive.appDataList(prefix),
  };
}

interface QueueItem {
  /** JSON text to write to the remote file. */
  text: string;
  /** Remote `version` last seen for the file when queued (null = never existed). */
  baseVersion: string | null;
  /**
   * 'resolve' items carry the user's explicit choice. Plan 1.2 (I5): flush
   * writes one directly only while the remote is still at `baseVersion`;
   * otherwise it is an ordinary write and goes through the normal compare.
   */
  mode?: 'resolve' | 'finished';
  /**
   * Plan 1.2 Task 4 (I2): a 'finished' item only changes the flag. When the
   * remote moved on since queueing, flush applies the flag to the remote
   * record instead of comparing positions.
   */
  finished?: boolean;
  /**
   * The book was finished here, and Drive may not know: the mark counts wherever the place ends up.
   * Not for a flag that only rides along, which another device may have taken off since.
   */
  mark?: true;
  /** Plan 3.1: `handOver` gave this mark to the native part. */
  handed?: true;
  /** When the user reset the book: places from before that don't count beside this one. */
  over?: string;
}

/** What was marked here and is still to be sent; undefined when Drive's flag counts. */
function markOf(queued: QueueItem | undefined): boolean | undefined {
  if (queued?.mode === 'finished') return queued.finished;
  return queued?.mark;
}

/** Plan 3.1: the last native return that was stored, as it can come again. */
interface Taken {
  version: string | null;
  kept: string | null;
  /** The last place stored here that the native part is known to have. */
  has?: FilePlace;
}

export interface TakeBackOptions {
  /** One more answer of the same return: what was stored here since its first one is later. */
  again?: boolean;
  /**
   * Called before the native place replaces one here that the native part
   * can't have gone on from. Awaited, as that may be the only copy.
   */
  leaving?: (left: ProgressRecord, to: Place) => Promise<void>;
}

/** Plan 1.2 Task 4 (m16): Forget never queues; it needs Drive now. */
export class ForgetOfflineError extends Error {
  constructor() {
    super('Forgetting needs a connection, so other devices stay in step.');
    this.name = 'ForgetOfflineError';
  }
}

/**
 * Plan 1.5 Task 1: Drive's record changed after `open()` compared it, so an
 * automatic answer would cover listening nobody weighed. Nothing was changed;
 * the caller asks `open()` again.
 *
 * Plan 3.1: also when `takeBack` stored something since, and then for the
 * user's own answers too: that place was not among those they chose from.
 */
export class RemoteMovedError extends Error {
  constructor() {
    super('The position in Drive changed since it was read.');
    this.name = 'RemoteMovedError';
  }
}

/**
 * N2: the one upload on its way. It may take for ever, so answers are stored
 * meanwhile; `finish` tells what is left to do when it lands.
 */
interface Upload {
  fileName: string;
  text: string;
  /** The Drive version it was written over. */
  from: string | null;
  /** An answer stored meanwhile covers what is being written: it goes on top. */
  answered: boolean;
  /** The book was forgotten meanwhile: what lands is deleted again. */
  forgotten?: boolean;
  /** Its version, once it has landed and the local copies are in step. */
  landed?: string;
  /** Settles when it has ended, landed or not. */
  ended: Promise<void>;
}

/** What a step that writes to Drive needs: its turn, and the version it read. */
interface Turn {
  from: string | null;
  /** `returnsOf` the file before it was read. */
  returns: number;
  /** Ends the turn; more than once is fine. */
  release: () => void;
}

/** The user's choice, stored before Drive is read. */
interface StoredChoice {
  /** The finished mark that was queued, as the choice replaces it. */
  mark: boolean | undefined;
  /** The flag it was stored with. */
  finished: boolean;
  /** When the user chose: it goes with the record however long Drive takes. */
  at: string;
}

/** Final review (R22): how long a read that decides a position, or the upload gate, may take. */
const READ_LIMIT_MS = 15_000;

/** Before the name of a file that an upload may have put back after Forget: the text it sent. */
const LEFT_BEHIND = 'forgotten/';

/** Of a progress file: set while an answer of the user's has yet to be in Drive (R10). */
const chosenKey = (fileName: string): string => `chosen/${fileName}`;

/**
 * N2: an answer (`resolve`, `adopt`) as soon as it is stored here, without
 * waiting for uploads, which may take for ever and go on by themselves.
 */
export function onceStored(
  start: (stored: (record: ProgressRecord) => void) => Promise<ProgressRecord>,
): Promise<ProgressRecord> {
  return new Promise((resolve, reject) => {
    start(resolve).then(resolve, reject);
  });
}

function farFromAll(place: Place, others: Place[], book: BookParts | undefined): boolean {
  return !others.some((o) => samePlace(o, place, book));
}

interface BookmarkFile {
  schemaVersion: 1;
  bookmarks: Bookmark[];
}

function safeParse<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

const NEVER_MS = timeOf(NEVER_LISTENED);

/** Whether both hold the same place from the same listening; a mark or a speed makes no difference. */
function sameListening(a: ProgressRecord | undefined, b: ProgressRecord | undefined): boolean {
  if (!a || !b) return a === b;
  return equalPlace(a, b) && listenedAtOf(a) === listenedAtOf(b) && a.deviceId === b.deviceId;
}

/** Whether a copy holds a place at all: opened or marked at the start is not listening (R7). */
function holdsPlace(local: ProgressRecord | undefined): local is ProgressRecord {
  return !!local && (!!local.pendingConflict?.length || listenedAtOf(local) !== NEVER_LISTENED);
}

/** Whether both are the same place (30 s or less apart) and the local one was listened to later. */
function isLaterHere(
  local: ProgressRecord | null,
  drive: ProgressRecord,
  book: BookParts | undefined,
): local is ProgressRecord {
  if (!local || !holdsPlace(local) || local.pendingConflict?.length || drive.pendingConflict?.length) return false;
  if (farFromAll(local, [drive], book)) return false;
  return timeOf(listenedAtOf(local)) > timeOf(listenedAtOf(drive));
}

function withoutConflict(r: ProgressRecord): ProgressRecord {
  const { pendingConflict: _settled, ...rest } = r;
  return rest;
}

/** A7: these errors keep the queue and stop the flush without throwing. */
function keepsQueue(err: unknown): boolean {
  if (err instanceof TypeError) return true; // fetch network failure
  if (err instanceof AuthExpiredError) return true; // 401 after forced refresh
  if (err instanceof RateLimitError) return true;
  // Plan 1.2 Task 7 (m4): a 404 (an app file deleted elsewhere) never drops a write.
  if (err instanceof DriveApiError) return err.status === 401 || err.status === 404 || err.status >= 500;
  return true; // unknown: keep the queue rather than risk losing data
}

/**
 * What a caller saves; the engine adds the device and the times. `listenedAt`
 * is set only when the player has not moved since that listening (C1).
 */
export type SavedPosition = Omit<
  ProgressRecord,
  'schemaVersion' | 'updatedAt' | 'deviceId' | 'deviceName' | 'pendingConflict'
>;

/** A position to resume at. `deviceId` says whose it is, as in a `ConflictEntry`. */
export interface ChosenPosition {
  bookPositionMs: number;
  partFileId: string;
  partOffsetMs: number;
  deviceId?: string;
  /** When it was listened to, if known: a choice of it is later than that. */
  listenedAt?: string;
}

/**
 * Plan 1.5 Task 1: an automatic answer. `listenedAt` is when the position was
 * listened to; without it the answer is the user's own and the rest is
 * ignored. `speed` and `finished` are the player's live values.
 */
export interface ResolveOptions {
  listenedAt?: string;
  speed?: number;
  finished?: boolean;
  /** For the user's own choice: the question it answers. Without it, what the last `open()` weighed counts. */
  asked?: Weighed;
  /** When the user made their choice; now, when not said. */
  at?: string;
  /** For the user's own choice: with this finished mark, whatever it was. */
  mark?: boolean;
  /** For the user's own choice: over every older place on other devices, also one that wasn't seen here. */
  over?: boolean;
}

/** Plan 1.1 Task 4: what changed locally (drives flushing and the UI's progress map). */
export type SyncChange =
  | { kind: 'progress'; record: ProgressRecord }
  | { kind: 'bookmarks'; bookId: string }
  | { kind: 'forget'; bookId: string };

export class SyncEngine {
  /** This device's id, as written into its records. */
  readonly deviceId: string;
  /**
   * Plan 1.5 Task 1: per book, the Drive version the last `open()` compared.
   * Automatic answers are checked against this, not `syncbase`, which a flush
   * or `setFinished` moves along without anyone weighing the new position.
   */
  private readonly compared = new Map<string, string | null>();
  /** Plan 3.1: per book, `returnsOf` its file at that `open()`: what came back since, nobody weighed. */
  private readonly comparedReturns = new Map<string, number>();
  /** Final review (R21): the books whose last `open()` got no answer from Drive. */
  private readonly unread = new Set<string>();
  /** Plan 3.1 (R17): per book, the latest listening this device knows of, whoever's and by whatever clock. */
  private readonly latest = new Map<string, number>();
  /** Plan 3.1: per file, how often the user chose a place: an automatic answer from before a choice is dropped. */
  private readonly choices = new Map<string, number>();
  private readonly conflictListeners = new Set<(bookId: string) => void>();
  private readonly changeListeners = new Set<(c: SyncChange) => void>();
  private readonly driveListeners = new Set<() => void>();

  constructor(
    private readonly remote: AppDataStore,
    private readonly local: KeyValueStore,
    private readonly device: { id: string; name: string },
    private readonly now: () => Date = () => new Date(),
    /** The files of a book as this device knows them, to compare places in two files. */
    private readonly partsOf: (bookId: string) => BookParts | undefined = () => undefined,
  ) {
    this.deviceId = device.id;
  }

  /**
   * Plan 1.1 Task 3: notified when a flush records a conflict for a book,
   * so the app can raise the prompt if that book is open here.
   */
  onConflict(cb: (bookId: string) => void): () => void {
    this.conflictListeners.add(cb);
    return () => {
      this.conflictListeners.delete(cb);
    };
  }

  /** Plan 1.1 Task 4: notified after every local write (save, resolve, bookmarks, forget, conflict merge). */
  onChange(cb: (c: SyncChange) => void): () => void {
    this.changeListeners.add(cb);
    return () => {
      this.changeListeners.delete(cb);
    };
  }

  /**
   * Plan 3.1: notified when what `handOver` gives may have changed without an
   * `onChange`: Drive was read or written, or a question answered.
   */
  onDriveSeen(cb: () => void): () => void {
    this.driveListeners.add(cb);
    return () => {
      this.driveListeners.delete(cb);
    };
  }

  private driveSeen(): void {
    for (const cb of [...this.driveListeners]) cb();
  }

  /**
   * Plan 3.1 (R17): when something heard or chosen at `ms` by the clock here
   * counts as listened to: later than all listening known for the book, as the
   * clock can have been set back, or another device's be ahead.
   */
  later(bookId: string, ms: number): string {
    return new Date(Math.max(ms, (this.latest.get(bookId) ?? NEVER_MS) + 1)).toISOString();
  }

  private know(bookId: string, r: ProgressRecord | null | undefined): void {
    if (!r) return;
    this.knowTime(bookId, listenedAtOf(r));
    if (Array.isArray(r.pendingConflict)) for (const e of r.pendingConflict) this.knowTime(bookId, e?.listenedAt);
  }

  private knowTime(bookId: string, listenedAt: string | undefined): void {
    if (listenedAt !== undefined) this.latest.set(bookId, Math.max(timeOf(listenedAt), this.latest.get(bookId) ?? NEVER_MS));
  }

  /** The copy here; what it says of listening is known from then on. */
  private async localRecord(bookId: string): Promise<ProgressRecord | undefined> {
    const record = await this.local.get<ProgressRecord>(`progress/${bookId}`);
    this.know(bookId, record);
    if (!record) await this.knowForgetting(bookId);
    return record;
  }

  /**
   * R17 for listening after a forgetting, whose time can be ahead of the clock:
   * with an earlier time it would count as forgotten too. A note that can't be
   * read says nothing, and stops nothing.
   */
  private async knowForgetting(bookId: string): Promise<void> {
    const at = await this.forgottenAt(bookId).catch(() => null);
    if (at !== null) this.knowTime(bookId, new Date(at).toISOString());
  }

  /** When the book was forgotten here. Null too for a damaged note: the native part would refuse the whole hand-off for it. */
  private async forgottenAt(bookId: string): Promise<number | null> {
    const at = await this.local.get<unknown>(`forgot/${bookId}`);
    // `toJSON` is null when no date can come after it.
    return typeof at === 'number' && Number.isInteger(at) && at > 0 && new Date(at + 1).toJSON() ? at : null;
  }

  /** Whether the last `open()` of this book could not read Drive. */
  lookFailed(bookId: string): boolean {
    return this.unread.has(bookId);
  }

  /** The file as others left it: one put back by an upload after Forget, and to be deleted yet, isn't there. */
  private async readProgress(fileName: string): ReturnType<AppDataStore['get']> {
    const file = await this.readRemote(fileName);
    return file && file.text === (await this.local.get<string>(LEFT_BEHIND + fileName)) ? null : file;
  }

  /**
   * Final review (R22): Drive's copy of a file; rejects after `READ_LIMIT_MS`,
   * so a read that hangs counts as unreachable instead of blocking everything
   * behind it. A later reply is ignored. Uploads have no limit: one given up
   * on could still land.
   */
  private readRemote(fileName: string): ReturnType<AppDataStore['get']> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Drive did not answer in time: ${fileName}`)), READ_LIMIT_MS);
      this.remote
        .get(fileName)
        .then((file) => {
          const record = file && fileName.startsWith('progress/') ? safeParse<ProgressRecord>(file.text) : null;
          if (record) this.know(record.bookId, record);
          resolve(file);
        })
        .catch(reject)
        .finally(() => clearTimeout(timer));
    });
  }

  /** Deletes a file in Drive, with the limit reads have: it is waited for in a turn. */
  private deleteRemote(fileName: string, version?: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new TypeError(`Drive did not answer in time: ${fileName}`)), READ_LIMIT_MS);
      this.remote
        .del(fileName, version)
        .then(resolve, reject)
        .finally(() => clearTimeout(timer));
    });
  }

  private emit(c: SyncChange): void {
    for (const cb of [...this.changeListeners]) cb(c);
  }

  /**
   * Records a position locally and queues the full record for flush, with
   * the last-seen remote version as its base. Safe to call often; the queue
   * keeps only the latest write per file.
   *
   * Plan 1.5 Task 1: only a changed position counts as listening; a speed
   * change or a page hide keeps the previous `listenedAt`, and a first record
   * at the start of the book was never listened to. Returns the record saved:
   * with another place in it, if that one stayed (`keepNewer`).
   */
  async save(p: SavedPosition): Promise<ProgressRecord> {
    const record = await this.locally(() => this.saveLocally(p));
    this.emit({ kind: 'progress', record });
    return record;
  }

  /**
   * Plan 1.5 Task 2: a save and an answer each read the local record and write
   * it back. One at a time, so neither works from a copy the other has just
   * replaced. Local storage only, never Drive: a save must not wait for it.
   */
  private locally<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.localChain.then(fn);
    this.localChain = run.catch(() => {});
    return run;
  }

  private localChain: Promise<unknown> = Promise.resolve();

  /** `native`: a place `takeBack` has weighed already, and the version it goes on top of. */
  private async saveLocally(p: SavedPosition, native?: { base: string | null }): Promise<ProgressRecord> {
    const fileName = `progress/${p.bookId}.json`;
    const base = await this.localRecord(p.bookId);
    const kept = base && !native && (await this.keepNewer(base, p));
    if (kept) return kept;
    // Plan 1.2 Task 3 (I1): a merged conflict's head is the other device's
    // position. Overwriting the head with ours must not lose it, so it joins
    // the pending entries first.
    const pendingConflict = base && this.pendingUnderOwn(base);
    const updatedAt = this.now().toISOString();
    const listenedAt = (native ? p.listenedAt : this.placeTime(p, base)) ?? this.later(p.bookId, this.now().getTime());
    this.knowTime(p.bookId, listenedAt);
    // Without its time: the fields' order must not depend on it, or the same save made twice is uploaded twice.
    const { listenedAt: _given, ...place } = p;
    const record: ProgressRecord = {
      ...place,
      schemaVersion: 1,
      updatedAt,
      listenedAt,
      deviceId: this.device.id,
      deviceName: this.device.name,
      ...(pendingConflict ? { pendingConflict } : {}),
    };
    await this.local.set(`progress/${p.bookId}`, record);
    // Finding #8: while a conflict is unresolved the remote record holds both
    // positions; a plain write would replace the other device's position and
    // drop `pendingConflict`. Keep the update local until `resolve`.
    if (!base?.pendingConflict?.length) {
      const baseVersion = native
        ? native.base
        : ((await this.local.get<string | null>(`syncbase/${fileName}`)) ?? null);
      // Begun anew after a reset that is not in Drive yet: that still counts for what is older than it.
      const queued = await this.local.get<QueueItem>(`syncq/${fileName}`);
      const over = queued?.over;
      const mark = p.finished && (!base?.finished || !!markOf(queued));
      await this.local.set<QueueItem>(`syncq/${fileName}`, {
        text: JSON.stringify(record),
        baseVersion,
        ...(mark ? { mark } : {}),
        ...(over && timeOf(listenedAt) >= timeOf(over) ? { over } : {}),
      });
      // What Drive got after that version was not weighed against this place, so it is asked about.
      if (native) await this.local.set(`syncbase/${fileName}`, baseVersion);
    } else if (p.finished && !base.finished) await this.markUnderQuestion(record);
    return record;
  }

  /**
   * Final review (C1): when the place in `p` was listened to, if that was not
   * just now. The local record's head may be another device's place, so the
   * caller's own time comes first, then the record or this device's pending
   * entry at that very place. Later listening at the same place counts (R3).
   */
  private placeTime(p: SavedPosition, base: ProgressRecord | undefined): string | undefined {
    const at = (r: Place): boolean => equalPlace(r, p);
    let time = p.listenedAt;
    if (time === undefined && base) {
      time = at(base)
        ? listenedAtOf(base)
        : base.pendingConflict?.find((e) => e.deviceId === this.device.id && at(e))?.listenedAt;
    }
    if (time === undefined) return !base && p.bookPositionMs === 0 ? NEVER_LISTENED : undefined;
    if (base && !farFromAll(p, [base], this.partsOf(p.bookId)) && timeOf(listenedAtOf(base)) > timeOf(time)) {
      return listenedAtOf(base);
    }
    return time;
  }

  /**
   * Final review (C1): a save from a player that has not moved never replaces
   * newer listening somewhere else (another window of this device, or a record
   * `open()` has just taken over). That record stays; a book finished here is
   * marked on it. Null when `p` may be saved. A pending conflict keeps both
   * places, so there the save goes ahead.
   */
  private async keepNewer(base: ProgressRecord, p: SavedPosition): Promise<ProgressRecord | null> {
    if (p.listenedAt === undefined || base.pendingConflict?.length) return null;
    if (!farFromAll(p, [base], this.partsOf(p.bookId))) return null;
    if (timeOf(listenedAtOf(base)) <= timeOf(p.listenedAt)) return null;
    return !p.finished || base.finished ? base : this.finishHere(base);
  }

  /** Marks the local record as finished, and nothing else, and queues that. */
  private async finishHere(base: ProgressRecord): Promise<ProgressRecord> {
    const queued = await this.flagQueued(base.bookId, true);
    if (queued) return queued;
    const record = this.withFinished(base, true);
    const fileName = `progress/${base.bookId}.json`;
    const baseVersion = (await this.local.get<string | null>(`syncbase/${fileName}`)) ?? null;
    await this.local.set(`progress/${base.bookId}`, record);
    await this.local.set<QueueItem>(`syncq/${fileName}`, {
      text: JSON.stringify(record),
      baseVersion,
      mode: 'finished',
      finished: true,
    });
    return record;
  }

  /**
   * Under a question the place here waits for the answer, but the mark needn't: it goes on whatever Drive holds.
   * With no base version, as the text is not what Drive has.
   */
  private async markUnderQuestion(record: ProgressRecord): Promise<void> {
    const queueKey = `syncq/progress/${record.bookId}.json`;
    const queued = await this.local.get<QueueItem>(queueKey);
    if (markOf(queued)) return;
    // A place that is still to be sent takes the mark along; an earlier mark gives way.
    if (await this.flagQueued(record.bookId, true)) return;
    await this.local.set<QueueItem>(queueKey, { text: JSON.stringify(record), baseVersion: null, mode: 'finished', finished: true });
  }

  /** `finishHere` for the copy here. */
  private async finishCopy(bookId: string): Promise<void> {
    const local = await this.local.get<ProgressRecord>(`progress/${bookId}`);
    if (!local || local.finished) return;
    if (!local.pendingConflict?.length) return void (await this.finishHere(local));
    const record = { ...local, finished: true };
    await this.local.set(`progress/${bookId}`, record);
    await this.markUnderQuestion(record);
  }

  /** The pending entries once this device's own position replaces the head of `r`. */
  private pendingUnderOwn(r: ProgressRecord): ConflictEntry[] | undefined {
    const pending = r.pendingConflict;
    if (!pending?.length || r.deviceId === this.device.id) return pending;
    const head = entryOf(r);
    const known = pending.some((e) => e.deviceId === head.deviceId && e.listenedAt === head.listenedAt);
    return known ? pending : [...pending, head];
  }

  /**
   * Uploads queued writes. Safe to call often; a no-op while the browser
   * reports offline. Network failures, 5xx, 401 and rate limits keep the
   * queue and stop the flush without throwing; any other 4xx drops that one
   * queued item and logs it.
   */
  flush(): Promise<void> {
    // Plan 1.1 Task 4: flushes never overlap. Two concurrent flushes would
    // both read the same queued item and the second would misread the
    // first's write as another device's change.
    // With nothing under way its first turn is taken now, so an answer given
    // after this call comes after it. A flush that must wait takes none yet:
    // the upload ahead of it may take for ever, and answers must not (N2).
    const first = this.flushes === 0 && !this.upload ? this.takeTurn() : undefined;
    this.flushes++;
    const run = this.flushChain
      .then(() => this.flushOnce(first))
      .finally(() => {
        this.flushes--;
        void first?.then((release) => release());
      });
    this.flushChain = run.catch(() => {});
    return run;
  }

  /** Flushes under way or waiting. */
  private flushes = 0;

  private flushChain: Promise<void> = Promise.resolve();

  private async flushOnce(first?: Promise<() => void>): Promise<void> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    for (const key of await this.local.keys(LEFT_BEHIND)) {
      const release = await this.takeTurnToWrite(first);
      first = undefined;
      try {
        const text = await this.local.get<string>(key);
        if (text !== undefined) await this.removeForgotten(key.slice(LEFT_BEHIND.length), text);
      } finally {
        release();
      }
    }
    const queueKeys = await this.local.keys('syncq/');
    for (const queueKey of queueKeys) {
      if (!(await this.flushItem(queueKey, first))) return;
      first = undefined;
    }
  }

  /** Uploads one queued write; false when the flush must stop there. */
  private async flushItem(queueKey: string, taken?: Promise<() => void>): Promise<boolean> {
    const fileName = queueKey.slice('syncq/'.length);
    const release = await this.takeTurnToWrite(taken);
    let item: QueueItem | undefined;
    try {
      const returns = this.returnsOf(fileName);
      item = await this.local.get<QueueItem>(queueKey);
      // Sent since the keys were listed. Nothing is deleted: an answer may be queued there by now.
      if (!item) return true;
      // Plan 3.1: asked here too, so that nothing is read in vain.
      if (!(await this.gateOpen(fileName))) return true;
      // A queued resolve is written as-is only while the remote is still the
      // version the user resolved against (I5); otherwise it is an ordinary
      // write below, so newer listening elsewhere becomes a fresh conflict.
      const remoteFile = await this.readRemote(fileName);
      const turn: Turn = { from: remoteFile?.version ?? null, returns, release };
      if (!remoteFile || remoteFile.version === item.baseVersion) {
        // Remote unchanged since queueing (or both absent): plain overwrite.
        await this.putAndTrack(fileName, queueKey, item.text, turn, item);
      } else if (item.mode === 'finished') {
        await this.applyFinished(fileName, queueKey, item, remoteFile, turn);
      } else {
        await this.mergeOrCreateConflict(fileName, queueKey, item, remoteFile, turn);
      }
    } catch (err) {
      if (err instanceof WriteHeldBackError) return true; // stays queued; other files go on
      if (keepsQueue(err)) return false; // keep the queue, stop, do not throw
      console.warn(`bard sync: dropping queued write for ${fileName}:`, err);
      await this.locally(async () => {
        // What was queued during the upload is another write, not this one.
        const queued = await this.local.get<QueueItem>(queueKey);
        if (queued?.text === item?.text) await this.local.del(queueKey);
      });
    } finally {
      release();
    }
    return true;
  }

  /**
   * N2: reading Drive, deciding, and storing or starting to upload is one turn;
   * a flush and an answer never do that at the same time (m6). A turn ends as
   * soon as its upload is on its way: that may take for ever, and an answer
   * must not wait for it. Reads have a limit, so turns end.
   */
  private async takeTurn(): Promise<() => void> {
    const before = this.lastTurn;
    let release!: () => void;
    this.lastTurn = new Promise<void>((resolve) => (release = resolve));
    await before;
    return release;
  }

  private lastTurn: Promise<void> = Promise.resolve();
  private upload: Upload | null = null;

  /** A turn with no upload on its way: they go one at a time, so a late one can't land over a newer one. */
  private async takeTurnToWrite(taken?: Promise<() => void>): Promise<() => void> {
    for (;;) {
      if (!taken && this.upload) await this.upload.ended;
      const release = await (taken ?? this.takeTurn());
      taken = undefined;
      if (!this.upload) return release;
      release();
    }
  }

  /**
   * Uploads, ending the turn once the request is on its way. `finish` then
   * brings the local copies in step, in a `locally` turn. If an answer stored
   * meanwhile covers what was written, that answer and the saves after it stay
   * as they are, on top of the new version.
   */
  private async send<T>(
    fileName: string,
    text: string,
    { from, returns, release }: Turn,
    finish: (version: string) => Promise<T>,
  ): Promise<{ version: string; finished?: T }> {
    // Plan 3.1: what `takeBack` stored since Drive was read is not in `text`.
    const mayWrite = async (): Promise<boolean> =>
      (await this.gateOpen(fileName)) && returns === this.returnsOf(fileName);
    if (!(await mayWrite())) throw new WriteHeldBackError();
    let end!: () => void;
    const ended = new Promise<void>((resolve) => (end = resolve));
    const upload: Upload = { fileName, text, from, answered: false, ended };
    this.upload = upload;
    try {
      const sending = this.remote.put(fileName, text, mayWrite);
      release();
      const { version } = await sending;
      return await this.locally(async () => {
        if (upload.forgotten) return { version };
        if (!upload.answered) {
          const finished = await finish(version);
          upload.landed = version;
          return { version, finished };
        }
        const queued = await this.local.get<QueueItem>(`syncq/${fileName}`);
        if (queued) await this.local.set<QueueItem>(`syncq/${fileName}`, { ...queued, baseVersion: version });
        await this.local.set(`syncbase/${fileName}`, version);
        upload.landed = version;
        return { version };
      });
    } finally {
      // Before the next upload may start: that can be new listening. After a
      // lost reply too, as the file may have landed.
      try {
        if (upload.forgotten) await this.removeForgotten(fileName, text);
      } finally {
        // Whatever went wrong: else every upload waits for this one until a restart.
        this.upload = null;
        end();
        this.driveSeen();
      }
    }
  }

  /**
   * Deletes what an upload put back after Forget. Only that very text: anything
   * else was written since. Plan 3.1: and only while the gate is open, or it
   * could delete what the native part writes just then. If it can't be done
   * now, a later flush does it. Runs in a turn, or before an upload has ended.
   */
  private async removeForgotten(fileName: string, text: string): Promise<void> {
    const leftKey = LEFT_BEHIND + fileName;
    const returns = this.returnsOf(fileName);
    try {
      if (!(await this.gateOpen(fileName))) throw new WriteHeldBackError();
      const file = await this.readRemote(fileName);
      if (file?.text === text) {
        await this.requeueOver(fileName);
        if (!(await this.gateOpen(fileName)) || returns !== this.returnsOf(fileName)) throw new WriteHeldBackError();
        // Not another file of that name: it can hold a place that a device wrote since.
        await this.deleteRemote(fileName, file.version);
      }
      await this.local.del(leftKey);
    } catch (err) {
      await this.local.set(leftKey, text);
      if (!(err instanceof WriteHeldBackError)) console.warn(`bard sync: ${fileName} may be back after Forget:`, err);
    }
  }

  /** The book was played again since, and what Drive had of that may be gone with the file: it goes again. */
  private async requeueOver(fileName: string): Promise<void> {
    if (!fileName.startsWith('progress/')) return;
    await this.locally(async () => {
      const local = await this.local.get<ProgressRecord>(fileName.slice(0, -'.json'.length));
      if (!local || (await this.local.get<QueueItem>(`syncq/${fileName}`))) return;
      const text = JSON.stringify(this.withFinished(local, local.finished));
      await this.local.set<QueueItem>(`syncq/${fileName}`, { text, baseVersion: null });
    });
  }

  /** The upload of this file on its way, for an answer that has its turn now. */
  private uploadOf(fileName: string): Upload | null {
    return this.upload?.fileName === fileName ? this.upload : null;
  }

  /**
   * N2: an answer is being stored that was weighed against the Drive version
   * `seen`, while `upload` was on its way (or has just ended). What that
   * carries is this device's own place on top of `from`, so an answer that saw
   * `from`, or could read Drive since, covers it and goes on top. If it has
   * landed since that read, an automatic answer is weighed again, and the
   * user's own goes on top of the version returned. Runs in a `locally` turn.
   */
  private coverUpload(
    upload: Upload | null,
    { seen, read, automatic }: { seen: string | null; read: boolean; automatic: boolean },
  ): string | undefined {
    if (automatic && upload?.landed !== undefined) throw new RemoteMovedError();
    if (!upload || (!read && seen !== upload.from)) return undefined;
    upload.answered = true;
    return upload.landed;
  }

  /** A queued finished-only change lands on whatever Drive holds now. */
  private async applyFinished(
    fileName: string,
    queueKey: string,
    item: QueueItem,
    remoteFile: { text: string; version: string },
    turn: Turn,
  ): Promise<void> {
    const remoteRecord = safeParse<ProgressRecord>(remoteFile.text);
    if (!remoteRecord) {
      await this.putAndTrack(fileName, queueKey, item.text, turn);
      return;
    }
    const local = await this.local.get<ProgressRecord>(`progress/${remoteRecord.bookId}`);
    const keepsDevice =
      !!local?.pendingConflict?.length || (await this.isUnseen(remoteRecord, remoteFile.version, local));
    const place = this.isOwnNewer(local, remoteRecord) ? local : remoteRecord;
    const merged = this.withFinished(place, item.finished ?? remoteRecord.finished, keepsDevice);
    await this.putMerged(fileName, queueKey, item, merged, turn);
  }

  /**
   * The record with only the flag changed: its position was not listened to
   * now, so `listenedAt` stays. Stamped as this device's write, so another
   * device's queued save compares against it rather than treating it as its
   * own old record. Not so for a conflict's head, which names whose position
   * it is, nor with `keepsDevice`: Drive's position is then one this device has
   * yet to be asked about (R16). Such a record keeps its `updatedAt` too, or
   * its own device would take it for newer than a later save it has yet to send;
   * `markedBy` tells that device about the flag instead.
   */
  private withFinished(r: ProgressRecord, finished: boolean, keepsDevice = false): ProgressRecord {
    const { markedBy: _earlier, ...rest } = r;
    const flagged = { ...rest, finished, listenedAt: listenedAtOf(r) };
    if (r.deviceId !== this.device.id && (keepsDevice || r.pendingConflict?.length)) {
      return { ...flagged, markedBy: this.device.id };
    }
    if (keepsDevice || r.pendingConflict?.length) return flagged;
    return {
      ...flagged,
      updatedAt: this.now().toISOString(),
      deviceId: this.device.id,
      deviceName: this.device.name,
    };
  }

  /**
   * R16: whether Drive's record `r` (read at `version`) is another device's
   * place that nobody weighed against the one here. The rules are `open()`'s:
   * a version past the sync base, more than 30 s from this device's own place.
   * A mark written on such a record must leave the question open.
   */
  private async isUnseen(
    r: ProgressRecord,
    version: string | null,
    local: ProgressRecord | null | undefined,
  ): Promise<boolean> {
    if (r.deviceId === this.device.id || r.pendingConflict?.length) return false;
    const base = (await this.local.get<string | null>(`syncbase/progress/${r.bookId}.json`)) ?? null;
    if (base === version) return false;
    if (!local || !holdsPlace(local) || local.pendingConflict?.length || local.deviceId !== this.device.id) return true;
    return farFromAll(r, [local], this.partsOf(r.bookId));
  }

  /**
   * R16: `marked` has reached Drive over the version `from`, and only its flag
   * is this device's. If its place is unseen here, the local copy takes the
   * flag alone and the sync base stays, so the next save or `open()` compares.
   * Returns the local copy, or null when there is nothing to leave open. Runs
   * in a `locally` turn.
   */
  private async markLanded(
    marked: ProgressRecord,
    from: string | null,
    queueKey: string,
    sent: QueueItem,
  ): Promise<ProgressRecord | null> {
    const local = await this.local.get<ProgressRecord>(`progress/${marked.bookId}`);
    if (!(await this.isUnseen(marked, from, local))) return null;
    const queued = await this.local.get<QueueItem>(queueKey);
    // Saved or marked again during the upload: that is newer, and still to be compared.
    if (local && queued && queued.text !== sent.text) return local;
    // With the flag in Drive the copy is as old as its place again; otherwise
    // it could win from a place chosen over it.
    const record = holdsPlace(local)
      ? { ...local, finished: marked.finished, listenedAt: listenedAtOf(local), updatedAt: listenedAtOf(local) }
      : marked;
    await this.local.set(`progress/${marked.bookId}`, record);
    await this.local.del(queueKey);
    return record;
  }

  /**
   * Plan 1.2 Task 4 (I2): changes only `finished` (and `updatedAt`) on the
   * best record known — Drive's when reachable, else the local copy. With no
   * record anywhere it creates one at the start of the book, the one case a
   * position of 0 is written. Never takes a position from the caller.
   */
  async setFinished(bookId: string, finished: boolean, firstPartFileId = ''): Promise<void> {
    const fileName = `progress/${bookId}.json`;
    let record = await this.locally(() => this.flagQueued(bookId, finished));
    if (!record) {
      let remoteFile: Awaited<ReturnType<AppDataStore['get']>> | undefined;
      const returns = this.returnsOf(fileName);
      try {
        remoteFile = await this.readProgress(fileName);
      } catch {
        // Offline: the local copy (or nothing); flush applies the flag later.
      }
      record = await this.locally(async () => {
        // A position saved while Drive was read is queued by now.
        const queued = await this.flagQueued(bookId, finished);
        if (queued) return queued;
        // Plan 3.1: a place taken back meanwhile may be newer than what was read.
        if (returns !== this.returnsOf(fileName)) remoteFile = undefined;
        const local = (await this.local.get<ProgressRecord>(`progress/${bookId}`)) ?? null;
        const remoteRecord = remoteFile ? safeParse<ProgressRecord>(remoteFile.text) : null;
        const base = local && remoteRecord && this.isOwnNewer(local, remoteRecord) ? local : (remoteRecord ?? local);
        const unseen =
          !!remoteFile && !!remoteRecord && (await this.isUnseen(remoteRecord, remoteFile.version, local));
        const flagged: ProgressRecord = base
          ? this.withFinished(base, finished, unseen || !!local?.pendingConflict?.length)
          : {
              bookId,
              partFileId: firstPartFileId,
              partOffsetMs: 0,
              bookPositionMs: 0,
              speed: 1,
              finished,
              schemaVersion: 1,
              updatedAt: this.now().toISOString(),
              listenedAt: NEVER_LISTENED,
              deviceId: this.device.id,
              deviceName: this.device.name,
            };
        const kept =
          unseen && local && holdsPlace(local)
            ? { ...local, finished, listenedAt: listenedAtOf(local) }
            : this.keptHere(local, remoteRecord, finished);
        let baseVersion = (await this.local.get<string | null>(`syncbase/${fileName}`)) ?? null;
        if (remoteFile !== undefined) {
          baseVersion = remoteFile?.version ?? null;
          // Listening kept here was not weighed against this version (R12, R16).
          if (!kept && !unseen) await this.local.set(`syncbase/${fileName}`, baseVersion);
        }
        const record = kept ?? { ...flagged, updatedAt: this.now().toISOString() };
        await this.local.set(`progress/${bookId}`, record);
        await this.local.set<QueueItem>(`syncq/${fileName}`, {
          text: JSON.stringify(flagged),
          baseVersion,
          mode: 'finished',
          finished,
        });
        return record;
      });
    }
    this.emit({ kind: 'progress', record });
  }

  /**
   * Final review: a position save still queued (offline, or after a 5xx) must
   * not be replaced, or flush would drop that listening without a prompt. The
   * flag rides on the queued record, which keeps its mode and base version, so
   * flush still compares its position with Drive's. Null when none is queued.
   */
  private async flagQueued(bookId: string, finished: boolean): Promise<ProgressRecord | null> {
    const queueKey = `syncq/progress/${bookId}.json`;
    const queued = await this.local.get<QueueItem>(queueKey);
    const queuedRecord = queued && queued.mode !== 'finished' ? safeParse<ProgressRecord>(queued.text) : null;
    if (!queued || !queuedRecord) return null;
    const { mark: _earlier, ...item } = queued;
    await this.local.set<QueueItem>(queueKey, {
      ...item,
      text: JSON.stringify({ ...queuedRecord, finished, listenedAt: listenedAtOf(queuedRecord) }),
      ...(finished ? { mark: true } : {}),
    });
    const local = (await this.local.get<ProgressRecord>(`progress/${bookId}`)) ?? queuedRecord;
    const record = { ...local, finished, listenedAt: listenedAtOf(local) };
    await this.local.set(`progress/${bookId}`, record);
    return record;
  }

  /**
   * Plan 1.5 Task 2 (R14): while a conflict is pending, saves stay in the local
   * copy only. If it holds such listening, it takes the flag and nothing else;
   * null when Drive has everything. So too when only Drive has a conflict: a
   * late upload can have put one, with an older place of ours, over the newest.
   */
  private keptHere(
    local: ProgressRecord | null | undefined,
    drive: ProgressRecord | null,
    finished: boolean,
  ): ProgressRecord | null {
    if (!local || !holdsPlace(local)) return null;
    if (!local.pendingConflict?.length && !drive?.pendingConflict?.length) return null;
    const known = [...(local.pendingConflict ?? []), ...(drive ? [entryOf(drive), ...(drive.pendingConflict ?? [])] : [])];
    return this.isUnsynced(local, known) ? { ...local, finished, listenedAt: listenedAtOf(local) } : null;
  }

  /**
   * Plan 1.5 Task 2: `sent` is the queued item a plain overwrite came from. A
   * save made while Drive was slow has replaced it in the queue: that one is
   * not uploaded yet, so it stays, on top of the version just written.
   */
  private async putAndTrack(
    fileName: string,
    queueKey: string,
    text: string,
    turn: Turn,
    sent?: QueueItem,
  ): Promise<string> {
    const { version } = await this.send(fileName, text, turn, async (version) => {
      // A flag written on Drive's record says nothing about listening kept here (R14).
      const drive = sent?.mode === 'finished' ? safeParse<ProgressRecord>(text) : null;
      if (sent && drive && (await this.markLanded(drive, turn.from, queueKey, sent))) return;
      const local = drive && (await this.local.get<ProgressRecord>(`progress/${drive.bookId}`));
      if (!drive || !this.keptHere(local, drive, drive.finished)) await this.local.set(`syncbase/${fileName}`, version);
      const queued = sent && (await this.local.get<QueueItem>(queueKey));
      if (queued && queued.text !== sent.text) await this.local.set(queueKey, { ...queued, baseVersion: version });
      else {
        await this.local.del(queueKey);
        if (sent?.mode !== 'finished') await this.local.del(chosenKey(fileName));
      }
    });
    return version;
  }

  /**
   * Uploads what a flush merged and makes it the local copy. A save made
   * during the upload is newer (plan 1.5 Task 2): it stays the local copy —
   * under a conflict carrying the pending entries, as `save` does; otherwise
   * still queued, with the merge's finished mark unless that changed meanwhile.
   */
  private async putMerged(
    fileName: string,
    queueKey: string,
    item: QueueItem,
    merged: ProgressRecord,
    turn: Turn,
  ): Promise<void> {
    const { finished: record } = await this.send(fileName, JSON.stringify(merged), turn, async (version) => {
      const queued = await this.local.get<QueueItem>(queueKey);
      if (item.mode === 'finished') {
        const open = await this.markLanded(merged, turn.from, queueKey, item);
        if (open) return open;
        const local = await this.local.get<ProgressRecord>(`progress/${merged.bookId}`);
        // A flag changed again during the upload is still queued.
        const again = queued?.mode === 'finished' && queued.text !== item.text;
        const finished = again ? (queued.finished ?? merged.finished) : merged.finished;
        // The player stands at a place of its own under the question: the mark doesn't move it.
        const stands = !!local?.pendingConflict?.length && local.deviceId === this.device.id && holdsPlace(local);
        const mine = this.keptHere(local, merged, finished) ?? (stands ? { ...local, finished, listenedAt: listenedAtOf(local) } : null);
        if (mine) {
          await this.local.set(`progress/${merged.bookId}`, mine);
          if (!again) await this.local.del(queueKey);
          return mine; // not weighed yet: the sync base stays (R12)
        }
      }
      const later = queued && queued.text !== item.text ? safeParse<ProgressRecord>(queued.text) : null;
      if (!queued && item.mode !== 'finished') {
        // Plan 3.1: a place taken back under a conflict during the upload is in the local copy alone.
        const local = await this.local.get<ProgressRecord>(`progress/${merged.bookId}`);
        const mine = this.keptHere(local, merged, merged.finished || !!local?.finished);
        if (mine) {
          await this.local.set(`progress/${merged.bookId}`, mine);
          return mine;
        }
      }
      let kept = merged;
      if (queued && later) {
        const changed = later.finished !== safeParse<ProgressRecord>(item.text)?.finished;
        kept = { ...later, finished: changed ? later.finished : merged.finished };
      }
      const pendingConflict = this.pendingUnderOwn(merged);
      if (later && pendingConflict?.length) kept = { ...kept, pendingConflict };
      await this.local.set(`progress/${merged.bookId}`, kept);
      if (queued && later && !pendingConflict?.length) {
        await this.local.set<QueueItem>(queueKey, { ...queued, text: JSON.stringify(kept), baseVersion: version });
      } else {
        await this.local.del(queueKey);
        if (item.mode !== 'finished' && !kept.pendingConflict?.length) await this.local.del(chosenKey(fileName));
      }
      await this.local.set(`syncbase/${fileName}`, version);
      return kept;
    });
    if (record) this.emit({ kind: 'progress', record });
  }

  /**
   * The remote file changed under a queued write. Bookmarks merge (union of
   * both sides); progress records keep the remote position and append ours to
   * `pendingConflict` — unless the change is from this device or the remote
   * record is unparseable, in which case ours wins. Of two places of this
   * device the later one does (R21).
   */
  private async mergeOrCreateConflict(
    fileName: string,
    queueKey: string,
    item: QueueItem,
    remoteFile: { text: string; version: string },
    turn: Turn,
  ): Promise<void> {
    if (fileName.startsWith('bookmarks/')) {
      const ours = safeParse<BookmarkFile>(item.text)?.bookmarks ?? [];
      const theirs = safeParse<BookmarkFile>(remoteFile.text)?.bookmarks ?? [];
      const merged: BookmarkFile = { schemaVersion: 1, bookmarks: mergeBookmarks(ours, theirs) };
      await this.putAndTrack(fileName, queueKey, JSON.stringify(merged), turn);
      return;
    }
    const remoteRecord = safeParse<ProgressRecord>(remoteFile.text);
    const ourRecord = safeParse<ProgressRecord>(item.text);
    if (!remoteRecord || !ourRecord) {
      await this.putAndTrack(fileName, queueKey, item.text, turn);
      return;
    }
    if (this.isOwnLater(remoteRecord, ourRecord)) {
      await this.leaveLater(fileName, queueKey, item, ourRecord, remoteRecord, turn);
      return;
    }
    if (item.over && this.isOverAll(item.over, remoteRecord)) {
      await this.putAndTrack(fileName, queueKey, item.text, turn, item);
      return;
    }
    if (remoteRecord.deviceId === this.device.id) {
      // Our own record heads the remote. Plan 1.2 Task 3: if it heads a
      // conflict, ours replaces the head but the other entries stay pending.
      // A finished mark another device put on it was not seen here: it stays (R16).
      const markedElsewhere = remoteRecord.markedBy !== undefined && remoteRecord.finished;
      if (!remoteRecord.pendingConflict?.length) {
        if (markedElsewhere && !ourRecord.finished) {
          await this.putMerged(fileName, queueKey, item, { ...ourRecord, finished: true }, turn);
          return;
        }
        await this.putAndTrack(fileName, queueKey, item.text, turn, item);
        return;
      }
      const kept: ProgressRecord = { ...ourRecord, finished: ourRecord.finished || markedElsewhere, pendingConflict: remoteRecord.pendingConflict };
      await this.putMerged(fileName, queueKey, item, kept, turn);
      for (const cb of [...this.conflictListeners]) cb(kept.bookId);
      return;
    }
    if (
      !remoteRecord.pendingConflict?.length &&
      samePlace(remoteRecord, ourRecord, this.partsOf(ourRecord.bookId))
    ) {
      // Plan 1.2 Task 4: the same place (≤ 30 s) is not a conflict. The newer
      // write wins; a finished flag set on either side stays set, and so does
      // the later listening (plan 1.5 Task 1).
      const newer = timeOf(ourRecord.updatedAt) >= timeOf(remoteRecord.updatedAt) ? ourRecord : remoteRecord;
      const ours = listenedAtOf(ourRecord);
      const theirs = listenedAtOf(remoteRecord);
      const merged: ProgressRecord = {
        ...newer,
        finished: ourRecord.finished || remoteRecord.finished,
        listenedAt: timeOf(ours) >= timeOf(theirs) ? ours : theirs,
      };
      await this.putMerged(fileName, queueKey, item, merged, turn);
      return;
    }
    const merged: ProgressRecord = {
      ...remoteRecord,
      finished: remoteRecord.finished || !!item.mark,
      pendingConflict: [...(remoteRecord.pendingConflict ?? []), entryOf(ourRecord)],
    };
    // Finding #8: the local copy carries the conflict too, so later saves
    // can't silently clear it; then tell the app.
    await this.putMerged(fileName, queueKey, item, merged, turn);
    for (const cb of [...this.conflictListeners]) cb(merged.bookId);
  }

  /** Whether nothing in Drive is later than a reset at `at`: no listening, and no finished mark. */
  private isOverAll(at: string, drive: ProgressRecord): boolean {
    if (drive.finished && timeOf(drive.updatedAt) > timeOf(at)) return false;
    return [entryOf(drive), ...(drive.pendingConflict ?? [])].every((e) => timeOf(e.listenedAt) <= timeOf(at));
  }

  /**
   * Plan 3.1 (R21): Drive holds later listening of this device than `ours`,
   * which is queued. That stays. Somewhere else, `ours` stays queued until
   * `open()` has shown it, or it would be gone without a word. A finished mark
   * that rides on it goes on Drive's record at once.
   */
  private async leaveLater(
    fileName: string,
    queueKey: string,
    item: QueueItem,
    ours: ProgressRecord,
    drive: ProgressRecord,
    turn: Turn,
  ): Promise<void> {
    const finished = ours.finished || drive.finished;
    const book = this.partsOf(ours.bookId);
    if (drive.pendingConflict?.length) {
      const places = [entryOf(drive), ...drive.pendingConflict];
      const pendingConflict = farFromAll(ours, places, book) ? [...drive.pendingConflict, entryOf(ours)] : drive.pendingConflict;
      await this.putMerged(fileName, queueKey, item, { ...drive, finished, pendingConflict }, turn);
    } else if (!farFromAll(ours, [drive], book)) {
      await this.putMerged(fileName, queueKey, item, this.withFinished(drive, finished), turn);
      return;
    } else if (finished !== drive.finished) {
      await this.send(fileName, JSON.stringify(this.withFinished(drive, finished)), turn, async () => {});
    }
    for (const cb of [...this.conflictListeners]) cb(ours.bookId);
  }

  /**
   * Fetches the remote record and decides what to play (A7):
   * (2) a remote `pendingConflict` → `conflict`;
   * (3) another device's unseen version more than 30 s away → `other-device`;
   *     so too later listening of this very device, when what is queued here
   *     would be lost by it (R21);
   * (4) otherwise the newer of local and remote by `updatedAt`, or by
   *     `listenedAt` if both are this device's → `ok`;
   * (5) offline → `ok` with the local record, or `none` — unless the local
   *     copy carries an unresolved conflict, which is `conflict` (I1).
   *
   * Plan 1.2 Task 3 (I1): this device's local listening that never reached
   * Drive is always one of the conflict entries when it is somewhere else.
   *
   * Plan 1.5 Task 2 (R12): a question leaves the sync base where it was, so
   * until it is answered (`adopt`, `resolve`, `answered`) the next open asks
   * it again, even after a relaunch, and flush still compares.
   */
  async open(bookId: string): Promise<OpenResult> {
    const fileName = `progress/${bookId}.json`;
    const returns = this.returnsOf(fileName);
    const prevBase = (await this.local.get<string | null>(`syncbase/${fileName}`)) ?? null;

    let remoteRecord: ProgressRecord | null = null;
    let remoteVersion: string | null = null;
    let online = false;
    try {
      const remoteFile = await this.readProgress(fileName);
      online = true;
      remoteVersion = remoteFile?.version ?? null;
      if (remoteFile) remoteRecord = safeParse<ProgressRecord>(remoteFile.text);
    } catch {
      // Offline → fall through to the local record.
    }
    this.compared.set(bookId, online ? remoteVersion : prevBase);
    this.comparedReturns.set(bookId, returns);
    if (online) this.unread.delete(bookId);
    else this.unread.add(bookId);

    // One turn: a save can't land between reading the local copy and writing it.
    const weighed = await this.locally(async () => {
      // Plan 3.1: Drive may have been read before the native part wrote what was taken back since.
      if (returns !== this.returnsOf(fileName)) return null;
      const result = await this.weigh(bookId, { remoteRecord, remoteVersion, online, prevBase });
      const resend = online && (await this.requeueOwn(result, remoteRecord, remoteVersion));
      const asks = result.kind === 'conflict' || result.kind === 'other-device';
      const chosen = await this.local.get<boolean>(chosenKey(fileName));
      // Settled, here or on another device, unless the answer is still to be sent.
      if (chosen && online && !asks && !(await this.local.get(`syncq/${fileName}`))) await this.local.del(chosenKey(fileName));
      return { result, resend, asks, chosen: asks && chosen };
    });
    if (!weighed) return this.open(bookId);
    const { result, resend, asks, chosen } = weighed;
    if (resend && result.kind === 'ok') this.emit({ kind: 'progress', record: result.record });
    this.driveSeen();
    return {
      ...result,
      ...(asks ? { version: online ? remoteVersion : prevBase } : {}),
      ...(chosen ? { chosen } : {}),
      ...(returns ? { returns } : {}),
    };
  }

  /**
   * This device's latest place that only a pending entry of the local copy still
   * holds, if it is not where Drive's record is. A head of this device's own is
   * compared by itself, unless an old window put it over later listening.
   */
  private buriedPlace(local: ProgressRecord, drive: ProgressRecord): ConflictEntry | undefined {
    const mine = (local.pendingConflict ?? []).filter((e) => e.deviceId === this.device.id);
    const latest = sortEntries(mine)[0];
    if (!latest || !farFromAll(latest, [drive], this.partsOf(drive.bookId))) return undefined;
    if (local.deviceId === this.device.id && timeOf(listenedAtOf(local)) >= timeOf(latest.listenedAt)) return undefined;
    return latest;
  }

  /** R21: whether both are this device's places, and Drive's was listened to later. */
  private isOwnLater(drive: ProgressRecord, local: ProgressRecord): boolean {
    if (local.deviceId !== this.device.id || drive.deviceId !== this.device.id) return false;
    return timeOf(listenedAtOf(drive)) > timeOf(listenedAtOf(local));
  }

  /** Whether both are this device's places, and the local one is newer listening somewhere else. */
  private isOwnNewer(local: ProgressRecord | undefined, drive: ProgressRecord): local is ProgressRecord {
    if (local?.deviceId !== this.device.id || drive.deviceId !== this.device.id) return false;
    if (local.pendingConflict?.length || drive.pendingConflict?.length) return false;
    if (!farFromAll(local, [drive], this.partsOf(drive.bookId))) return false;
    return timeOf(listenedAtOf(local)) > timeOf(listenedAtOf(drive));
  }

  /**
   * N2: another device can write this device's place on (a finished mark, a
   * same-place merge), and Drive cannot refuse such an upload when it lands
   * late, over a newer place from here. Drive then holds an old place of our
   * own and nothing is queued: the newer one is sent again. So is later
   * listening at the place Drive holds; a mark still queued goes along.
   */
  private async requeueOwn(
    result: OpenResult,
    remoteRecord: ProgressRecord | null,
    remoteVersion: string | null,
  ): Promise<boolean> {
    if (result.kind !== 'ok' || !remoteRecord) return false;
    const { record } = result;
    const later = record.deviceId === this.device.id && isLaterHere(record, remoteRecord, this.partsOf(record.bookId));
    if (!later && !this.isOwnNewer(record, remoteRecord)) return false;
    const queueKey = `syncq/progress/${record.bookId}.json`;
    const queued = await this.local.get<QueueItem>(queueKey);
    if (queued && !(later && queued.mode === 'finished')) return false;
    const text = JSON.stringify({ ...record, finished: queued?.finished ?? record.finished });
    await this.local.set<QueueItem>(queueKey, { text, baseVersion: remoteVersion });
    return true;
  }

  /** Drive's record with the place listened to here, as this device's write. */
  private withPlaceHere(drive: ProgressRecord, here: ProgressRecord): ProgressRecord {
    const { markedBy: _mark, ...rest } = drive;
    return {
      ...rest,
      partFileId: here.partFileId,
      partOffsetMs: here.partOffsetMs,
      bookPositionMs: here.bookPositionMs,
      listenedAt: listenedAtOf(here),
      updatedAt: this.now().toISOString(),
      deviceId: this.device.id,
      deviceName: this.device.name,
    };
  }

  /** The local half of `open()`: rules (2) to (5), on what Drive answered. */
  private async weigh(
    bookId: string,
    { remoteRecord, remoteVersion, online, prevBase }: {
      remoteRecord: ProgressRecord | null;
      remoteVersion: string | null;
      online: boolean;
      prevBase: string | null;
    },
  ): Promise<OpenResult> {
    const fileName = `progress/${bookId}.json`;
    let localRecord = (await this.localRecord(bookId)) ?? null;

    // A position queued on top of this very version is newer, whatever the clocks say.
    const queued = await this.local.get<QueueItem>(`syncq/${fileName}`);
    const onTop = online && queued && queued.mode !== 'finished' && queued.baseVersion === remoteVersion;
    if (onTop && localRecord && !localRecord.pendingConflict?.length && remoteRecord?.pendingConflict?.length) {
      // N2: this conflict was answered here; the answer has yet to reach Drive.
      return { kind: 'ok', record: localRecord };
    }

    if (remoteRecord && remoteRecord.pendingConflict && remoteRecord.pendingConflict.length > 0) {
      const entries: ConflictEntry[] = [entryOf(remoteRecord), ...remoteRecord.pendingConflict];
      // Finished elsewhere: the copy here knows it before the answer, which may be given without a connection.
      if (remoteRecord.finished && remoteVersion !== prevBase && localRecord && !localRecord.finished && queued?.mode !== 'finished') {
        localRecord = { ...localRecord, finished: true, listenedAt: listenedAtOf(localRecord) };
        await this.local.set(`progress/${bookId}`, localRecord);
      }
      return {
        kind: 'conflict',
        record: remoteRecord,
        entries: sortEntries(this.isUnsynced(localRecord, entries) ? this.withLocal(localRecord, entries) : entries),
        ...this.ownLatest(localRecord, entries),
      };
    }

    if (!online && localRecord?.pendingConflict?.length) {
      const entries = this.withLocal(localRecord, localRecord.pendingConflict);
      return {
        kind: 'conflict',
        record: localRecord,
        entries: sortEntries(entries),
        ...this.ownLatest(localRecord, localRecord.pendingConflict),
      };
    }

    // Drive no longer holds the conflict (resolved on another device): the
    // local copy stops carrying it, so its saves sync again. While that leaves
    // a question it is dropped only with the answer (R14): until then it marks
    // listening that is nowhere else.
    const settled = online && !!localRecord?.pendingConflict?.length;
    const unseen = remoteRecord !== null && remoteRecord.deviceId !== this.device.id && remoteVersion !== prevBase;
    if (settled && localRecord && remoteRecord) {
      // Unless a late upload wrote over it: an answer is never older than the
      // places it settled. One of ours that is, and is kept nowhere else, is
      // still to be asked about. It is also offered when Drive's place is the
      // newer one but would be asked about anyway.
      const buried = this.buriedPlace(localRecord, remoteRecord);
      const asks = unseen && farFromAll(remoteRecord, [localRecord], this.partsOf(bookId));
      if (buried && (asks || timeOf(buried.listenedAt) > timeOf(listenedAtOf(remoteRecord)))) {
        const entries = sortEntries([entryOf(remoteRecord), buried]);
        return { kind: 'conflict', record: remoteRecord, entries };
      }
    }
    if (settled && localRecord) localRecord = withoutConflict(localRecord);

    if (
      unseen &&
      remoteRecord &&
      localRecord &&
      !samePlace(remoteRecord, localRecord, this.partsOf(bookId))
    ) {
      return { kind: 'other-device', local: localRecord, remote: remoteRecord };
    }

    const laterThere = !onTop && remoteRecord && localRecord && this.isOwnLater(remoteRecord, localRecord) ? remoteRecord : null;
    const waiting = queued && queued.mode !== 'finished';
    if (laterThere && localRecord && waiting && farFromAll(laterThere, [localRecord], this.partsOf(bookId))) {
      return { kind: 'other-device', local: localRecord, remote: laterThere };
    }

    // Written later, but listened to earlier: the native part sent what it was
    // last handed, and never got the place here (plan 3.1).
    const older = remoteRecord !== null && this.isOwnNewer(localRecord ?? undefined, remoteRecord);
    if (remoteRecord && (!localRecord || (!onTop && !older && (laterThere || remoteRecord.updatedAt >= localRecord.updatedAt)))) {
      // The same place written later but listened to earlier, as by a late
      // upload: the listening here stays, or an older place could win from it.
      const markWaits = laterThere && queued && localRecord?.finished;
      const record = isLaterHere(localRecord, remoteRecord, this.partsOf(bookId))
        ? this.withPlaceHere(remoteRecord, localRecord)
        : markWaits
          ? { ...remoteRecord, finished: true }
          : remoteRecord;
      await this.local.set(`progress/${bookId}`, record);
      await this.local.set(`syncbase/${fileName}`, remoteVersion);
      return { kind: 'ok', record };
    }
    if (settled && localRecord) await this.local.set(`progress/${bookId}`, localRecord);
    const marked = remoteRecord?.markedBy !== undefined && remoteVersion !== prevBase;
    if ((unseen || marked) && remoteRecord?.finished && localRecord && !localRecord.finished) {
      // The same place, ours written later: as in flush's merge, finished on
      // either side stays finished, unless a change made here is still queued.
      if (queued?.mode !== 'finished') {
        localRecord = { ...localRecord, finished: true, listenedAt: listenedAtOf(localRecord) };
        await this.local.set(`progress/${bookId}`, localRecord);
      }
    }
    if (online) await this.local.set(`syncbase/${fileName}`, remoteVersion);
    if (localRecord) return { kind: 'ok', record: localRecord };

    return { kind: 'none' };
  }

  /**
   * Plan 1.5 Task 2 (R12): the user answered an `other-device` prompt. The
   * version `open()` compared is the base of later writes, and is not asked
   * about again.
   *
   * R15: `stay` is this device's place, if the user chose it, or the other one
   * if that is the older of the two. It is stored and
   * queued before the base moves, so closing the app or a failed load can't
   * lose it. As in a `resolve` without opts, the choice counts as listening at
   * the moment it was made: `at`. `there` is the other device's record, if the
   * user chose that: it becomes the copy here, or a book closed before the
   * player got there would open at the place they left.
   * Returns the record stored for `stay`, or for `there` when a mark made here was added to it. Throws `RemoteMovedError`, changing
   * nothing, when a place was taken back since `question` (plan 3.1).
   */
  async answered(
    bookId: string,
    stay?: ProgressRecord,
    question?: Weighed,
    { at, there }: { at?: string; there?: ProgressRecord } = {},
  ): Promise<ProgressRecord | null> {
    const tappedMs = at !== undefined ? timeOf(at) : this.now().getTime();
    const compared = question?.version !== undefined ? question.version : this.compared.get(bookId);
    if (compared === undefined) return null;
    const returns = question ? (question.returns ?? 0) : this.returnsCompared(bookId);
    const fileName = `progress/${bookId}.json`;
    const stored = await this.locally(async () => {
      this.nothingCameBack(fileName, returns);
      let record: ProgressRecord | null = null;
      const mark = markOf(await this.local.get<QueueItem>(`syncq/${fileName}`));
      if (stay) {
        const { markedBy: _mark, ...place } = withoutConflict(stay);
        await this.localRecord(bookId);
        this.know(bookId, stay);
        record = {
          ...place,
          finished: mark ?? place.finished,
          updatedAt: this.now().toISOString(),
          listenedAt: this.later(bookId, tappedMs),
          deviceId: this.device.id,
          deviceName: this.device.name,
        };
        await this.local.set(chosenKey(fileName), true);
        await this.local.set<QueueItem>(`syncq/${fileName}`, {
          text: JSON.stringify(record),
          baseVersion: compared,
          ...(mark ? { mark } : {}),
        });
        await this.local.set(`progress/${bookId}`, record);
        this.know(bookId, record);
      } else {
        await this.local.del(chosenKey(fileName));
        const local = await this.local.get<ProgressRecord>(`progress/${bookId}`);
        // Its own later place: what was queued here was shown, and not chosen (R21).
        if (there?.deviceId === this.device.id) await this.adoptLocally(there, compared, this.uploadOf(fileName) !== null);
        // The book was marked here, and that goes along.
        else if (there && mark !== undefined && mark !== there.finished) {
          record = await this.adoptLocally(there, compared, this.uploadOf(fileName) !== null);
        } else if (there) await this.local.set(`progress/${bookId}`, there);
        else if (local?.pendingConflict) await this.local.set(`progress/${bookId}`, withoutConflict(local));
      }
      await this.local.set(`syncbase/${fileName}`, compared);
      return record;
    });
    if (stored) this.emit({ kind: 'progress', record: stored });
    if (!stored || !stay) this.driveSeen();
    return stored;
  }

  /**
   * Whether the local position is listening that never reached Drive: listened
   * to here, later than every entry this device already contributed.
   */
  private isUnsynced(local: ProgressRecord | null, entries: ConflictEntry[]): local is ProgressRecord {
    if (!local || local.deviceId !== this.device.id) return false;
    const t = timeOf(listenedAtOf(local));
    return entries.every((e) => e.deviceId !== this.device.id || timeOf(e.listenedAt) < t);
  }

  /**
   * The conflict entries plus the local position, when that is more than 30 s
   * from every entry.
   */
  private withLocal(local: ProgressRecord, entries: ConflictEntry[]): ConflictEntry[] {
    if (!farFromAll(local, entries, this.partsOf(local.bookId))) return entries;
    return [...entries, { ...entryOf(local), offline: true }];
  }

  /**
   * Unsynced local listening within 30 s of any entry, which `withLocal` leaves
   * out. Near another device's entry it counts too (N1): that entry has its own,
   * possibly older, time, and a place elsewhere would win from it.
   */
  private ownLatest(local: ProgressRecord | null, entries: ConflictEntry[]): { ownLatest?: ConflictEntry } {
    if (!this.isUnsynced(local, entries) || farFromAll(local, entries, this.partsOf(local.bookId))) return {};
    return { ownLatest: { ...entryOf(local), offline: true } };
  }

  /** The Drive version an automatic answer was weighed against. */
  private async comparedVersion(bookId: string): Promise<string | null> {
    const compared = this.compared.get(bookId);
    if (compared !== undefined) return compared;
    return (await this.local.get<string | null>(`syncbase/progress/${bookId}.json`)) ?? null;
  }

  /** The Drive version an answer was given on. */
  private async seenVersion(bookId: string, opts: ResolveOptions | undefined): Promise<string | null> {
    return opts?.asked?.version !== undefined ? opts.asked.version : this.comparedVersion(bookId);
  }

  /** Read as an answer is given, not when its turn comes: another `open()` may have weighed more by then. */
  private returnsCompared(bookId: string): number {
    return this.comparedReturns.get(bookId) ?? 0;
  }

  /** Plan 3.1: an answer stores nothing over a place taken back since `open()` weighed. In a `locally` turn. */
  private nothingCameBack(fileName: string, returns: number): void {
    if (returns !== this.returnsOf(fileName)) throw new RemoteMovedError();
  }

  private choicesOf(fileName: string): number {
    return this.choices.get(fileName) ?? 0;
  }

  /** Nor does an automatic answer over the user's own, given while Drive was read for it. In a `locally` turn. */
  private nothingChosen(fileName: string, choices: number): void {
    if (choices !== this.choicesOf(fileName)) throw new RemoteMovedError();
  }

  /**
   * Applies the user's conflict choice: writes the chosen position with
   * `pendingConflict` cleared, everywhere — remote directly when online, or
   * via a queued resolve write when offline.
   *
   * Plan 1.2 Task 3: takes turns with `flush()` (m6), so a flush that already
   * read the conflicted record can't land after the resolve; a queued resolve
   * remembers the remote version it was made against (I5).
   *
   * Plan 1.5 Task 1: `opts.listenedAt` marks an automatic answer and says
   * when the chosen position was listened to. It never covers a Drive version
   * newer than the one `open()` compared: that throws `RemoteMovedError` and
   * changes nothing. The user's own choice (no `listenedAt`) counts as
   * listening at the moment they made it (`opts.at`), not when Drive answered:
   * what was heard natively meanwhile is later (plan 3.1); only a place taken back since that `open()` refuses it
   * (plan 3.1). R10: the answer to a question (`opts.asked.version`) goes over
   * that version only. If Drive has moved on, the answer stays queued on it, so
   * `flush` finds the difference and the user is asked again. Undo knows no
   * version: it wins.
   *
   * Speed and finished come from Drive's record, except that an automatic
   * answer keeps this device's own where the position is its own, and never
   * loses a queued finished-only change.
   *
   * Plan 1.5 Task 2: saves may go on meanwhile. An automatic answer for this
   * device's own position takes the latest one saved here, so listening heard
   * while Drive was slow is kept. Returns the record written, once its upload
   * has ended.
   *
   * N2: `stored` is called with the record as soon as it is stored and queued
   * here (see `onceStored`). The answer uploads at once if no other upload is on its way, else
   * through a flush, which reads Drive again first.
   */
  async resolve(
    bookId: string,
    chosen: ChosenPosition,
    opts?: ResolveOptions,
    stored?: (record: ProgressRecord) => void,
  ): Promise<ProgressRecord> {
    const returns = opts?.asked ? (opts.asked.returns ?? 0) : this.returnsCompared(bookId);
    const tappedMs = opts?.at !== undefined ? timeOf(opts.at) : this.now().getTime();
    const fileName = `progress/${bookId}.json`;
    if (opts?.listenedAt === undefined) this.choices.set(fileName, this.choicesOf(fileName) + 1);
    const choices = this.choicesOf(fileName);
    const taking = this.takeTurn();
    let choice: StoredChoice | undefined;
    try {
      // The user's own choice is not weighed again, so closing the app while
      // Drive is slow must not lose it.
      if (opts?.listenedAt === undefined) choice = await this.storeChoice(bookId, chosen, opts, returns, tappedMs);
    } catch (err) {
      void taking.then((release) => release());
      throw err;
    }
    const release = await taking;
    try {
      return await this.resolveOnce(bookId, chosen, opts, { choice, stored, returns, choices, release });
    } finally {
      release();
    }
  }

  /**
   * Stores and queues the user's choice before Drive is asked, on the local
   * copy; `resolveOnce` completes it with what Drive holds.
   */
  private storeChoice(
    bookId: string,
    chosen: ChosenPosition,
    opts: ResolveOptions | undefined,
    returns: number,
    tappedMs: number,
  ): Promise<StoredChoice> {
    const fileName = `progress/${bookId}.json`;
    return this.locally(async () => {
      this.nothingCameBack(fileName, returns);
      const baseVersion = await this.seenVersion(bookId, opts);
      const queued = await this.local.get<QueueItem>(`syncq/${fileName}`);
      const mark = opts?.mark ?? markOf(queued);
      await this.localRecord(bookId);
      this.knowTime(bookId, chosen.listenedAt);
      const at = this.later(bookId, tappedMs);
      this.knowTime(bookId, at);
      const record = await this.resolvedRecord(bookId, chosen, { ...opts, at }, null, mark);
      const item: QueueItem = { text: JSON.stringify(record), baseVersion, mode: 'resolve', ...(mark ? { mark } : {}), ...(opts?.over ? { over: record.listenedAt } : {}) };
      await this.markChosen(fileName, opts); // first: a kill in between must not leave the answer without it
      await this.local.set(`syncq/${fileName}`, item);
      await this.local.set(`progress/${bookId}`, record);
      await this.local.set(`syncbase/${fileName}`, baseVersion);
      return { mark, finished: record.finished, at };
    });
  }

  /** R10: whether what is being stored answers a question, so that only the user may answer what follows from it. */
  private markChosen(fileName: string, opts: ResolveOptions | undefined): Promise<void> {
    const key = chosenKey(fileName);
    return opts?.asked?.version === undefined ? this.local.del(key) : this.local.set(key, true);
  }

  /** The finished flag a stored choice must end up with, if Drive's is not to decide: set before it, or since. */
  private async markOn(choice: StoredChoice | undefined, fileName: string): Promise<boolean | undefined> {
    if (!choice) return undefined;
    const queued = await this.local.get<QueueItem>(`syncq/${fileName}`);
    const now = queued && safeParse<ProgressRecord>(queued.text)?.finished;
    return now !== undefined && now !== choice.finished ? now : choice.mark;
  }

  private async resolveOnce(
    bookId: string,
    chosen: ChosenPosition,
    opts: ResolveOptions | undefined,
    { choice, stored, returns, choices, release }: {
      choice: StoredChoice | undefined;
      stored: ((record: ProgressRecord) => void) | undefined;
      returns: number;
      choices: number;
      release: () => void;
    },
  ): Promise<ProgressRecord> {
    const automatic = opts?.listenedAt !== undefined;
    const fileName = `progress/${bookId}.json`;
    const uploading = this.uploadOf(fileName);
    let base: ProgressRecord | null = null;
    const seenVersion = await this.seenVersion(bookId, opts);
    let baseVersion = seenVersion;
    let reachable = false;
    try {
      const remoteFile = await this.readRemote(fileName);
      reachable = true;
      baseVersion = remoteFile?.version ?? null;
      if (remoteFile) base = safeParse<ProgressRecord>(remoteFile.text);
    } catch {
      // Offline: fall back to the local copy and the last version seen.
    }
    if (automatic && baseVersion !== seenVersion) throw new RemoteMovedError();
    // R10: there may be something in it that nobody was asked about.
    const moved = opts?.asked?.version !== undefined && baseVersion !== seenVersion;
    if (moved) {
      baseVersion = seenVersion;
      base = null;
    }
    const { resolved, item } = await this.locally(async () => {
      this.nothingCameBack(fileName, returns);
      if (automatic) this.nothingChosen(fileName, choices);
      const mark = await this.markOn(choice, fileName);
      const resolved = await this.resolvedRecord(bookId, chosen, choice ? { ...opts, at: choice.at } : opts, base, mark);
      const landed = this.coverUpload(uploading, { seen: baseVersion, read: reachable, automatic });
      // Queued before the upload, and the base last: if the app is closed
      // anywhere in between, flush or the next open finishes the answer.
      const item: QueueItem = {
        text: JSON.stringify(resolved),
        baseVersion: landed ?? baseVersion,
        mode: 'resolve',
        ...(mark ? { mark } : {}),
        ...(opts?.over ? { over: resolved.listenedAt } : {}),
      };
      await this.markChosen(fileName, opts);
      await this.local.set(`syncq/${fileName}`, item); // supersedes any queued write
      await this.local.set(`progress/${bookId}`, resolved);
      // The base may have moved past the compared version while Drive is
      // unreachable now: later writes must still notice what nobody weighed.
      await this.local.set(`syncbase/${fileName}`, landed ?? seenVersion);
      return { resolved, item };
    });
    this.emit({ kind: 'progress', record: resolved });
    stored?.(resolved);

    // An answer is never written over a version it could not read, or whose
    // place the question did not show; flush compares first.
    if (!reachable) return resolved;
    if (moved || this.upload) {
      release();
      await this.flush();
      return resolved;
    }
    try {
      const turn: Turn = { from: item.baseVersion, returns, release };
      const version = await this.putAndTrack(fileName, `syncq/${fileName}`, item.text, turn, item);
      // Unless `open()` has compared another version meanwhile: that one counts.
      if ((await this.comparedVersion(bookId)) === seenVersion) this.compared.set(bookId, version);
    } catch {
      // Offline: it stays queued; flush writes it directly.
    }
    return resolved;
  }

  /** The record an answer leaves, built from `base` (Drive's, if read) or the local copy. */
  private async resolvedRecord(
    bookId: string,
    chosen: ChosenPosition,
    opts: ResolveOptions | undefined,
    base: ProgressRecord | null,
    mark?: boolean,
  ): Promise<ProgressRecord> {
    const fileName = `progress/${bookId}.json`;
    const local = (await this.local.get<ProgressRecord>(`progress/${bookId}`)) ?? null;
    base ??= local;
    let place: Pick<ProgressRecord, 'bookPositionMs' | 'partFileId' | 'partOffsetMs'> = chosen;
    let listenedAt = opts?.listenedAt;
    let speed = base?.speed ?? 1;
    let finished = base?.finished ?? false;
    if (listenedAt !== undefined) {
      const mine = chosen.deviceId === this.device.id && local?.deviceId === this.device.id ? local : undefined;
      let live = opts;
      if (mine && timeOf(listenedAtOf(mine)) > timeOf(listenedAt)) {
        place = mine;
        listenedAt = listenedAtOf(mine);
        live = mine;
      }
      speed = live?.speed ?? mine?.speed ?? speed;
      // Finished on either side stays finished; an explicit mark still queued
      // beats both, and is carried here because the queue is cleared below.
      finished = (live?.finished ?? mine?.finished ?? false) || finished;
      const queued = await this.local.get<QueueItem>(`syncq/${fileName}`);
      finished = markOf(queued) ?? finished;
    }
    finished = mark ?? finished;

    const updatedAt = this.now().toISOString();
    return {
      schemaVersion: 1,
      bookId,
      partFileId: place.partFileId,
      partOffsetMs: place.partOffsetMs,
      bookPositionMs: place.bookPositionMs,
      speed,
      finished,
      updatedAt,
      listenedAt: listenedAt ?? opts?.at ?? updatedAt,
      deviceId: this.device.id,
      deviceName: this.device.name,
      ...(base?.parId ? { parId: base.parId } : {}),
      // pendingConflict is intentionally dropped: the conflict is resolved.
    };
  }

  /**
   * Plan 1.5 Task 1: another device's newer record becomes ours, unchanged.
   * Writes nothing to Drive, which already holds it. A queued position write
   * is dropped, as the newer listening replaces it; a queued finished-only
   * change stays. Takes turns with `flush()`, not with `save()`: keep saves
   * stopped while awaiting this. If an upload of this file is on its way (N2),
   * the record is queued after all, to go back on top of what that leaves. Throws `RemoteMovedError`, changing nothing,
   * when Drive no longer holds the version `open()` saw, or a place was taken
   * back since. Returns the record,
   * with a queued finished change applied, once that upload has ended; `stored`
   * gets it before.
   */
  async adopt(record: ProgressRecord, stored?: (record: ProgressRecord) => void): Promise<ProgressRecord> {
    const returns = this.returnsCompared(record.bookId);
    const choices = this.choicesOf(`progress/${record.bookId}.json`);
    const release = await this.takeTurn();
    try {
      return await this.adoptOnce(record, stored, { returns, choices, release });
    } finally {
      release();
    }
  }

  private async adoptOnce(
    record: ProgressRecord,
    stored: ((record: ProgressRecord) => void) | undefined,
    { returns, choices, release }: { returns: number; choices: number; release: () => void },
  ): Promise<ProgressRecord> {
    const fileName = `progress/${record.bookId}.json`;
    const seenVersion = await this.comparedVersion(record.bookId);
    const uploading = this.uploadOf(fileName);
    let remoteVersion = seenVersion;
    let reachable = false;
    try {
      remoteVersion = (await this.readRemote(fileName))?.version ?? null;
      reachable = true;
    } catch {
      // Offline: keep going with the version `open()` saw.
    }
    if (remoteVersion !== seenVersion) throw new RemoteMovedError();

    const adopted = await this.locally(async () => {
      this.nothingCameBack(fileName, returns);
      this.nothingChosen(fileName, choices);
      this.coverUpload(uploading, { seen: seenVersion, read: reachable, automatic: true });
      return this.adoptLocally(record, seenVersion, uploading !== null);
    });
    this.emit({ kind: 'progress', record: { ...record, finished: adopted.finished } });
    stored?.(adopted);
    if (uploading) {
      release();
      void this.flush();
      await uploading.ended;
    }
    return adopted;
  }

  private async adoptLocally(
    record: ProgressRecord,
    seenVersion: string | null,
    uploading: boolean,
  ): Promise<ProgressRecord> {
    const fileName = `progress/${record.bookId}.json`;
    const queueKey = `syncq/${fileName}`;
    await this.local.set(`progress/${record.bookId}`, record);
    const queued = await this.local.get<QueueItem>(queueKey);
    let adopted = record;
    // A mark that rode on a place here still counts for this device's own later place (R21).
    const rode =
      record.deviceId === this.device.id && !record.finished && !!queued && !!safeParse<ProgressRecord>(queued.text)?.finished;
    const mark = markOf(queued) ?? (rode ? true : undefined);
    if (queued && mark !== undefined && !uploading) {
      // Its text still holds this device's old position, which flush writes
      // as-is while Drive is unchanged: put the flag on the adopted record.
      const flagged = this.withFinished(record, mark);
      await this.local.set<QueueItem>(queueKey, {
        ...queued,
        text: JSON.stringify(flagged),
        baseVersion: seenVersion,
        mode: 'finished',
        finished: flagged.finished,
      });
      adopted = flagged;
    } else if (uploading) {
      // Stamped as this device's write: under its own name the other device
      // would take it for an old write of its own, and not compare. A queued
      // mark goes along: alone, it could land on the old place being uploaded.
      adopted = this.withFinished(record, mark ?? record.finished);
      await this.local.set<QueueItem>(queueKey, {
        text: JSON.stringify(adopted),
        baseVersion: seenVersion,
        mode: 'resolve',
        ...(mark ? { mark } : {}),
      });
    } else {
      await this.local.del(queueKey);
    }
    if (adopted.finished !== record.finished) await this.local.set(`progress/${record.bookId}`, { ...record, finished: adopted.finished });
    // As in `resolveOnce`: last, and the version adopted, never a later one.
    await this.local.set(`syncbase/${fileName}`, seenVersion);
    return adopted;
  }

  // ---- Plan 3.1: on Android a native part owns playback and the place while Bard is off screen

  private uploadGate: (() => Promise<boolean>) | null = null;
  /** Per progress file, how often `takeBack` stored something: what was read before that may be older. */
  private readonly returns = new Map<string, number>();
  /** Per book: the copy here as the return under way left it, and whether that counted in `returns`. */
  private readonly inReturn = new Map<string, { left: ProgressRecord | undefined; counted: boolean }>();

  private returnsOf(fileName: string): number {
    return this.returns.get(fileName) ?? 0;
  }

  /**
   * `gate` is asked right before every progress write. On false the write stays
   * queued as it is, and goes with the first `flush()` after the gate opens;
   * the engine can't see it open. Other files don't ask.
   */
  setUploadGate(gate: (() => Promise<boolean>) | null): void {
    this.uploadGate = gate;
  }

  /** No answer in time, or an error, is a no: the write only waits. */
  private gateOpen(fileName: string): Promise<boolean> {
    const gate = this.uploadGate;
    if (!gate || !fileName.startsWith('progress/')) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), READ_LIMIT_MS);
      gate()
        .then(resolve, () => resolve(false))
        .finally(() => clearTimeout(timer));
    });
  }

  /**
   * What the native part needs to go on with the place. An upload still on its
   * way counts as unsent on the version it is written over: if it lands first,
   * the native part finds another version and leaves its place to the engine.
   * `question`: two places are not settled, or the user's answer has yet to be
   * in Drive. Then the native part must only keep its places.
   */
  handOver(
    bookId: string,
  ): Promise<Progress> {
    const queueKey = `syncq/progress/${bookId}.json`;
    return this.locally(async () => {
      let record = (await this.localRecord(bookId)) ?? null;
      let base = (await this.local.get<string | null>(`syncbase/progress/${bookId}.json`)) ?? null;
      const queued = await this.local.get<QueueItem>(queueKey);
      if (queued?.mode === 'finished') {
        // Its own base can be a version whose place nobody weighed (R16): only
        // the flag may go on top of that, never the place here.
        if (!queued.handed) await this.local.set<QueueItem>(queueKey, { ...queued, handed: true });
      } else if (queued) {
        base = queued.baseVersion;
      }
      const finished = queued && safeParse<ProgressRecord>(queued.text)?.finished;
      if (record && finished !== undefined) record = { ...record, finished };
      const chosen = await this.local.get<boolean>(chosenKey(`progress/${bookId}.json`));
      const question = !!record?.pendingConflict?.length || !!chosen;
      const latest = this.latest.get(bookId);
      const forgottenAt = record ? null : await this.forgottenAt(bookId);
      const latestAt = latest === undefined ? null : new Date(latest).toISOString();
      return { record, base, unsent: queued !== undefined, question, latestAt, forgottenAt };
    });
  }

  /**
   * As `handOver`, for a book that isn't open but that the native part has.
   * Null when nothing here says that this storage knew of it: storage that was
   * lost must not take the only copy from the native part.
   */
  async progressFor(bookId: string): Promise<Progress | null> {
    const taken = await this.local.get<Taken>(`taken/${bookId}`);
    if (!taken?.has && (await this.local.get<number>(`forgot/${bookId}`)) === undefined) return null;
    const progress = await this.handOver(bookId);
    return progress.record || progress.forgottenAt !== null ? progress : null;
  }

  /** The place here, for a player that stands on it already; `returns` as in an `OpenResult`. */
  standing(bookId: string): Promise<{ record: ProgressRecord | null; returns: number }> {
    return this.locally(async () => ({
      record: (await this.localRecord(bookId)) ?? null,
      returns: this.returnsOf(`progress/${bookId}.json`),
    }));
  }

  /** Until no upload is on its way and no flush is under way, but at most `limitMs`. */
  settled(limitMs: number): Promise<void> {
    if (!this.upload && this.flushes === 0) return Promise.resolve();
    return new Promise((resolve) => {
      let waiting = true;
      const end = (): void => {
        waiting = false;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(end, limitMs);
      void (async () => {
        while (waiting && (this.upload || this.flushes > 0)) await (this.upload?.ended ?? this.flushChain);
        if (waiting) end();
      })();
    });
  }

  /**
   * Stores what the native part wrote (`known`) and could not write (`kept`).
   * Local only. The native part repeats a return until told it was taken, also
   * after a restart, when the engine may be further: the same one again
   * changes nothing. `forget` leaves `taken/` in place for that reason.
   *
   * Order decides, not times: native can't know the times of a hand-off it
   * never got, and clocks can be set back. What was heard natively and is new
   * here was heard after all that was stored here, except what was stored
   * during this same return (`again`): that stays.
   */
  async takeBack(
    { bookId, known, kept, moved }: Pick<NativeReturn, 'bookId' | 'known' | 'kept'> & Partial<Pick<NativeReturn, 'moved'>>,
    { again = false, leaving }: TakeBackOptions = {},
  ): Promise<void> {
    const fileName = `progress/${bookId}.json`;
    const takenKey = `taken/${bookId}`;
    this.know(bookId, known?.record);
    this.knowTime(bookId, kept?.listenedAt);
    const record = await this.locally(async () => {
      const taken = (await this.local.get<Taken>(takenKey)) ?? { version: null, kept: null };
      const keptText =
        kept &&
        JSON.stringify([kept.partFileId, kept.partOffsetMs, kept.bookPositionMs, kept.speed, kept.finished, kept.listenedAt, kept.base]);
      const newKnown = known !== null && known.version !== taken.version;
      const newKept = kept !== null && keptText !== taken.kept;
      const local = await this.local.get<ProgressRecord>(`progress/${bookId}`);
      const before = again ? this.inReturn.get(bookId) : undefined;
      const here = before !== undefined && !sameListening(before.left, local);
      if (!newKnown && !newKept) {
        if (!before) this.inReturn.set(bookId, { left: local, counted: false });
        return null;
      }
      // First of all: an upload is either on its way by now, or will not start.
      // Once per return: an answer given during it is not refused.
      if (!before?.counted && !here) this.returns.set(fileName, this.returnsOf(fileName) + 1);

      const queued = await this.local.get<QueueItem>(`syncq/${fileName}`);
      // Marked as not finished after the hand-over: the native part went on with the old flag.
      const unmarked = queued?.mode === 'finished' && !queued.finished && !queued.handed;
      const chosen = queued?.mode === 'resolve' || !!(await this.local.get<boolean>(chosenKey(fileName)));
      const leave = async (to: Place & { deviceId?: string }): Promise<void> => {
        if (local && leaving && this.isLeft(local, to, { has: taken.has, chosen })) await leaving(local, to);
      };
      if (newKnown) await this.takeKnown(known, kept, queued, { unmarked, here, leave });
      // What is still to be sent counts, not the copy here: `open()` can have put Drive's old mark in that.
      const marked = queued && safeParse<ProgressRecord>(queued.text)?.finished;
      if (newKept) await this.takeKept(bookId, kept, known, { unmarked, marked, here, leave });
      // Heard to its end, and then the native part followed another device: the place went, but the book was finished.
      if (newKnown && moved?.from?.finished && !local?.finished && !unmarked && !here) await this.finishCopy(bookId);
      const record = (await this.local.get<ProgressRecord>(`progress/${bookId}`)) ?? null;
      const has = record && !sameListening(local, record) ? filePlaceOf(record) : taken.has;
      // Last: closed before this, the whole return is taken again.
      await this.local.set<Taken>(takenKey, {
        version: known?.version ?? taken.version,
        kept: keptText ?? taken.kept,
        ...(has ? { has } : {}),
      });
      if (!here) this.inReturn.set(bookId, { left: record ?? undefined, counted: true });
      return record;
    });
    if (record) this.emit({ kind: 'progress', record });
  }

  /** The native part has this record on disk: when it goes on, it is from there. */
  async handed(record: ProgressRecord): Promise<void> {
    const key = `taken/${record.bookId}`;
    await this.locally(async () => {
      const taken = (await this.local.get<Taken>(key)) ?? { version: null, kept: null };
      if (!taken.has || !equalPlace(taken.has, record)) await this.local.set<Taken>(key, { ...taken, has: filePlaceOf(record) });
    });
  }

  /**
   * Whether a place of this device would be gone without a word (R20): the
   * native part never had it, and can't have passed it on its way to `to`. A
   * choice of the user's is such a place wherever the native part went.
   */
  private isLeft(
    local: ProgressRecord,
    to: Place & { deviceId?: string },
    { has, chosen }: { has: FilePlace | undefined; chosen: boolean },
  ): boolean {
    if (local.deviceId !== this.device.id || !holdsPlace(local)) return false;
    if (!farFromAll(local, has ? [to, has] : [to], this.partsOf(local.bookId))) return false;
    const elsewhere = to.deviceId !== undefined && to.deviceId !== this.device.id;
    return chosen || elsewhere || to.bookPositionMs < local.bookPositionMs;
  }

  /**
   * The record Drive holds since the native part wrote it, or moved to it. It
   * replaces the copy here and what is queued, except a finished mark the
   * native part didn't have, and a later place here (flush compares that): one
   * stored during this return, or, when `known` was not heard natively, one
   * with a later time, as from a hand-over that never arrived.
   */
  private async takeKnown(
    { record: known, version, heard }: NonNullable<NativeReturn['known']>,
    kept: KeptPlace | null,
    queued: QueueItem | undefined,
    { unmarked, here, leave }: { unmarked: boolean; here: boolean; leave: (to: Place & { deviceId?: string }) => Promise<void> },
  ): Promise<void> {
    const fileName = `progress/${known.bookId}.json`;
    const queueKey = `syncq/${fileName}`;
    const local = await this.local.get<ProgressRecord>(`progress/${known.bookId}`);
    if (here) return;
    if (!heard && kept?.base !== version && local?.deviceId === this.device.id) {
      const latest = Math.max(...[entryOf(known), ...(known.pendingConflict ?? [])].map((e) => timeOf(e.listenedAt)));
      if (timeOf(listenedAtOf(local)) > latest) return;
    }
    await leave(known);

    // The native part never takes a mark away. One that only rode along on a
    // place here doesn't go to another device's place (R8).
    const markedHere =
      !!markOf(queued) || (known.deviceId === this.device.id && !!local?.finished);
    const mark = unmarked ? false : known.finished || markedHere;
    // An upload still on its way can land over this record: then it goes again,
    // as a write made meanwhile, which `finish` leaves in place.
    const again = this.uploadOf(fileName) !== null && !known.pendingConflict?.length;
    let record = known;
    if (again || mark !== known.finished) {
      record = this.withFinished(known, mark);
      await this.local.set<QueueItem>(queueKey, {
        text: JSON.stringify(record),
        baseVersion: version,
        ...(again ? {} : { mode: 'finished', finished: mark }),
      });
    } else {
      await this.local.del(queueKey);
    }
    await this.local.set(`progress/${known.bookId}`, record);
    await this.local.set(`syncbase/${fileName}`, version);
  }

  /**
   * A place listened to natively that Drive lacks: saved as listening at its
   * own time, on top of the version it was listened on. Not when `known` came
   * after it, nor over a place stored here during this return.
   */
  private async takeKept(
    bookId: string,
    kept: KeptPlace,
    known: NativeReturn['known'],
    { unmarked, marked, here, leave }: {
      unmarked: boolean;
      marked: boolean | undefined;
      here: boolean;
      leave: (to: Place) => Promise<void>;
    },
  ): Promise<void> {
    const local = await this.local.get<ProgressRecord>(`progress/${bookId}`);
    // Both times are native ones: written since, or left behind by a move.
    const beforeKnown =
      !!known &&
      (known.record.deviceId === this.device.id || kept.base !== known.version) &&
      timeOf(kept.listenedAt) <= timeOf(listenedAtOf(known.record));
    if (local && (beforeKnown || here)) {
      if (kept.finished && !unmarked) await this.finishCopy(bookId);
      return;
    }
    await leave(kept);
    // The place here may be in Drive, and native never knew its time (R17): what was heard after it must say so.
    const after = local?.deviceId === this.device.id ? timeOf(listenedAtOf(local)) + 1 : -Infinity;
    await this.saveLocally(
      {
        ...filePlaceOf(kept),
        bookId,
        speed: kept.speed,
        finished: !unmarked && (kept.finished || (marked ?? !!local?.finished)),
        listenedAt: timeOf(kept.listenedAt) >= after ? kept.listenedAt : new Date(after).toISOString(),
      },
      kept,
    );
  }

  /** Merges the incoming list with the local copy, caches it, queues the write. */
  async saveBookmarks(bookId: string, list: Bookmark[]): Promise<void> {
    const fileName = `bookmarks/${bookId}.json`;
    const cached = (await this.local.get<Bookmark[]>(`bookmarks/${bookId}`)) ?? [];
    const merged = mergeBookmarks(list, cached);
    await this.local.set(`bookmarks/${bookId}`, merged);
    const baseVersion = (await this.local.get<string | null>(`syncbase/${fileName}`)) ?? null;
    const file: BookmarkFile = { schemaVersion: 1, bookmarks: merged };
    await this.local.set<QueueItem>(`syncq/${fileName}`, {
      text: JSON.stringify(file),
      baseVersion,
    });
    this.emit({ kind: 'bookmarks', bookId });
  }

  /** Merges remote and local lists (tombstones win) and returns the result. */
  async loadBookmarks(bookId: string): Promise<Bookmark[]> {
    const fileName = `bookmarks/${bookId}.json`;
    const cached = (await this.local.get<Bookmark[]>(`bookmarks/${bookId}`)) ?? [];
    let remoteList: Bookmark[] = [];
    try {
      const remoteFile = await this.remote.get(fileName);
      if (remoteFile) {
        await this.local.set(`syncbase/${fileName}`, remoteFile.version);
        remoteList = safeParse<BookmarkFile>(remoteFile.text)?.bookmarks ?? [];
      }
    } catch {
      // Offline → the cached list.
    }
    const merged = mergeBookmarks(remoteList, cached);
    await this.local.set(`bookmarks/${bookId}`, merged);
    return merged;
  }

  /**
   * Forgets a book: deletes the remote files first, then the local copies,
   * queued writes and sync bases. Plan 1.2 Task 4 (m16): if Drive can't be
   * reached nothing is forgotten (`ForgetOfflineError`) — a local-only forget
   * would leave other devices out of step.
   */
  async forget(bookId: string): Promise<void> {
    const files = [`progress/${bookId}.json`, `bookmarks/${bookId}.json`];
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new ForgetOfflineError();
    // In a turn, so no flush or answer is between reading Drive and uploading.
    const release = await this.takeTurn();
    try {
      // The native part has a place that it would write there again.
      if (!(await this.gateOpen(files[0]!))) throw new ForgetOfflineError();
      const uploading = this.upload && files.includes(this.upload.fileName) ? this.upload : null;
      try {
        for (const fileName of files) await this.deleteRemote(fileName);
      } catch (err) {
        if (err instanceof TypeError) throw new ForgetOfflineError();
        throw err;
      }
      await this.locally(async () => {
        // Landed or not: if it is still on its way, its file goes once it ends.
        if (uploading) uploading.forgotten = true;
        if (this.uploadGate) {
          // First: killed in between, a player that still has the place must not store it.
          const record = await this.local.get<ProgressRecord>(`progress/${bookId}`);
          // Not before any place that is deleted, as the clock can be set back.
          const deleted = record ? [entryOf(record), ...(record.pendingConflict ?? [])] : [];
          const at = Math.max(Date.now(), ...deleted.map((entry) => timeOf(entry.listenedAt)));
          const last = await this.local.get<number>(`forgot/${bookId}`);
          await this.local.set(`forgot/${bookId}`, last === at ? at + 1 : at);
        }
        await this.local.del(`progress/${bookId}`);
        await this.local.del(`bookmarks/${bookId}`);
        for (const fileName of files) {
          await this.local.del(`syncbase/${fileName}`);
          await this.local.del(`syncq/${fileName}`);
        }
        await this.local.del(chosenKey(files[0]!));
      });
      // One that ended meanwhile may have landed after the delete, and may not
      // have seen the flag. No new upload can start during this turn.
      if (uploading && (uploading.landed !== undefined || this.upload !== uploading)) {
        await this.removeForgotten(uploading.fileName, uploading.text);
      }
    } finally {
      release();
    }
    this.compared.delete(bookId);
    this.unread.delete(bookId);
    this.emit({ kind: 'forget', bookId });
  }
}