/**
 * Plan 1.6 Task 3: what the app shows of the books. The scanned library, the
 * index entries and the last known titles are kept here as they are ("raw");
 * the stores get them with the edits laid over. Nothing else writes `library`,
 * `indexEntries`, `coverUrls` or `knownTitles`, so no raw name reaches a
 * screen. The other way round, whatever goes to `LibraryIndex` must be a
 * `rawBook`: the screens hand back edited ones.
 *
 * Every write lays the edits as they are at that moment over the raw data as
 * it is at that moment, so it doesn't matter which of the two changed last.
 */
import { get } from 'svelte/store';
import type { CoverCache } from '../core/library/covers';
import { applyToEntry, applyToLibrary, type BookEdits } from '../core/library/edits';
import type { IndexEntry } from '../core/library/index';
import type { EditStore } from '../core/sync/editStore';
import type { Book, Library } from '../core/types';
import { coverUrls, indexEntries, knownTitles, library } from '../ui/stores/app';
import type { KnownTitle } from './progressView';

/** How long an edited cover may take before the original shows in the meantime: longer than one kept on the device needs. */
const MEANWHILE_MS = 150;

/** The entry of a book that hasn't been read: its names, and nothing to play. */
export function bareEntry(bookId: string, title: string, author?: string): IndexEntry {
  return { bookId, partsKey: '', meta: { title, ...(author ? { author } : {}) }, parts: [], chapters: [] };
}

/** The file name of the edited cover, or '' when the original counts. */
export function editedCover(edits: BookEdits | undefined): string {
  return edits?.cover && 'value' in edits.cover ? edits.cover.value : '';
}

export type ShownBooks = ReturnType<typeof createShownBooks>;

