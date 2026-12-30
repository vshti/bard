/** Plan 7: what Home offers below the book to go on with. Pure, like `libraryView`. */
import { isEbook, type Book } from '../core/types';
import { orderedSeriesBooks, type LibraryState } from './libraryView';

export interface ShelfBook {
  book: Book;
  /** In place of its status, where the shelf says that already. */
  note?: string;
}

export interface Shelf {
  id: 'reading' | 'next' | 'added' | 'fresh' | 'finished';
  title: string;
  books: ShelfBook[];
  /** Where all of them are. */
  all?: string;
}

const LIMIT = 12;

/** When it came to Drive: the first of its files. What was listed before Bard asked for that has the file's own time. */
export function addedAt(book: Book): number {
  const times = (book.epub ? [book.epub] : book.parts).map((f) => Date.parse(f.createdTime ?? f.modifiedTime ?? '')).filter((t) => !Number.isNaN(t));
  return times.length > 0 ? Math.min(...times) : 0;
}

/** The same all day, another the next. */
function lotOf(id: string, day: string): number {
  let h = 2166136261;
  for (const c of `${day}:${id}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507); // or ids that end alike stay together
  return (h ^ (h >>> 13)) >>> 0;
}

/** Each book stands on one shelf at most, and a shelf without books isn't there. `hero` stands above them. */
export function homeShelves(state: LibraryState, hero: string | undefined, today: string): Shelf[] {
  const { library, progress, index } = state;
  const all = Object.values(library.books);
  const canOpen = (b: Book): boolean => !index[b.id]?.ebook?.locked;
  const isFinished = (b: Book): boolean => progress[b.id]?.finished ?? false;
  const isUnderWay = (b: Book): boolean => !isFinished(b) && (progress[b.id]?.bookPositionMs ?? 0) > 0;
  const isNew = (b: Book): boolean => !isFinished(b) && !isUnderWay(b);
  const usedAt = (b: Book): string => progress[b.id]?.updatedAt ?? '';
  const lastFirst = (a: Book, b: Book): number => (usedAt(a) < usedAt(b) ? 1 : usedAt(a) > usedAt(b) ? -1 : 0);

  const placed = new Set<string>(hero === undefined ? [] : [hero]);
  const take = (books: Book[]): Book[] => {
    const taken = books.filter((b) => !placed.has(b.id)).slice(0, LIMIT);
    for (const b of taken) placed.add(b.id);
    return taken;
  };
  const byAuthor = (book: Book): ShelfBook => ({ book, note: index[book.id]?.meta.author });

  const reading = take(all.filter(isUnderWay).sort(lastFirst));

  /** After the book of a series that was finished last, the next of its kind, unless another of them is under way. */
  const next: Array<{ book: Book; after: Book }> = [];
  for (const id of Object.keys(library.series)) {
    const books = orderedSeriesBooks(library, id);
    const last = books.filter(isFinished).sort(lastFirst)[0];
    if (!last) continue;
    const kind = books.filter((b) => isEbook(b) === isEbook(last));
    if (kind.some(isUnderWay)) continue;
    const book = kind.slice(kind.indexOf(last) + 1).find((b) => isNew(b) && canOpen(b));
    if (book) next.push({ book, after: last });
  }
  const nextBooks = take(next.sort((a, b) => lastFirst(a.after, b.after)).map((n) => n.book));

  const added = take(all.filter((b) => isNew(b) && canOpen(b)).sort((a, b) => addedAt(b) - addedAt(a)));

  /** Of a series only its first book, and none where one was begun. */
  const isEntry = (b: Book): boolean => {
    if (b.seriesId === null) return true;
    const kind = orderedSeriesBooks(library, b.seriesId).filter((o) => isEbook(o) === isEbook(b));
    return kind[0]?.id === b.id && kind.every(isNew);
  };
  const fresh = take(
    all
      .filter((b) => !placed.has(b.id) && isNew(b) && canOpen(b) && isEntry(b))
      .map((book) => ({ book, lot: lotOf(book.id, today) }))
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
    { id: 'next', title: 'Next in your series', books: nextBooks.map(seriesNote), all: '#/series' },
    { id: 'added', title: 'Recently added', books: added.map(byAuthor) },
    { id: 'fresh', title: 'Something new', books: fresh.map(byAuthor), all: '#/library/notStarted' },
    { id: 'finished', title: 'Finished', books: finished.map(byAuthor), all: '#/finished' },
  ];
  return shelves.filter((s) => s.books.length > 0);
}
