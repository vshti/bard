/**
 * Pure library-view helpers (plan 1.2 Task 0, split out of `ui/stores/app.ts`).
 *
 * They take an explicit `LibraryState` snapshot so they are unit-testable
 * without DOM or stores (A15).
 */
import { isEbook, type Book, type EpubFile, type Library, type Series } from '../core/types';
import { naturalCompare } from '../core/library/naturalSort';
import type { IndexEntry } from '../core/library/index';
import type { Place } from '../core/sync/place';
import type { Bookmark, ProgressRecord } from '../core/sync/records';
import type { AudioFile } from '../core/reading/narration';
import { chapterFileId } from '../core/reading/units';
import type { PlaySource } from '../platform/types';
import { isReset, placeMs } from './stores/place';

/** `h:mm:ss`, omitting the hour when zero: 20 s → "0:20", 75 s → "1:15". */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Decimal byte sizes with the trailing ".0" stripped: 800 MB, 1.5 MB. */
export function formatBytes(bytes: number): string {
  const units: Array<[number, string]> = [
    [1_000_000_000, 'GB'],
    [1_000_000, 'MB'],
    [1_000, 'KB'],
  ];
  for (const [threshold, unit] of units) {
    if (bytes >= threshold) {
      const text = (Math.round((bytes / threshold) * 10) / 10).toFixed(1).replace(/\.0$/, '');
      return `${text} ${unit}`;
    }
  }
  return `${Math.round(bytes)} B`;
}

// ------------------------------------------------------------------ pure helpers (A15)

export interface LibraryState {
  library: Library;
  index: Record<string, IndexEntry>;
  progress: Record<string, ProgressRecord>;
  downloaded: Set<string>;
}

/** A series' own books: by series index (unnumbered last), then natural name. */
export function orderedSeriesBooks(lib: Library, seriesId: string): Book[] {
  const series = lib.series[seriesId];
  if (!series) return [];
  return series.bookIds
    .map((id) => lib.books[id])
    .filter((b): b is Book => b !== undefined)
    .sort((a, b) => {
      const ai = a.seriesIndex ?? Number.POSITIVE_INFINITY;
      const bi = b.seriesIndex ?? Number.POSITIVE_INFINITY;
      if (ai !== bi) return ai < bi ? -1 : 1;
      return naturalCompare(a.title, b.title);
    });
}

/** Plan 4.1 Task 6: the same without the ebooks, for what goes on listening. */
export function orderedSeriesAudiobooks(lib: Library, seriesId: string): Book[] {
  return orderedSeriesBooks(lib, seriesId).filter((b) => !isEbook(b));
}

/**
 * Plan 1.2 Task 10 (owner report, nested folders): every book beneath a
 * series, at any depth — its own books in order, then each child series'.
 * `seen` guards against a malformed cycle.
 */
export function allSeriesBooks(lib: Library, seriesId: string, seen: Set<string> = new Set()): Book[] {
  if (seen.has(seriesId)) return [];
  seen.add(seriesId);
  const series = lib.series[seriesId];
  if (!series) return [];
  const out = orderedSeriesBooks(lib, seriesId);
  for (const child of series.childSeriesIds) out.push(...allSeriesBooks(lib, child, seen));
  return out;
}

/** A series tile's numbers: books beneath it, child series, and the cover's book. */
export function seriesSummary(lib: Library, seriesId: string): { bookCount: number; childCount: number; coverBookId: string | undefined } {
  const books = allSeriesBooks(lib, seriesId);
  return {
    bookCount: books.length,
    childCount: lib.series[seriesId]?.childSeriesIds.filter((id) => lib.series[id]).length ?? 0,
    coverBookId: books[0]?.id,
  };
}

/** "N books", plus " · M series" when there are child series. */
export function seriesCountText(summary: { bookCount: number; childCount: number }): string {
  const books = `${summary.bookCount} ${summary.bookCount === 1 ? 'book' : 'books'}`;
  return summary.childCount > 0 ? `${books} · ${summary.childCount} series` : books;
}

