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
const LEAST = 0.4;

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

type Found = SimilarBook & { score: number };

/**
 * By moods, with the genres' help; by genres alone where no moods are known. Its own series and author have rows of
 * their own. Of another series only one book comes, the first that isn't finished; and what is finished comes last.
 */
export function similarBooks(state: Pick<LibraryState, 'library' | 'index'>, book: Book, tagsOf: (bookId: string) => Tags | null, isFinished: (bookId: string) => boolean): Similar | null {
  const { library, index } = state;
  const all = Object.values(library.books);
  const tags = new Map(all.map((b) => [b.id, tagsOf(b.id)]));
  const moods = weigh(new Map([...tags].map(([id, t]) => [id, t?.moods])));
  const genres = weigh(new Map([...tags].map(([id, t]) => [id, t?.genres])));
  const own = tags.get(book.id);
  const spelled = new Map([...(own?.genres ?? []), ...(own?.moods ?? [])].map((t) => [keyOf(t), t.trim()]));

  const authorOf = (b: Book): string => nameOf(index[b.id]?.meta.author);
  /** The same for a book that is there twice, to read and to hear. */
  const workOf = (b: Book): string => `${keyOf(b.title)}\n${authorOf(b)}`;
  const author = authorOf(book);
  const isOther = (b: Book): boolean => {
    if (b.id === book.id || (book.seriesId && b.seriesId === book.seriesId)) return false;
    const by = authorOf(b);
    return by !== '' && author !== '' ? by !== author : keyOf(b.title) !== keyOf(book.title);
  };
  const done = new Set(all.filter((b) => isFinished(b.id)).map(workOf));
  const isDone = (b: Book): boolean => done.has(workOf(b));

  // The folders of a series to read and of the same one to hear are one series here.
  const groups = new Map<string, Book[]>();
  const add = (group: string, b: Book): void => {
    if (isOther(b)) groups.set(group, [...(groups.get(group) ?? []), b]);
  };
  for (const s of Object.values(library.series)) {
    const inOrder = orderedSeriesBooks(library, s.id);
    for (const b of inOrder) add(`series\n${keyOf(s.title)}\n${authorOf(inOrder[0]!)}`, b);
  }
  for (const b of all) if (!b.seriesId || !library.series[b.seriesId]) add(`book\n${workOf(b)}`, b);

  const compared = (b: Book, by: Similar['by']): Found | null => {
    const [m, g] = [compare(moods.get(book.id), moods.get(b.id)), compare(genres.get(book.id), genres.get(b.id))];
    const moodsPart = by === 'genres' ? 0 : genres.has(book.id) ? MOODS_PART : 1;
    const score = moodsPart * m.score + (1 - moodsPart) * g.score;
    // One word in common is chance.
    const isAlike = by === 'moods' ? m.shared.length > 0 && m.shared.length * 2 + g.shared.length > 2 : g.shared.length > 1;
    const shared = (by === 'moods' ? m : g).shared.slice(0, MOST_SHARED).map((k) => spelled.get(k)!);
    return isAlike && score >= LEAST ? { book: b, score, shared } : null;
  };

  const rank = (by: Similar['by']): SimilarBook[] => {
    const found = [...groups.values()].flatMap((group): Found[] => {
      const fits = group.flatMap((b) => compared(b, by) ?? []);
      if (fits.length === 0) return [];
      const best = fits.reduce((a, b) => (b.score > a.score ? b : a));
      // The one to begin with, also when nothing is known of it.
      const first = group.find((b) => !isDone(b)) ?? group[0]!;
      return [{ book: first, score: best.score, shared: (fits.find((f) => f.book.id === first.id) ?? best).shared }];
    });
    const seen = new Set<string>();
    return found
      .sort((a, b) => b.score - a.score)
      .filter(({ book: b }) => !seen.has(workOf(b)) && seen.add(workOf(b))) // one copy in a series, the other alone
      .slice(0, MOST)
      .sort((a, b) => Number(isDone(a.book)) - Number(isDone(b.book)))
      .map(({ book: b, shared }) => ({ book: b, shared }));
  };

  for (const by of ['moods', 'genres'] as const) {
    const books = rank(by);
    if (books.length > 0) return { by, books };
  }
  return null;
}
