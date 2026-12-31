/**
 * What isn't right in the library: books of a series that aren't there, books that are there twice, without a cover, or
 * whose files can't be played. Pure functions.
 */
import type { HardcoverSeries, SeriesBook } from '../hardcover/series';
import { audioExt, isEbook, type Book, type Library, type Series } from '../types';
import { needsReading, type IndexEntry } from './index';

/** `library`: also what is hidden, as the reader has that too. */
export interface Shelves {
  library: Library;
  index: Record<string, IndexEntry>;
  /** The Hardcover book a book is matched to. */
  matchOf: (bookId: string) => number | undefined;
}

const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** "Rhythm of War (3 of 6)": a part of a book. */
const PART = /\b(part|pt|disc|cd)\b\.? *\d|\d+ of \d+/i;

/** The numbers these books have in their series on Hardcover, or in the library where Hardcover doesn't say. */
interface Owned {
  ids: Set<number>;
  numbers: Set<number>;
  ranges: Array<[number, number]>;
  titles: Set<string>;
}
function ownedOf({ library, matchOf }: Shelves, series: Series, there: HardcoverSeries | null): Owned {
  const owned: Owned = { ids: new Set(), numbers: new Set(), ranges: [], titles: new Set() };
  const byId = new Map(there?.books.map((b) => [b.id, b]));
  const add = (n: number, isPart: boolean): void => {
    owned.numbers.add(n);
    if (isPart) owned.numbers.add(Math.floor(n));
  };
  // It may lie elsewhere in the library.
  for (const id of Object.keys(library.books)) {
    const match = matchOf(id);
    const b = match === undefined ? undefined : byId.get(match);
    if (!b) continue;
    owned.ids.add(b.id);
    if (b.at === undefined) continue;
    if (b.isBox) owned.ranges.push([b.at, b.to ?? b.at]);
    else add(b.at, !!b.isPart);
  }
  for (const id of series.bookIds) {
    const book = library.books[id];
    if (!book) continue;
    owned.titles.add(plain(book.title));
    const match = matchOf(id);
    if (book.seriesIndex !== null && !(match !== undefined && owned.ids.has(match))) add(book.seriesIndex, PART.test(book.title));
  }
  return owned;
}

const isOwned = (owned: Owned, b: SeriesBook): boolean =>
  owned.ids.has(b.id) || owned.titles.has(plain(b.title)) || (b.at !== undefined && (owned.numbers.has(b.at) || owned.ranges.some(([from, to]) => b.at! >= from && b.at! <= to)));

/** Some days only stand for a year. */
export const isWholeYear = (date: string): boolean => date.endsWith('-01-01') || date.endsWith('-12-31');

/** `last`: the highest number that is out. Of what is announced, often nothing more is known. */
function isComing({ date, year, at }: SeriesBook, today: string, last: number): boolean {
  if (date) return date > today;
  if (year) return year > Number(today.slice(0, 4));
  return at !== undefined && at > last;
}

/** The books themselves: without box sets and parts, and of those with one number the first. */
function mainBooks(there: HardcoverSeries, today: string): { out: SeriesBook[]; coming: SeriesBook[] } {
  const all = there.books.filter((b) => !b.isBox && !b.isPart);
  const last = Math.max(-1, ...all.filter((b) => (b.date ? b.date <= today : !!b.year && b.year <= Number(today.slice(0, 4)))).map((b) => b.at ?? -1));
  const seen = new Set<number>();
  const out: SeriesBook[] = [];
  const coming: SeriesBook[] = [];
  for (const b of all) {
    const later = isComing(b, today, last);
    // Without a number it is an extra; one that is announced may not have it yet.
    if (b.at === undefined ? !later : seen.has(b.at)) continue;
    if (b.at !== undefined) seen.add(b.at);
    (later ? coming : out).push(b);
  }
  const when = (b: SeriesBook): string => b.date ?? (b.year ? `${b.year}-12-31` : '9999');
  return { out, coming: coming.sort((a, b) => (when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : (a.at ?? Infinity) - (b.at ?? Infinity) || 0)) };
}

