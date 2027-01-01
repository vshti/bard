/**
 * Plan 1.2 Task 4: the app-service API. UI components call these instead of
 * reaching into sync, the controller or the store directly, so each user
 * action has one tested path.
 */
import { setDeviceName, type DeviceIdentity } from './device';
import { WORDS_PREFIX } from './inside';
import { get } from 'svelte/store';
import { edgesIdOf, type Edges } from '../core/library/edges';
import type { Effects } from '../core/library/bookSound';
import type { EditChange } from '../core/library/edits';
import { needsReading, type IndexEntry } from '../core/library/index';
import { addReading, dropReading, forgetReadings, readingUntil, type PastReading } from '../core/library/readings';
import { addUpNext, dropUpNext, moveUpNext } from '../core/library/upNext';
import type { CoverImage } from '../core/sync/editStore';
import { filePlaceOf, type FilePlace } from '../core/sync/place';
import { pickLatest } from '../core/sync/latest';
import { entryOf, listenedAtOf, mergeBookmarks, NEVER_LISTENED, timeOf, type Bookmark, type ProgressRecord } from '../core/sync/records';
import { onceStored } from '../core/sync/syncEngine';
import { heldKey } from '../core/reading/readingPlace';
import { saveOverrides as saveOverridesRemote } from '../core/sync/settingsStore';
import { isEbook, type Overrides } from '../core/types';
import { fetchCover, findCovers, type FoundCover } from '../core/covers/openLibrary';
import { audioCoverId, backgroundId, detailsId, editsOfBook, splitChange, type BackgroundSide } from '../core/library/edits';
import { COVER_KEY_PREFIX, COVER_LOOKS_KEY } from '../core/library/covers';
import { SERIES_BOOKS_KEY } from './seriesBooks';
import { EXTRA_PREFIX, EXTRAS_KEY } from './extras';
import { runPool } from './pool';
import { dropUnpinned } from '../core/reading/ebookFiles';
import { UNIT_MS } from '../core/reading/units';
import { NO_MARKS, roundOf } from '../core/stats/marks';
import { listsOf } from '../core/stats/sums';
import { bookForEdit, type BookForEdit, type DetailField } from './bookForEdit';
import { OVERRIDES_KEY } from './settingsSync';
import {
  controllerState,
  folderProblems,
  folderScans,
  indexEntries,
  justHidden,
  library,
  progressByBook,
  triedBooks,
  resetDone,
  signOutState,
  upNextBooks,
  type AppContext,
  type ConflictEntry,
} from '../ui/stores/app';

export { ForgetOfflineError } from '../core/sync/syncEngine';
export type { BookForEdit, DetailField };

/** Plan 3.1: the player on this phone keeps the place still, so nothing may be deleted: it would come back. */
export class PlaceAwayError extends Error {
  constructor() {
    super("Bard's player still has this book's place, so nothing was deleted. Try again in a moment.");
    this.name = 'PlaceAwayError';
  }
}

/** How long the edit sheet waits for Drive, like the other reads that decide something. */
const EDIT_LOOK_MS = 15_000;

