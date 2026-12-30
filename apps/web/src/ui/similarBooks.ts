/** Plan 7: books of the library that feel like another one, by what Hardcover's readers say. Pure, like `bookFacts`. */
import type { Book } from '../core/types';
import { orderedSeriesBooks, type LibraryState } from './libraryView';

/** The most named first. */
export interface Tags {
  moods?: readonly string[];
  genres?: readonly string[];
}
export interface SimilarBook {
  book: Book;
  /** What the two have in common, the most telling first. */
  shared: string[];
}
export interface Similar {
  by: 'moods' | 'genres';
  books: SimilarBook[];
}

const MOST = 12;
const MOST_SHARED = 2;
/** How a book feels counts more than what it is about. */
const MOODS_PART = 0.7;
/** Of 1. Under it, two books have little in common. */
const LEAST = 0.2;

const keyOf = (tag: string): string => tag.trim().toLowerCase();
const nameOf = (author: string | undefined): string => author?.trim().toLowerCase() ?? '';

type Weights = Map<string, number>;

/** A tag tells more the higher it stands with its book, and the fewer of the other books have it. */
function weigh(lists: ReadonlyMap<string, readonly string[] | undefined>): Map<string, Weights> {
  const having = new Map<string, number>();
  const keys = new Map<string, string[]>();
  for (const [id, list] of lists) {
    const own = [...new Set((list ?? []).map(keyOf).filter(Boolean))];
    if (own.length === 0) continue;
    keys.set(id, own);
    for (const k of own) having.set(k, (having.get(k) ?? 0) + 1);
  }
  return new Map([...keys].map(([id, own]) => [id, new Map(own.map((k, i) => [k, Math.log(1 + keys.size / having.get(k)!) / (1 + i / 4)]))]));
}

const lengthOf = (w: Weights): number => Math.sqrt([...w.values()].reduce((sum, x) => sum + x * x, 0));

function compare(a: Weights | undefined, b: Weights | undefined): { score: number; shared: string[] } {
  if (!a || !b) return { score: 0, shared: [] };
  const both = [...a].flatMap(([k, x]) => (b.has(k) ? [{ k, by: x * b.get(k)! }] : [])).sort((x, y) => y.by - x.by);
  return { score: both.reduce((sum, { by }) => sum + by, 0) / (lengthOf(a) * lengthOf(b)), shared: both.map(({ k }) => k) };
}

/**
 * By moods, with the genres' help; by genres alone where no moods are known. Its own series and author have rows of
 * their own. Of another series only one book comes, the first that isn't finished; and what is finished comes last.
 */
export function similarBooks(state: Pick<LibraryState, 'library' | 'index'>, book: Book, tagsOf: (bookId: string) => Tags | null, isFinished: (bookId: string) => boolean): Similar | null {
  const { library, index } = state;
  const tags = new Map(Object.keys(library.books).map((id) => [id, tagsOf(id)]));
  const moods = weigh(new Map([...tags].map(([id, t]) => [id, t?.moods])));
  const genres = weigh(new Map([...tags].map(([id, t]) => [id, t?.genres])));
  const author = nameOf(index[book.id]?.meta.author);
  const others = Object.values(library.books).filter(
    (b) => b.id !== book.id && !(book.seriesId && b.seriesId === book.seriesId) && !(author && nameOf(index[b.id]?.meta.author) === author),
  );

  const rank = (by: Similar['by']): SimilarBook[] => {
    const found = new Map<string, SimilarBook & { score: number }>();
    for (const b of others) {
      const [m, g] = [compare(moods.get(book.id), moods.get(b.id)), compare(genres.get(book.id), genres.get(b.id))];
      const score = by === 'moods' ? MOODS_PART * m.score + (1 - MOODS_PART) * g.score : g.score;
      // One word in common is chance.
      const isAlike = by === 'moods' ? m.shared.length > 0 && m.shared.length * 2 + g.shared.length > 2 : g.shared.length > 1;
      if (isAlike && score >= LEAST) found.set(b.id, { book: b, score, shared: (by === 'moods' ? m : g).shared.slice(0, MOST_SHARED) });
    }
    const groups = new Map<string, Array<SimilarBook & { score: number }>>();
    const add = (group: string, one: SimilarBook & { score: number }): void => void groups.set(group, [...(groups.get(group) ?? []), one]);
    for (const seriesId of new Set([...found.values()].map(({ book: b }) => b.seriesId))) {
      if (!seriesId) continue;
      for (const b of orderedSeriesBooks(library, seriesId)) if (found.has(b.id)) add(`series ${seriesId}`, found.get(b.id)!);
    }
    for (const one of found.values()) {
      // A book can be there twice, to read and to hear.
      if (!one.book.seriesId || !library.series[one.book.seriesId]) add(`book ${keyOf(one.book.title)} ${nameOf(index[one.book.id]?.meta.author)}`, one);
    }
    return [...groups.values()]
      .map((group) => ({ ...(group.find(({ book: b }) => !isFinished(b.id)) ?? group[0]!), score: Math.max(...group.map(({ score }) => score)) }))
      .sort((a, b) => Number(isFinished(a.book.id)) - Number(isFinished(b.book.id)) || b.score - a.score)
      .slice(0, MOST)
      .map(({ book: b, shared }) => ({ book: b, shared }));
  };

  for (const by of ['moods', 'genres'] as const) {
    const books = rank(by);
    if (books.length > 0) return { by, books };
  }
  return null;
}