/** What the page of a series says of the books that aren't in the library. `today`: `YYYY-MM-DD`. */
export function notOwned(shelves: Shelves, series: Series, there: HardcoverSeries, today: string): { missing: SeriesBook[]; coming: SeriesBook[] } {
  const owned = ownedOf(shelves, series, there);
  const { out, coming } = mainBooks(there, today);
  return { missing: out.filter((b) => !isOwned(owned, b)), coming: coming.filter((b) => !isOwned(owned, b)) };
}

export interface Hole {
  number: number;
  title?: string;
}
/** Above this it is no place in a series, but a year or a part of a name. */
const MOST_NUMBER = 100;

/** The whole numbers before the last book of the series that is there. Without Hardcover, by the library's numbers alone. */
export function holesIn(shelves: Shelves, series: Series, there: HardcoverSeries | null, today: string): Hole[] {
  const owned = ownedOf(shelves, series, there);
  const last = Math.max(0, ...[...owned.numbers, ...owned.ranges.map(([, to]) => to)].filter((n) => n < MOST_NUMBER));
  if (there) {
    const { out } = mainBooks(there, today);
    if (out.some((b) => isOwned(owned, b))) {
      return out.flatMap((b) => (b.at !== undefined && b.at >= 1 && b.at < last && Number.isInteger(b.at) && !isOwned(owned, b) ? [{ number: b.at, title: b.title }] : []));
    }
  }
  const whole = new Set([...owned.numbers].filter((n) => n >= 1 && n < MOST_NUMBER).map(Math.floor));
  if (whole.size < 2) return [];
  return Array.from({ length: Math.max(0, Math.ceil(last) - 1) }, (_, i) => i + 1).flatMap((number) => (whole.has(number) ? [] : [{ number }]));
}

