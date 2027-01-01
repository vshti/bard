/** Plan 7: what Home offers below the book to go on with. Pure, like `libraryView`. */
import type { ProgressRecord } from '../core/sync/records';
import { isEbook, type Book, type Library } from '../core/types';
import { orderedSeriesBooks, type LibraryState } from './libraryView';

export interface ShelfBook {
  book: Book;
  /** In place of its status, where the shelf says that already. */
  note?: string;
}

export interface Shelf {
  id: 'upNext' | 'reading' | 'trying' | 'next' | 'added' | 'fresh' | 'finished';
  title: string;
  books: ShelfBook[];
  /** Where all of them are. */
  all?: string;
}

const LIMIT = 16; // fills a very wide window

/** When it came to Drive: the first of its files. What was listed before Bard asked for that has the file's own time. */
export function addedAt(book: Book): number {
  const times = (book.epub ? [book.epub] : book.parts).map((f) => Date.parse(f.createdTime ?? f.modifiedTime ?? '')).filter((t) => !Number.isNaN(t));
  return times.length > 0 ? Math.min(...times) : 0;
}

/** The same all day, another the next. */
export function lotOf(id: string, day: string): number {
  let h = 2166136261;
  for (const c of `${day}:${id}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507); // or ids that end alike stay together
  return (h ^ (h >>> 13)) >>> 0;
}

/**
 * The book to go on with after one of a series: the next of its kind that isn't finished and can be opened. `whole` is
 * the library with the hidden books, as the one that ends may be hidden.
 */
export function nextInSeries({ library, progress, index }: Omit<LibraryState, 'downloaded'>, bookId: string, whole = library): Book | null {
  const ended = whole.books[bookId];
  if (!ended?.seriesId || ended.seriesIndex === null) return null;
  const books = orderedSeriesBooks(whole, ended.seriesId).filter((b) => b.seriesIndex !== null && isEbook(b) === isEbook(ended));
  const later = books.slice(books.findIndex((b) => b.id === bookId) + 1);
  return later.find((b) => library.books[b.id] && !progress[b.id]?.finished && !index[b.id]?.ebook?.locked) ?? null;
}

/** The books that are only tried, the last one first. `progress`: with theirs. */
export function booksOnTrial(library: Library, progress: Record<string, ProgressRecord>, tried: ReadonlySet<string>): Book[] {
  const isOn = ({ id }: Book): boolean => tried.has(id) && !progress[id]?.finished;
  const at = ({ id }: Book): string => progress[id]?.updatedAt ?? '';
  return Object.values(library.books).filter(isOn).sort((a, b) => (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : 0));
}

/**
 * Each book stands on one shelf at most, and a shelf without books isn't there. `hero` stands above them. `whole` is the
 * library with the hidden books: they stand nowhere, but one that was finished still tells which comes next. `upNext`:
 * the listener's own list, in its order. `trying`: those that are only tried.
 */
export function homeShelves(state: LibraryState, hero: string | undefined, today: string, whole = state.library, upNext: Book[] = [], trying: Book[] = []): Shelf[] {
  const { library, progress, index } = state;
  const all = Object.values(library.books);
  const canOpen = (b: Book): boolean => !index[b.id]?.ebook?.locked;
  const isFinished = (b: Book): boolean => progress[b.id]?.finished ?? false;
  const isUnderWay = (b: Book): boolean => !isFinished(b) && (progress[b.id]?.bookPositionMs ?? 0) > 0;
  const isNew = (b: Book): boolean => !isFinished(b) && !isUnderWay(b);
  const usedAt = (b: Book): string => progress[b.id]?.updatedAt ?? '';
  /** The numbered books of each series in their order, sorted once: a folder may hold hundreds. The rest may only share a folder. */
  const numbered = new Map<string, Book[]>();
  for (const id of Object.keys(library.series)) numbered.set(id, orderedSeriesBooks(library, id).filter((b) => b.seriesIndex !== null));
  const lastFirst = (a: Book, b: Book): number => (usedAt(a) < usedAt(b) ? 1 : usedAt(a) > usedAt(b) ? -1 : 0);

  const placed = new Set<string>(hero === undefined ? [] : [hero]);
  const take = (books: Book[]): Book[] => {
    const taken = books.filter((b) => !placed.has(b.id)).slice(0, LIMIT);
    for (const b of taken) placed.add(b.id);
    return taken;
  };
  const byAuthor = (book: Book): ShelfBook => ({ book, note: index[book.id]?.meta.author });

  const onTrial = take(trying);
  const listed = take(upNext);
  const reading = take(all.filter(isUnderWay).sort(lastFirst));

  /** After the book of a series that was finished last, the next of its kind, unless another of them is under way. */
  const next: Array<{ book: Book; after: Book }> = [];
  for (const id of numbered.keys()) {
    const books = orderedSeriesBooks(whole, id).filter((b) => b.seriesIndex !== null);
    const last = books.filter(isFinished).sort(lastFirst)[0];
    if (!last) continue;
    const kind = books.filter((b) => isEbook(b) === isEbook(last));
    if (kind.some((b) => library.books[b.id] && isUnderWay(b))) continue;
    const book = kind.slice(kind.indexOf(last) + 1).find((b) => library.books[b.id] && isNew(b) && canOpen(b));
    if (book) next.push({ book, after: last });
  }
  const nextBooks = take(next.sort((a, b) => lastFirst(a.after, b.after)).map((n) => n.book));

  const open = all.filter((b) => isNew(b) && canOpen(b)).map((book) => ({ book, at: addedAt(book) }));
  const added = take(open.sort((a, b) => b.at - a.at).map(({ book }) => book));

  /** Of a numbered series only the first book, and none where one was begun. */
  const entries = new Set<string>();
  for (const books of numbered.values()) {
    for (const kind of [books.filter(isEbook), books.filter((b) => !isEbook(b))]) if (kind[0] && kind.every(isNew)) entries.add(kind[0].id);
  }
  const isEntry = (b: Book): boolean => b.seriesId === null || b.seriesIndex === null || entries.has(b.id);
  const fresh = take(
    open
      .filter(({ book }) => !placed.has(book.id) && isEntry(book))
      .map(({ book }) => ({ book, lot: lotOf(book.id, today) }))
      .sort((a, b) => a.lot - b.lot)
      .map(({ book }) => book),
  );

  const finished = take(all.filter(isFinished).sort(lastFirst));

  const seriesNote = (book: Book): ShelfBook => {
    const series = book.seriesId ? library.series[book.seriesId]?.title : undefined;
    return { book, note: series && book.seriesIndex !== null ? `${series}, book ${book.seriesIndex}` : series };
  };
  const shelves: Shelf[] = [
    { id: 'reading', title: 'Also in progress', books: reading.map((book) => ({ book })) },
    { id: 'trying', title: 'Trying out', books: onTrial.map(byAuthor) },
    { id: 'upNext', title: 'Up next', books: listed.map(byAuthor), all: '#/up-next' },
    { id: 'next', title: 'Next in your series', books: nextBooks.map(seriesNote), all: '#/series' },
    { id: 'added', title: 'Recently added', books: added.map(byAuthor) },
    { id: 'fresh', title: 'Something new', books: fresh.map(byAuthor), all: '#/library/notStarted' },
    { id: 'finished', title: 'Finished', books: finished.map(byAuthor), all: '#/finished' },
  ];
  return shelves.filter((s) => s.books.length > 0);
}
