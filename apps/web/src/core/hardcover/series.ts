/** The series on hardcover.app: which one a series of the library is, and all the books that belong to it. */
import { textOf } from '../covers/ask';
import { imageOf, known, listOf, numberOf, objectOf, slugOf } from './catalog';
import type { Ask } from './client';

export interface SeriesBook {
  id: number;
  title: string;
  /** 2, or 2.5. Of a box set, its first. */
  at?: number;
  /** Of a box set: up to this one. */
  to?: number;
  isBox?: true;
  /** Only a part of a book, such as the first half of a recording. */
  isPart?: true;
  slug?: string;
  imageUrl?: string;
  /** `YYYY-MM-DD`: when it first comes or came out. */
  date?: string;
  year?: number;
}
export interface SeriesHead {
  id: number;
  name: string;
  slug?: string;
  /** No more books are to come. */
  isComplete?: true;
}
export interface HardcoverSeries extends SeriesHead {
  /** In their order; of those with one number, the most read first. */
  books: SeriesBook[];
}
/** That one of the books is in one of the series. */
export interface Membership {
  bookId: number;
  /** Shown with the book as its series. */
  featured: boolean;
  /** How many books the series has. */
  size: number;
  series: SeriesHead;
}

const MOST_BOOKS = 400;
/** Each can bring hundreds of books. */
const AT_ONCE = 5;

const dateOf = (v: unknown): string | undefined => (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined);
/** A prequel can be number 0. */
const placeOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

function headOf(raw: unknown): SeriesHead | null {
  const s = objectOf(raw);
  const id = numberOf(s.id);
  const name = textOf(s.name);
  return id === undefined || !name ? null : known<SeriesHead>({ id, name, slug: slugOf(s.slug), isComplete: s.is_completed === true || undefined });
}

function bookOf(raw: unknown): SeriesBook | null {
  const entry = objectOf(raw);
  const b = objectOf(entry.book);
  const id = numberOf(b.id);
  if (id === undefined) return null;
  const range = /^\s*(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*$/.exec(textOf(entry.details));
  const isBox = entry.compilation === true || b.compilation === true || range !== null;
  return known<SeriesBook>({
    id,
    title: textOf(b.title) || 'Untitled',
    at: range ? Number(range[1]) : placeOf(entry.position),
    to: range ? Number(range[2]) : undefined,
    isBox: isBox || undefined,
    isPart: b.is_partial_book === true || undefined,
    slug: slugOf(b.slug),
    imageUrl: imageOf(b.cached_image),
    date: dateOf(b.release_date),
    year: numberOf(b.release_year),
  });
}

/** The series these books of Hardcover's are in. */
export async function membershipsOf(ask: Ask, bookIds: number[]): Promise<Membership[]> {
  const { book_series } = await ask<{ book_series?: unknown }>(
    `query BardSeriesOf($books: [Int!]!) {
      book_series(where: { book_id: { _in: $books }, series: { canonical_id: { _is_null: true } } }, limit: 990) {
        book_id featured series { id name slug is_completed books_count } } }`,
    { books: bookIds },
  );
  return listOf(book_series).flatMap((raw): Membership[] => {
    const m = objectOf(raw);
    const bookId = numberOf(m.book_id);
    const series = headOf(m.series);
    return bookId === undefined || !series ? [] : [{ bookId, featured: m.featured === true, size: numberOf(objectOf(m.series).books_count) ?? 0, series }];
  });
}

const plainName = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\b(the|a|an|series|saga|trilogy|cycle|chronicles?)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Which one a series of the library is. A book is often in several, such as Mistborn and the Cosmere: the one of the
 * same name goes first, then the one that is shown with most of the books, and then the smaller one.
 */
export function likelySeries(title: string, bookIds: number[], all: Membership[]): SeriesHead | null {
  const own = new Set(bookIds);
  const found = new Map<number, { series: SeriesHead; books: Set<number>; featured: number; size: number }>();
  for (const m of all) {
    if (!own.has(m.bookId)) continue;
    const f = found.get(m.series.id) ?? { series: m.series, books: new Set(), featured: 0, size: m.size };
    if (!f.books.has(m.bookId) && m.featured) f.featured++;
    f.books.add(m.bookId);
    found.set(m.series.id, f);
  }
  const name = plainName(title);
  const isNamed = (s: SeriesHead): number => (name !== '' && plainName(s.name) === name ? 1 : 0);
  // One book out of many says little of the others.
  const most = Math.max(0, ...[...found.values()].map((f) => f.books.size));
  return (
    [...found.values()]
      .filter((f) => f.books.size * 2 >= most)
      .sort((a, b) => isNamed(b.series) - isNamed(a.series) || b.featured - a.featured || b.books.size - a.books.size || a.size - b.size || a.series.id - b.series.id)[0]?.series ?? null
  );
}

/** All books of these series, by the series' id. */
export async function seriesBooks(ask: Ask, ids: number[]): Promise<Map<number, HardcoverSeries>> {
  const found = new Map<number, HardcoverSeries>();
  for (let i = 0; i < ids.length; i += AT_ONCE) {
    const { series } = await ask<{ series?: unknown }>(
      `query BardSeries($ids: [Int!]!, $most: Int!) {
        series(where: { id: { _in: $ids } }) { id name slug is_completed
          book_series(where: { book: { canonical_id: { _is_null: true }, book_status_id: { _eq: 1 } } }, order_by: [{ position: asc_nulls_last }, { book: { users_count: desc } }, { id: asc }], limit: $most) {
            position details compilation
            book { id title slug release_date release_year is_partial_book compilation cached_image } } } }`,
      { ids: ids.slice(i, i + AT_ONCE), most: MOST_BOOKS },
    );
    for (const raw of listOf(series)) {
      const head = headOf(raw);
      if (head) found.set(head.id, { ...head, books: listOf(objectOf(raw).book_series).map(bookOf).filter((b) => b !== null) });
    }
  }
  return found;
}