export function createShownBooks(deps: {
  edits: EditStore;
  covers: CoverCache;
  /** An edited cover came or went. */
  onEditedCover: (bookId: string) => void;
}) {
  const { edits, covers } = deps;
  let rawLibrary: Library | null = null;
  let rawEntries: Record<string, IndexEntry> = {};
  let rawTitles: Record<string, KnownTitle> = {};
  let openBookId: string | null = null;
  let openingId: string | null = null;

  /** Which cover `coverUrls` has: an edited one's file name, or '' for the original. */
  const coverShown = new Map<string, string>();
  /** The cover being loaded; only the last one asked for may show. */
  const coverLoading = new Map<string, { wanted: string; done: Promise<void> }>();

  const editsOf = (bookId: string): BookEdits | undefined => edits.all()[bookId];
  const wantedCover = (bookId: string): string => editedCover(editsOf(bookId));

  function withEdits(raw: IndexEntry, e: BookEdits | undefined): IndexEntry {
    if (!e) return raw;
    const entry = applyToEntry(raw, e, rawLibrary?.books[raw.bookId]?.title);
    if (e.series && 'value' in e.series && e.series.value) {
      // The edit holds the title from when it was made; the folder may have a new one.
      const lib = get(library);
      const series = lib.series[lib.books[raw.bookId]?.seriesId ?? ''];
      if (series) entry.meta.series = series.title;
    }
    return entry;
  }

  /** After `library`: entries take their series' title from there. */
  function showEntries(): void {
    const all = edits.all();
    indexEntries.set(Object.fromEntries(Object.entries(rawEntries).map(([id, raw]) => [id, withEdits(raw, all[id])])));
  }

  function showTitles(): void {
    const titles = { ...rawTitles };
    for (const [id, e] of Object.entries(edits.all())) {
      const { title, author } = applyToEntry(bareEntry(id, titles[id]?.title ?? '', titles[id]?.author), e).meta;
      if (title) titles[id] = { title, ...(author ? { author } : {}) };
    }
    knownTitles.set(titles);
  }

  function showLibrary(): void {
    if (rawLibrary) library.set(applyToLibrary(rawLibrary, edits.all()));
    showEntries();
  }

  async function originalCover(bookId: string): Promise<Blob | null> {
    const entry = rawEntries[bookId];
    return entry ? covers.getCover(entry).catch(() => null) : null;
  }

  function putCover(bookId: string, from: string, image: Blob): void {
    const url = URL.createObjectURL(image);
    coverShown.set(bookId, from);
    coverUrls.update((m) => ({ ...m, [bookId]: url }));
  }

  /** The original, if the edited cover `isLast` stands for is slow to come and nothing shows. */
  async function showMeanwhile(bookId: string, isLast: () => boolean): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, MEANWHILE_MS));
    const waits = (): boolean => isLast() && !coverShown.has(bookId);
    const image = waits() ? await originalCover(bookId) : null;
    if (image && waits()) putCover(bookId, '', image);
  }

  async function loadCover(bookId: string, wanted: string, isLast: () => boolean): Promise<void> {
    let from = wanted;
    let image = wanted ? await edits.cover(wanted) : null;
    if (!isLast()) return;
    if (!image) {
      // Not to be had now, or no edit: the original. `retryCovers` asks again.
      from = '';
      if (wanted && coverShown.get(bookId) === '') return;
      image = await originalCover(bookId);
      if (!isLast()) return;
    }
    const before = coverShown.get(bookId);
    if (image) {
      putCover(bookId, from, image);
    } else if (before) {
      // An edited cover that no longer counts. An original stays when it can't be read again.
      coverShown.delete(bookId);
      coverUrls.update(({ [bookId]: _, ...rest }) => rest);
    }
    if (from || before) deps.onEditedCover(bookId);
  }

  /** Shows the cover that counts now. `reload`: also when the original shows already. Never rejects. */
  function showCover(bookId: string, reload = false): Promise<void> {
    const wanted = wantedCover(bookId);
    const running = coverLoading.get(bookId);
    if (running?.wanted === wanted) {
      // The book may have been read since that load began, so there may be an original now.
      if (wanted) void showMeanwhile(bookId, () => coverLoading.get(bookId) === running);
      return running.done;
    }
    if (coverShown.get(bookId) === wanted && (wanted || !reload)) {
      coverLoading.delete(bookId); // what is still under way is for an older edit
      return Promise.resolve();
    }
    const load = { wanted, done: Promise.resolve() };
    coverLoading.set(bookId, load);
    const isLast = (): boolean => coverLoading.get(bookId) === load;
    if (wanted) void showMeanwhile(bookId, isLast);
    load.done = loadCover(bookId, wanted, isLast)
      .catch(() => {}) // the tile keeps what it has
      .then(() => {
        if (isLast()) coverLoading.delete(bookId);
      });
    return load.done;
  }

  return {
    setLibrary(raw: Library): void {
      rawLibrary = raw;
      showLibrary();
    },
    setEntries(raw: Record<string, IndexEntry>): void {
      rawEntries = { ...raw };
      showEntries();
    },
    addEntry(raw: IndexEntry): void {
      if (raw.bookId === openBookId) return;
      rawEntries[raw.bookId] = raw;
      const entry = withEdits(raw, editsOf(raw.bookId));
      indexEntries.update((m) => ({ ...m, [raw.bookId]: entry }));
    },
    /** This book is about to be opened, with the entry the index has now. */
    opening(bookId: string): void {
      openingId = bookId;
    },
    /**
     * The player opens this book, with this entry. Until a book is opened
     * again it stays: the chapters on screen must fit the player's timeline.
     */
    opened(raw: IndexEntry): void {
      openBookId = null;
      this.addEntry(raw);
      openBookId = raw.bookId;
    },
    /** Open or being opened, so its entry has to stay. */
    inUse: (bookId: string): boolean => bookId === openBookId || bookId === openingId,
    setTitles(raw: Record<string, KnownTitle>): void {
      rawTitles = raw;
      showTitles();
    },
    /** The edits of these books changed. */
    editsChanged(bookIds: string[]): void {
      showLibrary();
      showTitles();
      for (const id of bookIds) if (rawLibrary?.books[id]) void showCover(id);
    },

    rawLibrary: (): Library | null => rawLibrary,
    rawBook: (bookId: string): Book | undefined => rawLibrary?.books[bookId],
    rawEntry: (bookId: string): IndexEntry | undefined => rawEntries[bookId],

    showCover,
    /** The cover without the edit; null when there is none, or none to be had now. */
    originalCover,
    /** Asks again for the edited covers that couldn't be had. */
    retryCovers(): void {
      for (const id of Object.keys(edits.all())) {
        const wanted = wantedCover(id);
        if (wanted && rawLibrary?.books[id] && coverShown.get(id) !== wanted) void showCover(id);
      }
    },
    /** For the lock screen. */
    async coverUrl(bookId: string): Promise<string | null> {
      if (wantedCover(bookId) || coverShown.get(bookId)) await showCover(bookId);
      return get(coverUrls)[bookId] ?? covers.getCoverUrl(bookId);
    },
  };
}