/** "2", "2 and 5", "1 to 4, 7 and 9". */
export function numbersText(numbers: number[]): string {
  const runs: Array<[number, number]> = [];
  for (const n of numbers) {
    const run = runs.at(-1);
    if (run && n === run[1] + 1) run[1] = n;
    else runs.push([n, n]);
  }
  const parts = runs.flatMap(([a, b]) => (a === b ? [`${a}`] : b === a + 1 ? [`${a}`, `${b}`] : [`${a} to ${b}`]));
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** Books that are there more than once, each kind for itself. The audiobook and the ebook of a book are no pair. */
export function doublesIn({ library, index, matchOf }: Shelves): Book[][] {
  const keyed = new Map<string, Book[]>();
  const put = (key: string, book: Book): void => void (keyed.get(key)?.push(book) ?? keyed.set(key, [book]));
  const sums = new Map<string, string>();
  for (const book of Object.values(library.books)) {
    const kind = isEbook(book) ? 'e' : 'a';
    const title = plain(book.title);
    if (title) put(`${kind} title ${title}`, book);
    const match = matchOf(book.id);
    if (match !== undefined) put(`${kind} match ${match}`, book);
    const files = book.epub ? [book.epub] : book.parts;
    if (files.length > 0 && files.every((f) => f.md5)) {
      const sum = files.map((f) => f.md5).join();
      sums.set(book.id, sum);
      put(`${kind} files ${sum}`, book);
    }
  }
  const authorOf = (b: Book): string => plain(index[b.id]?.meta.author ?? '');
  const isSame = (a: Book, b: Book): boolean => {
    const sum = sums.get(a.id);
    if (sum && sum === sums.get(b.id)) return true;
    const inOne = a.seriesId !== null && a.seriesId === b.seriesId;
    if (inOne && a.seriesIndex !== null && b.seriesIndex !== null && a.seriesIndex !== b.seriesIndex) return false;
    if (plain(a.title) !== plain(b.title)) {
      // The parts of one book are matched to the same one.
      const match = matchOf(a.id);
      return match !== undefined && match === matchOf(b.id) && ![a, b].some((x) => PART.test(x.title) || (x.seriesIndex !== null && !Number.isInteger(x.seriesIndex)));
    }
    const [one, other] = [authorOf(a), authorOf(b)];
    if (one && other) return one === other || one.includes(other) || other.includes(one);
    // "Book 1" of two series says nothing.
    return inOne || a.seriesId === null || b.seriesId === null;
  };
  const groupOf = new Map<string, Set<Book>>();
  for (const books of keyed.values()) {
    for (let i = 0; i < books.length; i++) {
      for (let j = i + 1; j < books.length; j++) {
        const [a, b] = [books[i]!, books[j]!];
        if (a.id === b.id || !isSame(a, b)) continue;
        const both = new Set([...(groupOf.get(a.id) ?? [a]), ...(groupOf.get(b.id) ?? [b])]);
        for (const x of both) groupOf.set(x.id, both);
      }
    }
  }
  return [...new Set(groupOf.values())].map((group) => [...group]);
}

/** As the index guesses the length of a file that doesn't say it. */
const guessedMs = (size: number): number => Math.round(((size * 8) / 64000) * 1000);
/** These say their length only at their end or not at all, so that a guess means nothing. */
const UNSURE = new Set(['aac', 'ogg', 'opus']);

/** Why a book can't be played or read, or may not; null: nothing is known against it. */
export function troubleWith(book: Book, entry: IndexEntry | undefined): string | null {
  if (book.epub) {
    if (entry?.ebook?.locked === 'protected') return "It is copy-protected, so Bard can't open it.";
    return entry?.ebook?.locked === 'damaged' ? 'The file is damaged.' : null;
  }
  const say = (names: string[], one: string, more: string): string => (names.length === 1 ? (book.parts.length === 1 ? `The file ${one}.` : `${names[0]} ${one}.`) : `${names.length} of ${book.parts.length} files ${more}.`);
  const empty = book.parts.filter((p) => p.size === 0 && !p.sizeUnknown);
  if (empty.length > 0) return say(empty.map((p) => p.name), 'is empty', 'are empty');
  if (!entry || needsReading(entry) || !entry.durationEstimated) return null;
  const mute = book.parts.filter((p) => !UNSURE.has(audioExt(p.name) ?? '') && entry.parts.some((e) => e.fileId === p.fileId && e.durationMs === guessedMs(p.size)));
  return mute.length > 0 ? say(mute.map((p) => p.name), "couldn't be read as sound, so it may not play", "couldn't be read as sound, so they may not play") : null;
}

/** Bard has read the book, and found no cover in it or beside it. */
export const lacksCover = (entry: IndexEntry | undefined): boolean => !!entry && !entry.unread && !entry.coverFileId && !entry.coverAppDataName;

/** Each with a key that stays as long as the problem is the same one, for what the reader says is fine. */
export interface Problems {
  broken: Array<{ key: string; book: Book; why: string }>;
  doubles: Array<{ key: string; books: Book[] }>;
  holes: Array<{ key: string; series: Series; holes: Hole[] }>;
  coverless: Array<{ key: string; book: Book }>;
}

/** `shown`: the library without what is hidden, which nothing is said about. */
export function problemsIn(shelves: Shelves, shown: Library, hasCover: (bookId: string) => boolean, thereOf: (seriesId: string) => HardcoverSeries | null, today: string): Problems {
  const books = Object.values(shown.books);
  const { index } = shelves;
  return {
    broken: books.flatMap((book) => {
      const why = troubleWith(book, index[book.id]);
      return why ? [{ key: `file:${book.id}`, book, why }] : [];
    }),
    doubles: doublesIn({ ...shelves, library: shown }).map((group) => ({ key: `double:${group.map((b) => b.id).sort().join()}`, books: group })),
    holes: Object.values(shown.series).flatMap((series) => {
      const own = shelves.library.series[series.id] ?? series;
      const holes = series.bookIds.length > 0 ? holesIn(shelves, own, thereOf(series.id), today) : [];
      return holes.length > 0 ? [{ key: `gap:${series.id}:${holes.map((h) => h.number).join()}`, series, holes }] : [];
    }),
    // One that can't be read has none for that reason.
    coverless: books.filter((b) => !troubleWith(b, index[b.id]) && lacksCover(index[b.id]) && !hasCover(b.id)).map((book) => ({ key: `cover:${book.id}`, book })),
  };
}
