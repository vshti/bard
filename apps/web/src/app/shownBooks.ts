/**
 * Plan 1.6 Task 3: what the app shows of the books. The scanned library, the
 * index entries and the last known titles are kept here as they are ("raw");
 * the stores get them with the edits laid over. Nothing else writes `library`,
 * `indexEntries`, `coverUrls`, `coverLooks` or `knownTitles`, so no raw name reaches a
 * screen. The other way round, whatever goes to `LibraryIndex` must be a
 * `rawBook`: the screens hand back edited ones.
 *
 * Every write lays the edits as they are at that moment over the raw data as
 * it is at that moment, so it doesn't matter which of the two changed last.
 */
import { get } from 'svelte/store';
import type { CoverCache } from '../core/library/covers';
import { applyToEntry, applyToLibrary, audioCoverId, coverOwner, editedCover, editsOfBook, type BookEdits } from '../core/library/edits';
import { hasOwnNames, partsKeyOf, type IndexEntry } from '../core/library/index';
import { joinPairs, readyPairs, soundKeyOf, type AllPairs } from '../core/pairing/pairs';
import { withFound, type AllFound } from '../core/library/foundChapters';
import type { EditStore } from '../core/sync/editStore';
import { isEbook, type Book, type Library } from '../core/types';
import type { KeyValueStore } from '../platform/types';
import type { CoverLook } from '../ui/coverLook';
import { coverUrls, indexEntries, knownTitles, library, pairedBooks, replaceDisposer } from '../ui/stores/app';
import { createKeptLooks } from './keptLooks';
import type { KnownTitle } from './progressView';

/** How long an edited cover may take before the original shows in the meantime: longer than one kept on the device needs. */
const MEANWHILE_MS = 150;

/** Titles that ebooks turn out to have within this time show together: each time, the library is sorted anew. */
const TITLES_TOGETHER_MS = 2_000;

/** Entries that come one after another, as in a first read, show together each time: every tile and count is told of a change. */
const ENTRIES_TOGETHER_MS = 500;

/** So many covers kept on the device are read at a time, and show together. */
const KEPT_AT_ONCE = 16;

/** The entry of a book that hasn't been read: its names, and nothing to play. */
export function bareEntry(bookId: string, title: string, author?: string): IndexEntry {
  return { bookId, partsKey: '', meta: { title, ...(author ? { author } : {}) }, parts: [], chapters: [] };
}

export type ShownBooks = ReturnType<typeof createShownBooks>;

