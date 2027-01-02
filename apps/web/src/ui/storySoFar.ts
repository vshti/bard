/** The story so far: which earlier books of a series can be told again before the next one is begun. Pure. */
import { nameOf } from './bookFacts';
import { isEbook, type Book } from '../core/types';
import { orderedSeriesBooks, type LibraryState } from './libraryView';

export interface EarlierBook {
  title: string;
  /** Its number in the series. */
  index: number;
  /** The ebook that has its text, or the audiobook that is written down. Null: there is none here. */
  textId: string | null;
  /** Gone through to its end, read or heard. What wasn't is never told. */
  isDone: boolean;
}

export interface StoryState extends Pick<LibraryState, 'index' | 'progress'> {
  /** With the hidden books. */
  library: LibraryState['library'];
  /** Was gone through before, whatever its place is now. */
  isKnown: (bookId: string) => boolean;
  /** Whether an audiobook is written down. */
  hasText?: (bookId: string) => boolean;
}

/** Without the number that a file's name may have before it. */
const plainTitle = (b: Book): string => nameOf(b.title.replace(/^(?:(?:book|volume|vol\.?)\s*)?\d+(?:\.\d+)?\s*[-–:.]\s*/i, '') || b.title);

/** The earlier books, the latest first; none when nothing can be told of any. */
export function storyBefore({ library, index, progress, isKnown, hasText = () => false }: StoryState, book: Book): EarlierBook[] {
  if (!book.seriesId || book.seriesIndex === null) return [];
  const earlier = new Map<number, Book[]>();
  for (const b of orderedSeriesBooks(library, book.seriesId)) {
    if (b.seriesIndex === null || b.seriesIndex >= book.seriesIndex) continue;
    earlier.set(b.seriesIndex, [...(earlier.get(b.seriesIndex) ?? []), b]);
  }
  const canRead = (b: Book): boolean => isEbook(b) && !index[b.id]?.ebook?.locked;
  const authorOf = (b: Book): string => nameOf(index[b.id]?.meta.author);
  const books = [...earlier].map(([number, own]): EarlierBook => {
    // The ebook of an audiobook, or the other way round, may lie in a folder of its own.
    const titles = new Set(own.map(plainTitle));
    const authors = new Set(own.map(authorOf).filter(Boolean));
    const same = [...own, ...Object.values(library.books).filter((b) => !own.includes(b) && titles.has(plainTitle(b)) && authors.has(authorOf(b)))];
    return {
      title: own[0]!.title,
      index: number,
      textId: (same.find(canRead) ?? same.find((b) => !isEbook(b) && hasText(b.id)))?.id ?? null,
      isDone: same.some((b) => progress[b.id]?.finished || isKnown(b.id)),
    };
  });
  return books.some((b) => b.isDone && b.textId) ? books.sort((a, b) => b.index - a.index) : [];
}

const listed = (names: string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? ''));

/** Why some aren't there. */
export function leftOut(books: EarlierBook[]): string[] {
  const unread = books.filter((b) => !b.isDone).map((b) => b.title).reverse();
  const silent = books.filter((b) => b.isDone && !b.textId).map((b) => b.title).reverse();
  return [
    ...(unread.length ? [`${listed(unread)} ${unread.length > 1 ? 'aren’t' : 'isn’t'} marked as finished, so Bard doesn’t tell what happens there.`] : []),
    ...(silent.length ? [`Bard has no text of ${listed(silent)}: it needs the ebook in your library, or the audiobook written down by Bard’s app on a PC or a phone.`] : []),
  ];
}
