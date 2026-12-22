/**
 * Plan 1.2 Task 4: the app-service API. UI components call these instead of
 * reaching into sync, the controller or the store directly, so each user
 * action has one tested path.
 */
import { setDeviceName, type DeviceIdentity } from './device';
import { get } from 'svelte/store';
import type { EditChange } from '../core/library/edits';
import type { IndexEntry } from '../core/library/index';
import type { CoverImage } from '../core/sync/editStore';
import type { Bookmark } from '../core/sync/records';
import { saveOverrides as saveOverridesRemote } from '../core/sync/settingsStore';
import type { Overrides } from '../core/types';
import { TOKEN_KEY, TREE_KEY } from '../core/library/scan';
import { COVER_KEY_PREFIX } from '../core/library/covers';
import { bookForEdit, type BookForEdit } from './bookForEdit';
import { OVERRIDES_KEY } from './settingsSync';
import {
  controllerState,
  library,
  openResult,
  progressByBook,
  type AppContext,
  type ConflictEntry,
} from '../ui/stores/app';

export { ForgetOfflineError } from '../core/sync/syncEngine';
export type { BookForEdit };

/** How long the edit sheet waits for Drive, like the other reads that decide something. */
const EDIT_LOOK_MS = 15_000;

/** Resolves with `p`, or after `ms` without it. */
function atMost(ms: number, p: Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    p.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Keys `clearCache` removes: rebuildable library data only (M9). */
const CACHE_KEYS = ['library-index', TREE_KEY, TOKEN_KEY, OVERRIDES_KEY];
const CACHE_PREFIXES = [COVER_KEY_PREFIX, 'progressview/'];

export interface AppServices {
  markFinished(bookId: string, finished: boolean): Promise<void>;
  /** Resolves the open conflict with the chosen entry, then plays from it. */
  chooseConflict(choice: ConflictEntry): Promise<void>;
  /** Plan 1.5 Task 3: back to the position before Bard's last automatic move. */
  undoMove(): Promise<void>;
  /** Closes the "Moved to …" bar and keeps the position. */
  dismissMove(): void;
  loadBookmarks(bookId: string): Promise<Bookmark[]>;
  addBookmark(bookId: string, atMs: number, note?: string): Promise<Bookmark[]>;
  editBookmark(bookId: string, id: string, note: string): Promise<Bookmark[]>;
  deleteBookmark(bookId: string, id: string): Promise<Bookmark[]>;
  /** Throws `ForgetOfflineError` when Drive can't be reached. */
  forget(bookId: string): Promise<void>;
  clearCache(): Promise<void>;
  saveOverrides(mutate: (o: Overrides) => void): Promise<void>;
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
}

export function createServices(ctx: AppContext): AppServices {
  const editBookmarks = async (bookId: string, edit: (list: Bookmark[]) => Bookmark[]) => {
    const list = edit(await ctx.sync.loadBookmarks(bookId));
    await ctx.sync.saveBookmarks(bookId, list);
    void ctx.requestFlush();
    return list.filter((b) => !b.deleted);
  };

  return {
    async markFinished(bookId, finished) {
      if (get(controllerState)?.bookId === bookId) {
        await ctx.controller.markFinished(finished);
      } else {
        const book = get(library).books[bookId];
        await ctx.sync.setFinished(bookId, finished, book?.parts[0]?.fileId ?? '');
      }
      void ctx.requestFlush();
    },

    async chooseConflict(choice) {
      const r = get(openResult);
      if (r?.kind !== 'conflict') return;
      // Final review: the choice belongs to this open; a book opened while
      // the resolve waits behind a flush must not take this position.
      const token = ctx.controller.decisionToken();
      if (!token || token.bookId !== r.record.bookId) return;
      const record = await ctx.sync.resolve(r.record.bookId, {
        bookPositionMs: choice.bookPositionMs,
        partFileId: choice.partFileId,
        partOffsetMs: choice.partOffsetMs,
      });
      await ctx.controller.choose({ ...r.record, ...choice, updatedAt: choice.listenedAt, record }, token);
    },

    undoMove: () => ctx.controller.undoMove(),

    dismissMove: () => ctx.controller.dismissMove(),

    loadBookmarks: (bookId) => ctx.sync.loadBookmarks(bookId).then((l) => l.filter((b) => !b.deleted)),

    addBookmark: (bookId, atMs, note) =>
      editBookmarks(bookId, (list) => {
        const bm: Bookmark = {
          id: `bm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          // Plan 1.6.1: with the file and the time in it, which other lengths don't move.
          ...(ctx.controller.currentBookId === bookId ? ctx.controller.placeAt(atMs) : { bookPositionMs: atMs }),
          createdAt: new Date().toISOString(),
        };
        if (note?.trim()) bm.note = note.trim();
        return [...list, bm];
      }),

    editBookmark: (bookId, id, note) =>
      editBookmarks(bookId, (list) =>
        list.map((b) => (b.id === id ? { ...b, note: note.trim() || undefined } : b)),
      ),

    deleteBookmark: (bookId, id) =>
      editBookmarks(bookId, (list) => list.map((b) => (b.id === id ? { ...b, deleted: true } : b))),

    async forget(bookId) {
      await ctx.sync.forget(bookId);
      progressByBook.update((m) => {
        const next = { ...m };
        delete next[bookId];
        return next;
      });
    },

    async clearCache() {
      for (const key of CACHE_KEYS) await ctx.local.del(key);
      for (const prefix of CACHE_PREFIXES) {
        for (const key of await ctx.local.keys(prefix)) {
          if (key.startsWith(prefix)) await ctx.local.del(key);
        }
      }
      try {
        await ctx.refreshLibrary();
      } catch {
        // Offline: the library rebuilds on the next refresh.
      }
    },

    async saveOverrides(mutate) {
      await saveOverridesRemote(ctx.remote, mutate);
    },

    async renameDevice(name) {
      const next = await setDeviceName(ctx.local, name);
      // The sync engine holds this same object, so its next save is stamped with the new name.
      ctx.device.name = next.name;
      return next;
    },

    async bookForEdit(bookId) {
      const { books, edits, index, sync } = ctx;
      const book = books.rawBook(bookId);
      // A position is on the timeline of the entry the book was opened with, so
      // a guess is read again only while there is none. Ask `inUse` last: it
      // must still hold when the entry is replaced.
      const hasProgress = async () => !!get(progressByBook)[bookId] || (await sync.hasProgress(bookId));
      const inUse = () => books.inUse(bookId) || get(controllerState)?.bookId === bookId;
      let found: IndexEntry | undefined;
      let late = false;
      let keepGuess = false;
      const look = async (): Promise<void> => {
        if (!book) return;
        found = await index.ensure(book);
        if (late || !found.unread || (await hasProgress()) || inUse()) return;
        const read = await index.reread(book);
        if (!read) return;
        // Another device may listen by this guess, and its place not be loaded here.
        keepGuess = await sync.hasProgressInDrive(bookId).catch(() => true);
        if (!keepGuess && !(await hasProgress()) && !late && !inUse()) index.replaceUnread(read);
        found = index.entry(book) ?? found;
      };
      await atMost(EDIT_LOOK_MS, look().catch(() => {}));
      late = true;
      if (found) books.addEntry(found);
      // What shows, as chapter names are saved by its keys: an open book keeps
      // the entry it was opened with.
      const entry = books.rawEntry(bookId);
      const provisional = !!entry?.unread && !keepGuess && !(await hasProgress()) && !inUse();
      const raw = books.rawLibrary(); // now: it may have changed meanwhile
      if (!raw?.books[bookId]) throw new Error(`${bookId} is not in the library`);
      return bookForEdit(bookId, { raw, shown: get(library), entry, edits: edits.all()[bookId], provisional });
    },

    originalCover: (bookId) => ctx.books.originalCover(bookId),

    canMerge(seriesId, bookId) {
      const raw = ctx.books.rawLibrary();
      if (!raw?.series[seriesId]) return false;
      return bookId === undefined || raw.books[bookId]?.seriesId === seriesId;
    },

    async saveBookEdit(bookId, change, cover) {
      await ctx.edits.change(bookId, change, cover);
      void ctx.syncEdits();
    },
  };
}