export function createShownBooks(deps: {
  edits: EditStore;
  covers: CoverCache;
  local: KeyValueStore;
  /** The shape and the edge colours of an image; null when they can't be told. */
  look: (image: Blob) => Promise<CoverLook | null>;
  /** The same image in the middle of a square one; null when it is square. Without it the cover goes as it is. */
  square?: (image: Blob) => Promise<Blob | null>;
  /** Resolves when nothing more important than the covers is under way. */
  ready: () => Promise<void>;
  /** The chapters that were found in books without any. */
  found?: () => AllFound;
  /** A cover came or went, other than those this device had all along. */
  onCover: (bookId: string) => void;
  /** The ebooks with an audiobook for their voice. */
  pairs?: () => AllPairs;
}) {
  const { edits, covers, ready } = deps;
  const looks = createKeptLooks(deps);
  let rawLibrary: Library | null = null;
  let rawEntries: Record<string, IndexEntry> = {};
  let rawTitles: Record<string, KnownTitle> = {};
  let openBookId: string | null = null;
  /** What came for the open book meanwhile: it shows once another book is opened. */
  let waiting: IndexEntry | null = null;
  /** Set while titles of ebooks have come that don't show yet. */
  let titlesTimer: ReturnType<typeof setTimeout> | undefined;
  /** The books whose new entry doesn't show yet. */
  const unshown = new Set<string>();
  let entriesTimer: ReturnType<typeof setTimeout> | undefined;
  replaceDisposer('books-together', () => {
    clearTimeout(titlesTimer);
    clearTimeout(entriesTimer);
  });

  /** Which cover `coverUrls` has: an edited one's file name, or '' for the original. */
  const coverShown = new Map<string, string>();
  /** The image that shows. */
  const coverImage = new Map<string, Blob>();
  /** The cover being loaded; only the last one asked for may show. */
  const coverLoading = new Map<string, { wanted: string; done: Promise<void> }>();

  const editsOf = (bookId: string): BookEdits | undefined => editsOfBook(edits.all(), bookId);
  const wantedCover = (bookId: string): string => editedCover(editsOf(bookId));

  /** Plan 4.3: what an ebook has to play, once this device knows it. Not in its index entry, which all devices share. */
  const narrations = new Map<string, Pick<IndexEntry, 'parts' | 'chapters'>>();

  /** As one book with the audiobook that is its voice. */
  function withVoice(found: IndexEntry): IndexEntry {
    const audioId = found.ebook && paired.get(found.bookId);
    if (!audioId) return found;
    const voice = rawEntries[audioId];
    const its = editsOf(audioId);
    const narrator = (voice && its ? applyToEntry(voice, its) : voice)?.meta.narrator;
    const narrationMs = voice?.parts.reduce((sum, p) => sum + p.durationMs, 0);
    return {
      ...found,
      meta: { ...found.meta, ...(narrator && !found.meta.narrator ? { narrator } : {}) },
      ebook: { ...found.ebook!, narrated: true, ...(narrationMs ? { narrationMs } : {}) },
    };
  }

  /** With the chapters that were found in it, if it has none of its own. */
  const named = (raw: IndexEntry): IndexEntry => withFound(raw, deps.found?.().books[raw.bookId]);

  function withEdits(found: IndexEntry, e: BookEdits | undefined): IndexEntry {
    const narration = found.ebook && narrations.get(found.bookId);
    const voiced = withVoice(found);
    const raw = named(narration ? { ...voiced, ...narration } : voiced);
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

  /** By ebook: the audiobook that is its voice. */
  let paired: ReadonlyMap<string, string> = new Map();
  const soundKey = (bookId: string): string => {
    const book = rawLibrary?.books[bookId];
    return book ? soundKeyOf(partsKeyOf(book)) : '';
  };
  function pairUp(): void {
    // One with a voice of its own needs none.
    const ready = [...readyPairs(deps.pairs?.() ?? { schemaVersion: 1, books: {} }, rawLibrary, soundKey)].filter(([id]) => !rawEntries[id]?.ebook?.narrated);
    if (ready.length === paired.size && ready.every(([ebook, audio]) => paired.get(ebook) === audio)) return;
    paired = new Map(ready);
    pairedBooks.set(paired);
  }

  function noneUnshown(): void {
    clearTimeout(entriesTimer);
    entriesTimer = undefined;
    unshown.clear();
  }

  function showUnshown(): void {
    const found = [...unshown].map((id) => [id, withEdits(rawEntries[id]!, editsOf(id))] as const);
    noneUnshown();
    indexEntries.update((m) => ({ ...m, ...Object.fromEntries(found) }));
  }

  /** After `library`: entries take their series' title from there. */
  function showEntries(): void {
    noneUnshown();
    const all = edits.all();
    indexEntries.set(Object.fromEntries(Object.entries(rawEntries).map(([id, raw]) => [id, withEdits(raw, editsOfBook(all, id))])));
  }

  function showTitles(): void {
    const titles = { ...rawTitles };
    for (const [id, e] of Object.entries(edits.all())) {
      const { title, author } = applyToEntry(bareEntry(id, titles[id]?.title ?? '', titles[id]?.author), e).meta;
      if (title) titles[id] = { title, ...(author ? { author } : {}) };
    }
    knownTitles.set(titles);
  }

  /** Plan 4.1 Task 6: an audiobook goes by its file or folder, an ebook by the title in it, once that was read. */
  function titleOf(book: Book): string {
    const entry = isEbook(book) ? rawEntries[book.id] : undefined;
    return (entry && hasOwnNames(entry) && entry.meta.title) || book.title;
  }

  function unedited(): Library | null {
    if (!rawLibrary) return null;
    const books = Object.entries(rawLibrary.books).map(([id, book]) => [id, { ...book, title: titleOf(book) }]);
    return { ...rawLibrary, books: Object.fromEntries(books) };
  }

  function showLibrary(): void {
    clearTimeout(titlesTimer);
    titlesTimer = undefined;
    const lib = unedited();
    pairUp();
    if (lib) library.set(joinPairs(applyToLibrary(lib, edits.all()), paired));
    showEntries();
  }

  const dropGone = (lib: Library): void => looks.keepOnly((id) => lib.books[coverOwner(id)] !== undefined);

  async function originalCover(bookId: string): Promise<Blob | null> {
    const entry = rawEntries[bookId];
    return entry ? covers.getCover(entry).catch(() => null) : null;
  }

  function putCovers(covers: Array<{ bookId: string; from: string; image: Blob }>): void {
    const urls: Record<string, string> = {};
    const others: typeof covers = [];
    for (const cover of covers) {
      const { bookId, from, image } = cover;
      const now = coverImage.get(bookId);
      // The same one, read again: a new address would only make it blink.
      if (coverShown.get(bookId) === from && now?.size === image.size && now.type === image.type) continue;
      coverShown.set(bookId, from);
      coverImage.set(bookId, image);
      urls[bookId] = URL.createObjectURL(image);
      others.push(cover);
    }
    if (others.length === 0) return;
    looks.showing(others); // first: a cover whose look is kept shows with it
    coverUrls.update((m) => ({ ...m, ...urls }));
  }
  const putCover = (bookId: string, from: string, image: Blob): void => putCovers([{ bookId, from, image }]);

  /**
   * At the start, before Drive is asked: the covers this device keeps, also of books it has no entry of. One that
   * came or is on its way otherwise goes first. Never rejects.
   */
  async function showKeptCovers(): Promise<void> {
    const books = Object.keys(rawLibrary?.books ?? {});
    const ids = [...books, ...books.map(audioCoverId).filter((id) => wantedCover(id))];
    const originals = ids.filter((id) => !wantedCover(id));
    const read = looks.read().then(() => rawLibrary && dropGone(rawLibrary));
    const edited = read.then(() => Promise.all(ids.filter((id) => wantedCover(id)).map((id) => showCover(id))));
    const groups: string[][] = [];
    for (let i = 0; i < originals.length; i += KEPT_AT_ONCE) groups.push(originals.slice(i, i + KEPT_AT_ONCE));
    for (const group of groups) {
      await ready();
      const images = await Promise.all(group.map((id) => covers.kept(id).catch(() => null)));
      await read;
      putCovers(
        group.flatMap((bookId, i) => {
          const image = images[i];
          const isFree = !coverShown.has(bookId) && !coverLoading.has(bookId) && !wantedCover(bookId);
          return image && isFree ? [{ bookId, from: '', image }] : [];
        }),
      );
    }
    await edited;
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
      coverImage.delete(bookId);
      coverUrls.update(({ [bookId]: _, ...rest }) => rest);
    }
    if (!coverShown.has(bookId)) looks.drop(bookId);
    if (from || before || (image && before === undefined)) deps.onCover(coverOwner(bookId));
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

  let square: { of: Blob; url: Promise<string | null> } | null = null;
  /**
   * Plan 4.3 Task 8: a book's cover with its sides filled, for the lock screen. The last one is kept; null: it is square already, or can't be made.
   * Asked twice at once it is made once: the later one would take the address away that the earlier one gave.
   */
  function squareUrl(image: Blob): Promise<string | null> {
    if (square?.of === image) return square.url;
    void square?.url.then((url) => url && URL.revokeObjectURL(url));
    const made = deps.square?.(image).catch(() => null) ?? Promise.resolve(null);
    square = { of: image, url: made.then((blob) => (blob ? URL.createObjectURL(blob) : null)) };
    return square.url;
  }

  return {
    setLibrary(raw: Library): void {
      rawLibrary = raw;
      dropGone(raw);
      showLibrary();
    },
    /** All at once: one by one, each would be a change of the whole. The open book keeps the entry it was opened with, as below. */
    setEntries(raw: Record<string, IndexEntry>): void {
      const open = openBookId === null ? undefined : rawEntries[openBookId];
      rawEntries = { ...raw };
      if (open) {
        if (raw[open.bookId] && raw[open.bookId] !== open) waiting = raw[open.bookId]!;
        rawEntries[open.bookId] = open;
      }
      if (Object.values(rawLibrary?.books ?? {}).some((book) => titleOf(book) !== book.title)) showLibrary();
      else showEntries();
    },
    /** `together`: it may wait a moment for others. */
    addEntry(raw: IndexEntry, { together = false } = {}): void {
      const { bookId } = raw;
      if (bookId === openBookId) {
        waiting = raw;
        return;
      }
      if (rawEntries[bookId] !== raw) {
        const book = rawLibrary?.books[bookId];
        const title = book && titleOf(book);
        rawEntries[bookId] = raw;
        unshown.add(bookId);
        if (book && titleOf(book) !== title) titlesTimer ??= setTimeout(showLibrary, TITLES_TOGETHER_MS);
      }
      if (!unshown.has(bookId)) return;
      if (together) entriesTimer ??= setTimeout(showUnshown, ENTRIES_TOGETHER_MS);
      else showUnshown();
    },
    /**
     * The player opens this book, with this entry. Until a book is opened
     * again it stays: the chapters on screen must fit the player's timeline.
     */
    opened(raw: IndexEntry): void {
      openBookId = null;
      if (waiting && waiting.bookId !== raw.bookId) this.addEntry(waiting);
      waiting = null;
      this.addEntry(raw);
      openBookId = raw.bookId;
    },
    /** Plan 4.3: the sound of an ebook, for the player and its screens; null when its book has changed. */
    setNarration(bookId: string, narration: Pick<IndexEntry, 'parts' | 'chapters'> | null): void {
      if (narration) narrations.set(bookId, narration);
      else if (!narrations.delete(bookId)) return;
      const raw = rawEntries[bookId];
      if (raw) indexEntries.update((m) => ({ ...m, [bookId]: withEdits(raw, editsOf(bookId)) }));
    },
    /** The list of pairs has changed. */
    pairsChanged(): void {
      if (rawLibrary) showLibrary();
    },
    /** The audiobook that is the voice of this ebook. */
    voiceOf: (ebookId: string): string | undefined => paired.get(ebookId),
    /** As its pair has it: another one when a file of the audiobook is another. */
    soundKey,
    /** A raw entry as it shows, with the edits laid over. */
    shown: (raw: IndexEntry): IndexEntry => withEdits(raw, editsOf(raw.bookId)),
    /** As it is without the edits, but with the chapters that were found. */
    named,
    /** Chapters were found, or taken away. */
    foundChanged: showEntries,
    setTitles(raw: Record<string, KnownTitle>): void {
      rawTitles = raw;
      showTitles();
    },
    /** The edits of these books changed. */
    editsChanged(bookIds: string[]): void {
      showLibrary();
      showTitles();
      for (const id of bookIds) if (rawLibrary?.books[coverOwner(id)]) void showCover(id);
    },

    /** Shows the titles of ebooks that still wait to show together. */
    showTitlesNow(): void {
      if (titlesTimer !== undefined) showLibrary();
    },

    rawLibrary: (): Library | null => rawLibrary,
    /** The library as it shows without the edits; its ebooks have the titles in them, unlike a `rawBook`. */
    unedited,
    rawBook: (bookId: string): Book | undefined => rawLibrary?.books[bookId],
    rawEntry: (bookId: string): IndexEntry | undefined => rawEntries[bookId],

    showCover,
    showKeptCovers,
    /** For Clear cache: the looks that show stay on screen. */
    clearLooks: looks.clear,
    /** The cover without the edit; null when there is none, or none to be had now. */
    originalCover,
    /** Asks again for the edited covers that couldn't be had. */
    retryCovers(): void {
      for (const id of Object.keys(edits.all())) {
        const wanted = wantedCover(id);
        if (wanted && rawLibrary?.books[coverOwner(id)] && coverShown.get(id) !== wanted) void showCover(id);
      }
    },
    /** For the lock screen. */
    async coverUrl(bookId: string): Promise<string | null> {
      const book = rawLibrary?.books[bookId];
      const audio = audioCoverId(bookId);
      const voice = paired.get(bookId);
      const id = book && isEbook(book) && wantedCover(audio) ? audio : (voice ?? bookId);
      if (wantedCover(id) || coverShown.get(id)) await showCover(id);
      if (id !== bookId && !get(coverUrls)[id]) await showCover(bookId); // not to be had now
      const url = get(coverUrls)[id] ?? get(coverUrls)[bookId] ?? (await covers.getCoverUrl(bookId));
      const image = coverImage.get(id) ?? coverImage.get(bookId);
      if (!book || !image) return url;
      return (await squareUrl(image)) ?? url;
    },
  };
}