export interface SeriesProgress {
  total: number;
  finished: number;
  /** The one to go on with: of those under way the one used last, else the first that isn't finished. Missing when all are. */
  current?: Book;
  /** Its number among them, from 1. */
  at: number;
  begun: boolean;
  /** 0 to 1, each book counting the same. */
  part: number;
  /** What is left to hear; null while a length isn't known, or when there is something to read. */
  leftMs: number | null;
}

/** The books of a series, each with its other kind: the audiobook and the ebook of one number in one folder are one book. */
function seriesPlaces(lib: Library, seriesId: string): Book[][] {
  const places: Book[][] = [];
  for (const book of allSeriesBooks(lib, seriesId)) {
    const same = book.seriesIndex === null ? undefined : places.find(([b, other]) => !other && b!.seriesId === book.seriesId && b!.seriesIndex === book.seriesIndex && isEbook(b!) !== isEbook(book));
    if (same) same.push(book);
    else places.push([book]);
  }
  return places;
}

/** Where the listener is in a series, with the series inside it. */
export function seriesProgress(state: Pick<LibraryState, 'library' | 'index' | 'progress'>, seriesId: string): SeriesProgress {
  const usedAt = (b: Book): number => {
    const rec = state.progress[b.id];
    return isBegun(rec) ? Date.parse(rec?.listenedAt ?? rec?.updatedAt ?? '') || 1 : 0;
  };
  const lastUsed = (books: Book[]): Book | undefined => books.filter((b) => usedAt(b) > 0).sort((a, b) => usedAt(b) - usedAt(a))[0];
  const places = seriesPlaces(state.library, seriesId);
  const isDone = (place: Book[]): boolean => place.some((b) => state.progress[b.id]?.finished);
  // Of a book in both kinds, the one that is used, else the one to hear.
  const open = places.filter((place) => !isDone(place)).map((place) => lastUsed(place) ?? place.find((b) => !isEbook(b)) ?? place[0]!);
  const current = lastUsed(open) ?? open[0];
  let part = places.length - open.length;
  let leftMs: number | null = 0;
  for (const book of open) {
    const rec = state.progress[book.id];
    const { ms, totalMs } = rec ? progressOf(state.index[book.id], rec) : { ms: 0, totalMs: bookTotalMs(state, book.id) };
    if (totalMs > 0) part += Math.min(1, Math.max(0, ms / totalMs));
    leftMs = leftMs === null || isEbook(book) || totalMs <= 0 ? null : leftMs + Math.max(0, totalMs - ms);
  }
  return {
    total: places.length,
    finished: places.length - open.length,
    current,
    at: current ? places.findIndex((place) => place.includes(current)) + 1 : places.length,
    begun: places.some((place) => place.some((b) => isBegun(state.progress[b.id]))),
    part: places.length > 0 ? part / places.length : 0,
    leftMs,
  };
}

/** "Book 2 of 3, 19h left", "4 books, not started" or "Finished, 2 books". */
export function seriesProgressText(p: SeriesProgress): string {
  const count = `${p.total} ${p.total === 1 ? 'book' : 'books'}`;
  if (p.total > 0 && !p.current) return `Finished, ${count}`;
  if (!p.begun) return `${count}, not started`;
  // Of many hours the minutes say nothing.
  const left = p.leftMs === null ? '' : p.leftMs >= 36_000_000 ? `, ${Math.round(p.leftMs / 3_600_000)}h left` : `, ${formatLeft(p.leftMs)}`;
  return `Book ${p.at} of ${p.total}${left}`;
}

/** Plan 4.1 Task 7: the books of a library folder by their kind: "42 audiobooks · 31 ebooks, 29 with narration". */
export function folderCounts(state: Pick<LibraryState, 'library' | 'index'>, bookIds: string[]): string {
  const ebooks = bookIds.filter((id) => state.library.books[id]?.epub);
  const audiobooks = bookIds.length - ebooks.length;
  const narrated = ebooks.filter((id) => state.index[id]?.ebook?.narrated).length;
  const kinds: string[] = [];
  if (audiobooks > 0) kinds.push(`${audiobooks} ${audiobooks === 1 ? 'audiobook' : 'audiobooks'}`);
  if (ebooks.length > 0) kinds.push(`${ebooks.length} ${ebooks.length === 1 ? 'ebook' : 'ebooks'}${narrated > 0 ? `, ${narrated} with narration` : ''}`);
  return kinds.join(' · ') || 'No books found';
}