/** Resolves with `p`, or after `ms` without it. */
function atMost(ms: number, p: Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    p.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Keys `clearCache` removes, beside the scanner's: rebuildable library data only (M9). */
const CACHE_KEYS = ['library-index', OVERRIDES_KEY, COVER_LOOKS_KEY, EXTRAS_KEY, SERIES_BOOKS_KEY];
const CACHE_PREFIXES = [COVER_KEY_PREFIX, 'progressview/', EXTRA_PREFIX, WORDS_PREFIX];

export interface BookMark {
  bookId: string;
  mark: Bookmark;
}

export interface AppServices {
  /** Does nothing for an ebook: no place is written for one. */
  markFinished(bookId: string, finished: boolean): Promise<void>;
  /**
   * The book counts as never begun from now on, on all devices. Its bookmarks, its edits and what Hardcover has stay.
   * `resetDone` holds the way back. Works without a connection; rejects, with nothing changed, when it can't be stored.
   */
  resetProgress(bookId: string): Promise<void>;
  /**
   * A finished book begins anew, as with a reset, but when it was gone through before is kept, and shows. `resetDone` holds
   * the way back. Does nothing for one that isn't finished. Rejects, with nothing changed, when it can't be stored.
   */
  readAgain(bookId: string): Promise<void>;
  /** What was counted of this book, or of all (null), and when it was read before. Rejects when this can't be stored. */
  deleteStatistics(bookId: string | null): Promise<void>;
  /** Back to where the book was before its reset. */
  undoReset(): Promise<void>;
  /** Resolves the open conflict with the chosen entry, then plays from it. */
  chooseConflict(choice: ConflictEntry): Promise<void>;
  /** Plan 1.5 Task 3: back to the position before Bard's last automatic move. */
  undoMove(): Promise<void>;
  /** Closes the "Moved to …" bar and keeps the position. */
  dismissMove(): void;
  loadBookmarks(bookId: string): Promise<Bookmark[]>;
  /** Those of all books, as far as this device has them; `alsoDrive`: with what other devices have made. */
  everyBookmark(opts?: { alsoDrive?: boolean }): Promise<BookMark[]>;
  addBookmark(bookId: string, atMs: number, note?: string): Promise<Bookmark[]>;
  editBookmark(bookId: string, id: string, note: string): Promise<Bookmark[]>;
  deleteBookmark(bookId: string, id: string): Promise<Bookmark[]>;
  /** Plan 4.2 Task 7: a page of an ebook, under a name; `pinned` keeps it beside the text. */
  addPageMark(bookId: string, place: FilePlace, name: string, pinned?: boolean): Promise<Bookmark[]>;
  editPageMark(bookId: string, id: string, change: { name?: string; pinned?: boolean }): Promise<Bookmark[]>;
  /** Throws `ForgetOfflineError` when Drive can't be reached, and `PlaceAwayError`. */
  forget(bookId: string): Promise<void>;
  clearCache(): Promise<void>;
  /**
   * Plan 3.1: gets the place back first, which can take a while; `signOutState` shows it. False when the phone still
   * has the account. A second call while one is under way does nothing more.
   */
  signOut(): Promise<boolean>;
  saveOverrides(mutate: (o: Overrides) => void): Promise<void>;
  /**
   * Plan 4.1: adds a library folder (`root`: My Drive) and resolves once its books show. When it can't be read now,
   * `folderProblems` says so and a later refresh tries again.
   * `name`: what it goes by until it is read. `onChosen`: it is in the list, and its scan begins.
   * False for one that is chosen already.
   */
  addLibraryFolder(id: string, opts?: { name?: string; onChosen?: () => void }): Promise<boolean>;
  /** Asks Drive again for a folder that couldn't be read; `folderScans` counts meanwhile. Never rejects. */
  scanLibraryFolder(id: string): Promise<void>;
  /** Hides the folder's books at once, and pauses one that plays: no control would be left. Rejects for the only folder. */
  removeLibraryFolder(id: string): Promise<void>;
  /** Plan 1.2 Task 13 (M9): renames this device; later saves carry the new name. */
  renameDevice(name: string): Promise<DeviceIdentity>;
  /**
   * Plan 1.6 Task 3: what the edit sheet needs. `chapters` is null when the
   * book can't be read right now; reading one for the first time takes a while.
   * Rejects for a book that isn't in the library.
   */
  bookForEdit(bookId: string): Promise<BookForEdit>;
  /** Plan 1.6 Task 4: the book's cover without the edit, for the sheet's Reset. Null when there is none to show. */
  originalCover(bookId: string): Promise<Blob | null>;
  /** Plan 4.1 Task 8: asks openlibrary.org for covers, with these words. Rejects without an answer. */
  findCovers(query: string, signal?: AbortSignal): Promise<FoundCover[]>;
  /** The picture itself. Rejects when there is none (`NoPictureError`), or when the site doesn't let Bard have it. */
  fetchCover(c: FoundCover, signal?: AbortSignal): Promise<Blob>;
  /**
   * Whether a series can be merged into one book: only a folder can. With
   * `bookId`, from that book's menu: only the folder the book really is in.
   */
  canMerge(seriesId: string, bookId?: string): boolean;
  /**
   * Resolves once the change is stored on this device and shows; Drive gets it
   * later. Rejects, with nothing changed, when it can't be stored.
   */
  saveBookEdit(bookId: string, change: EditChange, cover?: CoverImage): Promise<void>;
  /** Plan 4.3 Task 8: the cover for listening to a narrated ebook, in the same way. Null: the book's own again. */
  saveAudioCover(bookId: string, cover: CoverImage | null): Promise<void>;
  /** The user's own picture behind the book on Home, in the same way. Null: none. */
  saveBackground(bookId: string, side: BackgroundSide, picture: CoverImage | null): Promise<void>;
  /** One that `bookBackgrounds` names; null when it can't be had now. */
  background(name: string): Promise<Blob | null>;
  /**
   * Hides these books on all devices, or brings them back. Resolves once that is stored on this device and shows; rejects,
   * with nothing changed, when it can't be. One that plays is paused, as no control is left; `justHidden` offers Undo.
   */
  setHidden(bookIds: string[], hidden: boolean): Promise<void>;
  /**
   * From now on the book is only tried: its place is kept, but it doesn't count as started. `false`: it counts, from
   * where it is. Resolves once that is stored on this device; rejects, with nothing changed, when it can't be.
   */
  setTried(bookId: string, tried: boolean): Promise<void>;
  /**
   * Puts books at the end of "Up next", but for those that show there already, or takes them off. Rejects, with nothing
   * changed, when this device can't store it.
   */
  setUpNext(bookIds: string[], on: boolean): Promise<void>;
  /** To this place among the books of "Up next" that show, from 0 on. Rejects as `setUpNext` does. */
  moveUpNext(bookId: string, to: number): Promise<void>;
  /** Skip silence, the boost and calmer loud scenes of one book, whatever Settings says. Counts at once. */
  setEffects(bookId: string, effects: Partial<Effects>): void;
  /**
   * How long the opening or the credits are that this audiobook's series leaves out, or the book when it is in none. 0:
   * they play. Rejects, with nothing changed, when this device can't store it.
   */
  setEdges(bookId: string, edges: Partial<Edges>): Promise<void>;
  /** Of the open book. Where it has a speed for reading along too, this is the one for listening. */
  setSpeed(rate: number): void;
}

/** The browser's own, also in the demo: the injected one is for Drive. */
const webFetch: typeof fetch = (input, init) => fetch(input, init);

export function createServices(ctx: AppContext): AppServices {
  signOutState.set('idle');
  let signingOut: Promise<boolean> | null = null;
  const signOut = async (): Promise<boolean> => {
    if (ctx.handover) signOutState.set('busy');
    await ctx.handover?.beforeSignOut().catch(() => {});
    if (ctx.hardcover) await atMost(3000, ctx.hardcover.disconnect()).catch(() => {}); // before the page may start anew
    if (ctx.stats) await atMost(3000, ctx.stats.signOut()).catch(() => {});
    await ctx.explain?.forgetKeys().catch(() => {});
    try {
      await ctx.auth.signOut();
    } catch (err) {
      if (err instanceof Error && err.name === 'SignOutError') {
        signOutState.set('failed');
        return false;
      }
      // The user is heading to Setup regardless; sign-in state clears there.
    }
    return true; // with a hand-over the page starts anew now
  };

  /** What Drive had, by the name of the file, so that a second search asks only for what is new there. */
  const marksInDrive = new Map<string, { version: string; marks: Bookmark[] }>();
  const MARKS = 'bookmarks/';
  const bookOf = (name: string): string => name.slice(MARKS.length).replace(/\.json$/, '');
  const readMarksInDrive = async (): Promise<void> => {
    const listed = await ctx.remote.list(MARKS);
    const there = new Set(listed.map((f) => f.name));
    for (const name of marksInDrive.keys()) if (!there.has(name)) marksInDrive.delete(name);
    await runPool(listed.filter((f) => marksInDrive.get(f.name)?.version !== f.version), 4, async ({ name }) => {
      const file = await ctx.remote.get(name).catch(() => null);
      if (!file) return;
      try {
        const { bookmarks } = JSON.parse(file.text) as { bookmarks?: Bookmark[] };
        if (Array.isArray(bookmarks)) marksInDrive.set(name, { version: file.version, marks: bookmarks });
      } catch {
        // Not a list of Bard's: it has nothing to find.
      }
    });
  };

  const newMarkId = (): string => `bm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  /** A change of the bookmark with this id, stamped so that it wins over what other devices have. */
  const changeMark = (bookId: string, id: string, change: Partial<Bookmark>): Promise<Bookmark[]> =>
    editBookmarks(bookId, (list) => list.map((b) => (b.id === id ? { ...b, ...change, changedAt: new Date().toISOString() } : b)));

  const editBookmarks = async (bookId: string, edit: (list: Bookmark[]) => Bookmark[]) => {
    const list = edit(await ctx.sync.loadBookmarks(bookId));
    await ctx.sync.saveBookmarks(bookId, list);
    void ctx.requestFlush();
    return list.filter((b) => !b.deleted);
  };

  /** Pauses the book if it is the open one, and tells its latest place on any device; null when it has none. */
  const stopAndFind = async (bookId: string): Promise<{ place: FilePlace; finished: boolean } | null> => {
    if (ctx.handover) await ctx.handover.ready();
    if (ctx.controller.currentBookId === bookId) await ctx.controller.pausePlaying();
    const found = await ctx.sync.open(bookId);
    let latest = null;
    let finished = false;
    if (found.kind === 'ok') {
      latest = entryOf(found.record);
      finished = found.record.finished;
    } else if (found.kind !== 'none') {
      latest = pickLatest(found, ctx.sync.deviceId, ctx.reading.partsOf(bookId)).latest;
      const isLocal = found.kind === 'other-device' && !!found.local && listenedAtOf(found.local) === latest.listenedAt;
      finished = found.kind === 'conflict' ? found.record.finished : (isLocal ? found.local! : found.remote).finished;
    }
    // A page that was turned without a connection is in no record yet.
    const held = await ctx.local.get<{ place: FilePlace; finished: boolean; at: string }>(heldKey(bookId));
    if (held?.place && (!latest || timeOf(held.at) > timeOf(latest.listenedAt))) return { place: filePlaceOf(held.place), finished: held.finished };
    return latest && { place: filePlaceOf(latest), finished };
  };

  /** Stores this place as the user's own choice, and brings the player there if it has the book. */
  const goTo = async (bookId: string, place: FilePlace, finished: boolean, over = false): Promise<void> => {
    const { controller, sync } = ctx;
    const { returns } = await sync.standing(bookId);
    const record = await onceStored((stored: (r: ProgressRecord) => void) => sync.resolve(bookId, place, { asked: { returns }, mark: finished, over }, stored));
    await ctx.local.del(heldKey(bookId)); // else pages turned without a connection would bring it back
    const { opened } = controller;
    if (controller.currentBookId === bookId && opened) {
      const isThere = await controller.openHere(opened.book, opened.entry, record).catch(() => false);
      // It is stored. A player that stayed at the old place would go on there, so it loads the book anew.
      if (!isThere && controller.currentBookId === bookId && !controller.isAt(record)) await controller.open(opened.book, opened.entry).catch(() => {});
    }
    void ctx.requestFlush();
  };

  /** One reset or Undo at a time: a second tap must not take the first one's result for the place to come back to. */
  let resets: Promise<unknown> = Promise.resolve();
  const inTurn = (run: () => Promise<void>): Promise<void> => {
    const turn = resets.then(run);
    resets = turn.catch(() => {});
    return turn;
  };

  /** Plan 9: the statistics begin a round of their own with a reset. Resolves to the round before; never rejects. */
  const beginRound = async (bookId: string, round: number | null): Promise<number | null> => {
    try {
      const before = roundOf(await ctx.stats.store.marks(), bookId) || null;
      await ctx.stats.store.mark(bookId, { round });
      void ctx.stats.sync();
      return before;
    } catch (err) {
      console.warn('bard statistics: could not store the reset', err);
      return null;
    }
  };
  let roundBefore: number | null = null;

  /** Begun anew, a book counts. Resolves to whether it was only tried; what can't be stored is no reason to stop. */
  const endTrial = async (bookId: string): Promise<boolean> => {
    if (!get(triedBooks).has(bookId)) return false;
    await ctx.tried.change([bookId], false).catch((err: unknown) => console.warn('bard: could not store that a book counts again', err));
    void ctx.syncEdits();
    return true;
  };

  /** What Bard knows of the reading that ends now. */
  const readingBefore = async (bookId: string, until: number): Promise<PastReading> => {
    await atMost(3000, ctx.stats.settle()).catch(() => {}); // what was just heard belongs to it
    const { logs, marks } = await ctx.stats.store.all().catch(() => ({ logs: [], marks: NO_MARKS }));
    const { all, finished } = listsOf(logs);
    const record = get(progressByBook)[bookId];
    const entry = get(indexEntries)[bookId];
    const status = ctx.hardcover?.stateOf(get(ctx.hardcover.links)[bookId], undefined).shelf;
    return readingUntil(until, {
      since: roundOf(marks, bookId),
      list: all.filter((s) => s.book === bookId),
      finished: finished.filter((f) => f.book === bookId).map((f) => f.at),
      length: entry?.ebook ? (entry.ebook.textMs ?? 0) / UNIT_MS : (entry?.parts.reduce((sum, p) => sum + p.durationMs, 0) ?? 0) / 1000,
      listenedAt: record ? listenedAtOf(record) : NEVER_LISTENED,
      startedOn: status?.startedOn,
      finishedOn: status?.finishedOn,
    });
  };

  const scanLibraryFolder = async (id: string): Promise<void> => {
    if (get(folderScans)[id] !== undefined) return;
    const count = (done: number): void => folderScans.update((s) => ({ ...s, [id]: done }));
    count(0);
    try {
      await ctx.refreshLibrary(count);
    } catch {
      if (ctx.getRootIds().includes(id)) folderProblems.update((p) => ({ [id]: 'later', ...p }));
    } finally {
      folderScans.update(({ [id]: _, ...others }) => others);
    }
  };

  return {
    async markFinished(bookId, finished) {
      const book = get(library).books[bookId];
      if (book && isEbook(book)) {
        // Pages that were turned without a connection still wait to be stored: they are of a finished book now, or not.
        const held = await ctx.local.get<{ finished: boolean }>(heldKey(bookId));
        if (held) await ctx.local.set(heldKey(bookId), { ...held, finished });
      }
      if (ctx.handover) await ctx.handover.ready();
      if (get(controllerState)?.bookId === bookId) {
        await ctx.controller.markFinished(finished);
      } else {
        await ctx.sync.setFinished(bookId, finished, book?.parts[0]?.fileId ?? '');
      }
      void ctx.requestFlush();
    },

    resetProgress: (bookId) =>
      inTurn(async () => {
        const before = await stopAndFind(bookId);
        if (!before) return;
        await goTo(bookId, { partFileId: '', partOffsetMs: 0, bookPositionMs: 0 }, false, true);
        const tried = await endTrial(bookId);
        // From the start there is nothing to come back to, and an Undo that is still offered stays.
        if (!before.finished && before.place.bookPositionMs <= 0) return;
        roundBefore = await beginRound(bookId, Date.now());
        justHidden.set(null); // the bar tells of what was done last
        resetDone.set({ bookId, title: get(library).books[bookId]?.title ?? 'The book', ...before, ...(tried ? { tried } : {}) });
      }),

    readAgain: (bookId) =>
      inTurn(async () => {
        const before = await stopAndFind(bookId);
        if (!before?.finished) return;
        const until = Date.now();
        const one = await readingBefore(bookId, until);
        await ctx.readings.change((all, now) => addReading(all, bookId, one, now));
        try {
          await goTo(bookId, { partFileId: '', partOffsetMs: 0, bookPositionMs: 0 }, false, true);
        } catch (err) {
          await ctx.readings.change((all, now) => dropReading(all, bookId, until, now)).catch(() => {});
          throw err;
        }
        await endTrial(bookId);
        void ctx.readings.sync();
        roundBefore = await beginRound(bookId, until);
        justHidden.set(null);
        resetDone.set({ bookId, title: get(library).books[bookId]?.title ?? 'The book', ...before, again: until });
      }),

    async deleteStatistics(bookId) {
      await (bookId === null ? ctx.stats.store.deleteAll() : ctx.stats.store.mark(bookId, { deleted: true }));
      void ctx.stats.sync();
      await ctx.readings.change((all, now) => forgetReadings(all, bookId === null ? null : [bookId], now));
      void ctx.readings.sync();
    },

    undoReset: () =>
      inTurn(async () => {
        const done = get(resetDone);
        if (!done) return;
        const now = await stopAndFind(done.bookId);
        // Begun again meanwhile, here or on another device: that place is newer, and stays.
        // One that is read again was opened with the same tap: it may have begun.
        if (done.again !== undefined || (now && !now.finished && now.place.bookPositionMs <= 0)) {
          // First, or it would count as started for a moment, and be sent to Hardcover.
          if (done.tried) await ctx.tried.change([done.bookId], true);
          await goTo(done.bookId, done.place, done.finished);
          if (done.again !== undefined) {
            await ctx.readings.change((all, at) => dropReading(all, done.bookId, done.again!, at));
            void ctx.readings.sync();
          }
          await beginRound(done.bookId, roundBefore);
        }
        resetDone.update((shown) => (shown === done ? null : shown));
      }),

    chooseConflict: (choice) => ctx.controller.chooseEntry(choice),

    undoMove: () => ctx.controller.undoMove(),

    dismissMove: () => ctx.controller.dismissMove(),

    loadBookmarks: (bookId) => ctx.sync.loadBookmarks(bookId).then((l) => l.filter((b) => !b.deleted)),

    // Only looked at: what a book's own list stores and sends stays with `loadBookmarks`.
    async everyBookmark({ alsoDrive = false } = {}) {
      if (alsoDrive && ctx.auth.state() === 'signed-in') await readMarksInDrive();
      const here = (await ctx.local.keys(MARKS)).filter((key) => key.startsWith(MARKS)).map(bookOf);
      const out: BookMark[] = [];
      for (const bookId of new Set([...here, ...[...marksInDrive.keys()].map(bookOf)])) {
        const local = (await ctx.local.get<Bookmark[]>(`${MARKS}${bookId}`)) ?? [];
        for (const mark of mergeBookmarks(marksInDrive.get(`${MARKS}${bookId}.json`)?.marks ?? [], local)) if (!mark.deleted) out.push({ bookId, mark });
      }
      return out;
    },

    addBookmark: (bookId, atMs, note) => {
      // Plan 1.6.1: with the file and the time in it, which other lengths don't
      // move. Taken now: the list may come late, and the book plays on.
      const place = ctx.controller.currentBookId === bookId ? ctx.controller.placeAt(atMs) : { bookPositionMs: atMs };
      return editBookmarks(bookId, (list) => {
        const bm: Bookmark = {
          id: newMarkId(),
          ...place,
          createdAt: new Date().toISOString(),
        };
        if (note?.trim()) bm.note = note.trim();
        return [...list, bm];
      });
    },

    editBookmark: (bookId, id, note) => changeMark(bookId, id, { note: note.trim() || undefined }),

    deleteBookmark: (bookId, id) => changeMark(bookId, id, { deleted: true }),

    addPageMark: (bookId, { partFileId, partOffsetMs, bookPositionMs }, name, pinned = false) =>
      editBookmarks(bookId, (list) => [
        ...list,
        { id: newMarkId(), bookPositionMs, partFileId, partOffsetMs, name, ...(pinned ? { pinned } : {}), createdAt: new Date().toISOString() },
      ]),

    editPageMark: (bookId, id, change) => changeMark(bookId, id, change),

    async forget(bookId) {
      const back = (await ctx.handover?.allBack()) ?? true; // or what it has would come back later
      try {
        await ctx.sync.forget(bookId);
        await ctx.local.del(heldKey(bookId)); // else pages turned without a connection would bring it back
      } catch (err) {
        if (!back || (ctx.handover && !(await ctx.handover.owns()))) throw new PlaceAwayError();
        throw err;
      }
      progressByBook.update((m) => {
        const next = { ...m };
        delete next[bookId];
        return next;
      });
    },

    signOut: () => (signingOut ??= signOut().finally(() => (signingOut = null))),

    async clearCache() {
      // In line with the refreshes: one that runs would put its trees back. First, as it may have to wait for Drive.
      await ctx.scanner.clear();
      ctx.books.clearLooks(); // or a save still to come would put them back
      for (const key of CACHE_KEYS) await ctx.local.del(key);
      for (const prefix of CACHE_PREFIXES) {
        for (const key of await ctx.local.keys(prefix)) {
          if (key.startsWith(prefix)) await ctx.local.del(key);
        }
      }
      ctx.inside?.leave();
      await dropUnpinned(ctx.local);
      try {
        await ctx.refreshLibrary();
      } catch {
        // Offline: the library rebuilds on the next refresh.
      }
    },

    async saveOverrides(mutate) {
      await saveOverridesRemote(ctx.remote, mutate);
    },

    scanLibraryFolder,

    async addLibraryFolder(requested, { name, onChosen } = {}) {
      const id = requested === 'root' ? (await ctx.drive.getFile('root')).id : requested; // A4, as in `setRootId`
      if (ctx.getRootIds().includes(id)) return false;
      const stored = ctx.setRootIds([...ctx.getRootIds(), id], name ? { [id]: name } : {});
      const scan = scanLibraryFolder(id);
      onChosen?.();
      await scan;
      await stored;
      return true;
    },

    async removeLibraryFolder(id) {
      const rest = ctx.getRootIds().filter((other) => other !== id);
      if (rest.length === ctx.getRootIds().length) return;
      if (rest.length === 0) throw new Error('The only library folder cannot be removed');
      const stored = ctx.setRootIds(rest);
      folderProblems.update(({ [id]: _, ...others }) => others);
      // From what is kept here, so that it needs no connection. The next refresh drops the folder's tree.
      if (!(await ctx.loadCachedLibrary({ localOnly: true }))) await ctx.buildFromTrees([], { localOnly: true });
      const open = ctx.controller.currentBookId;
      if (open !== null && !get(library).books[open]) await ctx.controller.pausePlaying().catch(() => {});
      await stored;
    },

    async renameDevice(name) {
      const next = await setDeviceName(ctx.local, name);
      // The sync engine holds this same object, so its next save is stamped with the new name.
      ctx.device.name = next.name;
      return next;
    },

    async bookForEdit(bookId) {
      const { books, edits, index } = ctx;
      const book = books.rawBook(bookId);
      let found: IndexEntry | undefined;
      const look = async (): Promise<void> => {
        if (!book) return;
        found = await index.ensure(book);
        found = await index.ensureRead(book);
      };
      await atMost(EDIT_LOOK_MS, look().catch(() => {}));
      if (found) books.addEntry(found);
      books.showTitlesNow(); // or a title still to come would look like an edit
      // What shows, as chapter names are saved by its keys. But the "Part N" of
      // a guess will be replaced, and a name given to one would go with it. An
      // open book still shows its guess when the files have been read.
      const shows = books.rawEntry(bookId);
      const bare = shows && needsReading(shows) && found ? found : shows;
      const entry = bare && books.named(bare);
      const provisional = !!entry && needsReading(entry);
      const raw = books.unedited(); // now: it may have changed meanwhile
      if (!raw?.books[bookId]) throw new Error(`${bookId} is not in the library`);
      return bookForEdit(bookId, { raw, shown: get(library), entry, edits: editsOfBook(edits.all(), bookId), audioEdits: edits.all()[audioCoverId(bookId)], provisional });
    },

    originalCover: (bookId) => ctx.books.originalCover(bookId),

    findCovers: (query, signal) => findCovers(query, webFetch, signal),

    fetchCover: (c, signal) => fetchCover(c, c.imageUrl.includes('.hardcover.app/') ? (ctx.nativePicture ?? webFetch) : webFetch, signal),

    canMerge(seriesId, bookId) {
      const raw = ctx.books.rawLibrary();
      if (!raw?.series[seriesId]) return false;
      return bookId === undefined || raw.books[bookId]?.seriesId === seriesId;
    },

    async saveBookEdit(bookId, change, cover) {
      const { book, details } = splitChange(change);
      await ctx.edits.change(bookId, book, cover);
      if (details) await ctx.edits.change(detailsId(bookId), details);
      void ctx.syncEdits();
    },

    async saveAudioCover(bookId, cover) {
      await ctx.edits.change(audioCoverId(bookId), cover ? {} : { cover: null }, cover ?? undefined);
      void ctx.syncEdits();
    },

    async saveBackground(bookId, side, picture) {
      await ctx.edits.change(backgroundId(bookId, side), picture ? {} : { cover: null }, picture ?? undefined);
      void ctx.syncEdits();
    },

    background: (name) => ctx.edits.cover(name),

    async setUpNext(bookIds, on) {
      const shown = new Set(get(upNextBooks).map((b) => b.id));
      await ctx.upNext.change((all, now) => (on ? addUpNext(all, bookIds.filter((id) => !shown.has(id)), now) : dropUpNext(all, bookIds, now)));
      void ctx.upNext.sync();
    },

    async moveUpNext(bookId, to) {
      const shown = get(upNextBooks).map((b) => b.id);
      await ctx.upNext.change((all, now) => moveUpNext(all, shown, bookId, to, now));
      void ctx.upNext.sync();
    },

    setEffects: (bookId, effects) => ctx.sound.choose(bookId, effects),

    async setEdges(bookId, edges) {
      const id = edgesIdOf(get(library), bookId);
      if (id === null) return;
      await ctx.edges.change(id, edges);
      void ctx.syncEdits();
    },

    setSpeed(rate) {
      const { currentBookId: bookId } = ctx.controller;
      const was = get(controllerState)?.speed ?? 1;
      ctx.controller.setSpeed(rate);
      if (bookId !== null) ctx.sound.chooseSpeed(bookId, rate, was);
    },

    async setTried(bookId, tried) {
      await ctx.tried.change([bookId], tried);
      const record = get(progressByBook)[bookId];
      if (!tried && record) ctx.hardcover?.moved(record);
      void ctx.syncEdits();
    },

    async setHidden(bookIds, hidden) {
      const title = get(library).books[bookIds[0] ?? '']?.title ?? 'This book';
      await ctx.hidden.change(bookIds, hidden);
      justHidden.set(hidden && bookIds.length > 0 ? { ids: bookIds, what: bookIds.length === 1 ? `“${title}” is` : `${bookIds.length} books are` } : null);
      void ctx.syncEdits();
      const open = ctx.controller.currentBookId;
      if (hidden && open !== null && bookIds.includes(open)) await ctx.controller.pausePlaying().catch(() => {});
    },
  };
}