/** Titles of a series and every series enclosing it, for search. */
function seriesTrail(lib: Library, seriesId: string | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let id = seriesId;
  while (id && !seen.has(id)) {
    seen.add(id);
    const s = lib.series[id];
    if (!s) break;
    out.push(s.title);
    id = s.parentSeriesId;
  }
  return out;
}

/** Searchable text for a book: title, author, its series and every series above it. */
function haystack(state: LibraryState, book: Book): string {
  const meta = state.index[book.id]?.meta;
  return [book.title, meta?.author, meta?.narrator, meta?.series, ...seriesTrail(state.library, book.seriesId)]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/** Total duration from the index, or 0 while unknown. An ebook's is its text, in the same measure as places in it. */
export function bookTotalMs(state: Pick<LibraryState, 'index'>, bookId: string): number {
  const entry = state.index[bookId];
  if (entry?.ebook) return entry.ebook.textMs ?? 0;
  return entry?.parts.reduce((sum, p) => sum + p.durationMs, 0) ?? 0;
}

/**
 * How far a place is into its book. Of an ebook by its text, also where it was heard: a record has that time, so it
 * can be told without the narration's own lengths.
 */
export function progressOf(entry: IndexEntry | undefined, place: Place): { ms: number; totalMs: number } {
  if (entry?.ebook) return { ms: place.bookPositionMs, totalMs: entry.ebook.textMs ?? 0 };
  return { ms: placeMs(place, entry?.parts), totalMs: entry?.parts.reduce((sum, p) => sum + p.durationMs, 0) ?? 0 };
}

/** "6h 10m", "45m", "<1m". */
export function formatLength(ms: number): string {
  const mins = Math.floor(Math.max(0, ms) / 60_000);
  if (mins < 1) return '<1m';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** "6h 10m left", "45m left", "<1m left". */
export function formatLeft(ms: number): string {
  return `${formatLength(ms)} left`;
}

/** Plan 4.1 Task 6: why an ebook can't be opened; empty when it can. That it is damaged is not said on a guess. */
export function ebookLockText(entry: IndexEntry | undefined): string {
  if (entry?.ebook?.locked === 'protected') return "Protected, can't be opened";
  return entry?.ebook?.locked === 'damaged' && !entry.unread ? "Damaged, can't be opened" : '';
}

/** Plan 4.2 Task 8: "42% read", or empty before the first page was turned or while the length is unknown. */
export function readText(state: Pick<LibraryState, 'index'>, rec: ProgressRecord | undefined): string {
  const total = rec ? bookTotalMs(state, rec.bookId) : 0;
  if (!rec || rec.bookPositionMs <= 0 || total <= 0) return '';
  return `${Math.min(99, Math.max(1, Math.floor((rec.bookPositionMs / total) * 100)))}% read`;
}

/**
 * Plan 1.2 Task 10 (M1): a book's caption — time left, "Not started" or
 * "Finished"; "Started" while the duration is still unknown. An ebook's says what it is.
 */
export function bookStatusText(state: Pick<LibraryState, 'index' | 'progress'>, book: Book): string {
  if (isEbook(book)) {
    const entry = state.index[book.id];
    const read = state.progress[book.id];
    const place = read?.finished ? 'Finished' : read && read.bookPositionMs > 0 ? readText(state, read) || 'Started' : '';
    return ebookLockText(entry) || place || (entry?.ebook?.narrated ? 'Ebook with narration' : 'Ebook');
  }
  const rec = state.progress[book.id];
  if (rec?.finished) return 'Finished';
  if (!rec || rec.bookPositionMs <= 0) return 'Not started';
  const total = bookTotalMs(state, book.id);
  return total > 0 ? formatLeft(total - placeMs(rec, state.index[book.id]?.parts)) : 'Started';
}

/**
 * Books that a search finds, all of them without one. Always a flat list in library order, at any depth (plan 1.2
 * Task 10), series books ordered by index then natural name.
 */
export function filterBooks(state: LibraryState, query: string): Book[] {
  const q = query.trim().toLowerCase();
  const out: Book[] = [];
  const seen = new Set<string>();
  const consider = (book: Book | undefined): void => {
    if (!book || seen.has(book.id)) return;
    seen.add(book.id);
    if (q && !haystack(state, book).includes(q)) return;
    out.push(book);
  };
  for (const item of state.library.top) {
    if (item.type === 'book') consider(state.library.books[item.id]);
    else for (const book of allSeriesBooks(state.library, item.id)) consider(book);
  }
  // Books not reachable from `top` still get a chance (defensive).
  for (const book of Object.values(state.library.books)) consider(book);
  return out;
}

/** Series matching a search: by their own title or any book beneath them that `counts`. Without such a book none shows. */
export function filterSeries(state: LibraryState, query: string, counts?: (book: Book) => boolean): string[] {
  const q = query.trim().toLowerCase();
  const isFound = (s: Series): boolean => {
    if (!counts && (!q || s.title.toLowerCase().includes(q))) return true;
    const books = allSeriesBooks(state.library, s.id).filter((b) => !counts || counts(b));
    if (!q || s.title.toLowerCase().includes(q)) return books.length > 0;
    return books.some((b) => haystack(state, b).includes(q));
  };
  return Object.values(state.library.series)
    .filter(isFound)
    .sort((a, b) => naturalCompare(a.title, b.title))
    .map((s) => s.id);
}

/**
 * What the search from anywhere offers: names that hold the words first. Without words, what was played last. `more`:
 * how many books there are in all when these are only some.
 */
export function quickSearch(state: LibraryState, query: string): { series: string[]; authors: Array<{ name: string; count: number }>; books: Book[]; more?: number } {
  const q = query.trim().toLowerCase();
  if (!q) {
    const played = Object.values(state.progress).filter((r) => isInUse(state, r) && !isReset(r));
    played.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    return { series: [], authors: [], books: played.slice(0, 6).map((r) => state.library.books[r.bookId]!) };
  }
  const byName = (name: string): number => {
    const at = name.toLowerCase().indexOf(q);
    return at === 0 ? 0 : at > 0 ? 1 : 2;
  };
  const books = filterBooks(state, q).sort((a, b) => byName(a.title) - byName(b.title));
  const written = new Map<string, { name: string; count: number }>();
  for (const id of Object.keys(state.library.books)) {
    const name = state.index[id]?.meta?.author?.trim();
    if (!name || byName(name) === 2) continue;
    const same = written.get(name.toLowerCase());
    if (same) same.count++;
    else written.set(name.toLowerCase(), { name, count: 1 });
  }
  return {
    // A series by its own name only: its books are listed below.
    series: filterSeries(state, q)
      .filter((id) => byName(state.library.series[id]!.title) < 2)
      .slice(0, 4),
    authors: [...written.values()].sort((a, b) => byName(a.name) - byName(b.name) || b.count - a.count).slice(0, 3),
    books: books.slice(0, MOST_BOOKS),
    ...(books.length > MOST_BOOKS ? { more: books.length } : {}),
  };
}
const MOST_BOOKS = 8;

export interface MarkHit {
  book: Book;
  mark: Bookmark;
  name: string;
  /** Its time in what is listened to; '' for a page. */
  where: string;
}

/** Bookmarks by their note or name, or by the chapter they are in. The newest first. */
export function bookmarkHits(state: Pick<LibraryState, 'library' | 'index'>, marks: Array<{ bookId: string; mark: Bookmark }>, query: string): MarkHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: MarkHit[] = [];
  for (const { bookId, mark } of [...marks].sort((a, b) => (a.mark.createdAt < b.mark.createdAt ? 1 : -1))) {
    const book = state.library.books[bookId];
    if (!book) continue;
    const entry = state.index[bookId];
    const ms = isEbook(book) ? null : placeMs(mark, entry?.parts);
    const chapter = ms === null ? '' : (entry?.chapters.filter((c) => c.startMs <= ms).at(-1)?.title ?? '');
    const own = mark.note || mark.name || '';
    if (![own, chapter].some((t) => t.toLowerCase().includes(q))) continue;
    const time = ms === null ? '' : formatClock(ms);
    out.push({ book, mark, name: own || chapter, where: own && chapter ? `${chapter}, ${time}` : time });
    if (out.length === 6) break;
  }
  return out;
}

/** Whether anything of the book was heard or read, and not reset since. */
export function isBegun(rec: ProgressRecord | undefined): boolean {
  return !!rec && (rec.finished || rec.bookPositionMs > 0);
}

/** From so far on a book is being read or heard, and wasn't only tried. */
const TRIED = 0.01;
const TRIED_MS = 5 * 60_000;

/** Whether the listener is in the middle of it: neither finished nor only looked into. */
export function isUnderWay(entry: IndexEntry | undefined, rec: ProgressRecord | undefined): boolean {
  if (!rec || rec.finished || rec.bookPositionMs <= 0) return false;
  const { ms, totalMs } = progressOf(entry, rec);
  return totalMs > 0 ? ms / totalMs >= TRIED : ms >= TRIED_MS;
}

/** Its book is in the library. */
function isInUse(state: LibraryState, rec: ProgressRecord): boolean {
  return state.library.books[rec.bookId] !== undefined;
}

/** The book to resume: most recently updated unfinished record of a book still in the library, and not reset since (mockup §2 hero). */
export function continueBook(state: LibraryState): Book | undefined {
  let best: ProgressRecord | undefined;
  for (const rec of Object.values(state.progress)) {
    if (rec.finished || isReset(rec)) continue;
    if (!isInUse(state, rec)) continue;
    if (!best || rec.updatedAt > best.updatedAt) best = rec;
  }
  return best ? state.library.books[best.bookId] : undefined;
}

/** Progress records whose book no longer exists in the library (A8 "Unavailable" section). */
export function unavailableIds(state: LibraryState): string[] {
  return Object.keys(state.progress).filter((id) => !state.library.books[id]);
}

/**
 * Play sources for a book: `/stream/…` while streaming (the service worker
 * proxies with a Bearer header, A10) or `/local/<bookId>/…` once downloaded
 * to OPFS. `base` is the app base path; the trailing-slash form is what the
 * SW URL contract expects (Task 11).
 */
export function sourcesFor(book: Book, downloaded: boolean, base: string = import.meta.env.BASE_URL): PlaySource[] {
  return book.parts.map((part) => ({
    fileId: part.fileId,
    url: downloaded
      ? `${base}local/${book.id}/${part.fileId}?ext=${part.ext}`
      : `${base}stream/${part.fileId}?ext=${part.ext}&size=${part.size}`,
  }));
}

/** The sound of a narrated ebook: pieces of its one file, which the service worker serves as files (plan 4.3). */
export function narrationSources({ fileId: epubId, size: listed }: EpubFile, audio: AudioFile[], base: string = import.meta.env.BASE_URL): PlaySource[] {
  return audio.map(({ path, at, size, packed, method, of = listed, fileId }) => {
    const ext = encodeURIComponent(/\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '');
    return {
      inside: { fileId: fileId ?? epubId, at, size, packed: method === 8 ? packed : null, of },
      fileId: chapterFileId(epubId, path),
      // One of a paired audiobook is a file of its own.
      url: fileId ? `${base}stream/${fileId}?ext=${ext}&size=${size}` : `${base}stream/${epubId}?ext=${ext}&at=${at}&size=${size}${method === 8 ? `&packed=${packed}` : ''}`,
    };
  });
}
