/** Plan 5, part 2: what Hardcover's readers say of a book. */
import { textOf } from '../covers/ask';
import { known, listOf, numberOf, objectOf } from './catalog';
import { HardcoverError, type Ask } from './client';

export interface Details {
  /** Which book and version it was asked for: the match may be another one since. */
  bookId: number;
  editionId: number | null;
  description?: string;
  /** The most named first. */
  genres?: string[];
  moods?: string[];
  title?: string;
  author?: string;
  inSeries?: { name: string; number?: number };
  /** "The Lantern Cycle, book 2". */
  series?: string;
  /** Of 5. */
  rating?: number;
  ratings?: number;
  /** When the book first came out. */
  year?: number;
  /** Who reads it aloud, in the version that was chosen. */
  narrators?: string[];
  /** `YYYY-MM-DD`: when Hardcover was asked. */
  askedOn: string;
}

const MOST_TAGS = 8;
const MOST_NARRATORS = 6;
const LONGEST = 6000;

/** Paragraphs without markup. It is shown as text, so what is left of a tag does nothing. */
export function plainText(v: unknown): string {
  if (typeof v !== 'string') return '';
  return v
    .slice(0, 4 * LONGEST)
    .replace(/<br\s*\/?>|<\/p>/gi, '\n')
    .replace(/<\/?[a-z][^<>]*>/gi, '')
    .replace(/&(amp|quot|#39|apos|nbsp);/g, (_, name: string) => ({ amp: '&', quot: '"', nbsp: ' ' })[name] ?? "'")
    .replace(/[\u202a-\u202e\u2066-\u2069]|(?!\n)\p{Cc}/gu, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n\s*/g, '\n\n')
    .trim()
    .slice(0, LONGEST);
}

const tagsOf = (v: unknown): string[] | undefined => {
  const tags = listOf(v)
    .map(objectOf)
    // What gives the story away isn't shown.
    .filter((t) => !(typeof t.spoilerRatio === 'number' && t.spoilerRatio > 0.5))
    .sort((a, b) => (numberOf(b.count) ?? 0) - (numberOf(a.count) ?? 0))
    .map((t) => textOf(t.tag))
    .filter(Boolean);
  return tags.length > 0 ? [...new Set(tags)].slice(0, MOST_TAGS) : undefined;
};

function seriesOf(v: unknown): Details['inSeries'] {
  const s = objectOf(v);
  const name = textOf(objectOf(s.series).name) || textOf(s.name);
  if (!name) return undefined;
  const n = s.position ?? s.number;
  return { name, ...(typeof n === 'number' && Number.isFinite(n) && n > 0 ? { number: n } : {}) };
}

const ratingOf = (v: unknown): number | undefined => (typeof v === 'number' && v > 0 && v <= 5 ? v : undefined);
const words = (v: unknown): string[] | undefined => {
  const list = listOf(v).map(textOf).filter(Boolean);
  return list.length > 0 ? list : undefined;
};

const MOST_AUTHORS = 4;
/** Those who wrote it: the others have a part of their own, such as Translator. */
function authorOf(v: unknown): string | undefined {
  const all = listOf(v).map(objectOf);
  const names = all
    .filter((c) => /^(author|writer)?$/i.test(textOf(c.contribution)))
    .map((c) => textOf(objectOf(c.author).name))
    .filter(Boolean);
  return names.length > 0 ? [...new Set(names)].slice(0, MOST_AUTHORS).join(', ') : undefined;
}

function narratorsOf(v: unknown): string[] | undefined {
  const names = listOf(v)
    .map(objectOf)
    .filter((c) => /narrat|read/i.test(textOf(c.contribution)))
    .map((c) => textOf(objectOf(c.author).name))
    .filter(Boolean);
  return names.length > 0 ? [...new Set(names)].slice(0, MOST_NARRATORS) : undefined;
}

/** What is asked of a book. */
export const BOOK_FIELDS = 'title cached_contributors description release_year rating ratings_count cached_tags cached_featured_series';

/** `edition`: the version that was chosen, with its `cached_contributors`. */
export function detailsFrom(book: unknown, edition: unknown, match: Pick<Details, 'bookId' | 'editionId'>, today: string): Details {
  const b = objectOf(book);
  const tags = objectOf(b.cached_tags);
  const inSeries = seriesOf(b.cached_featured_series);
  return known<Details>({
    ...match,
    description: plainText(b.description),
    genres: tagsOf(tags.Genre),
    moods: tagsOf(tags.Mood),
    title: textOf(b.title),
    author: authorOf(b.cached_contributors),
    inSeries,
    series: inSeries && (inSeries.number ? `${inSeries.name}, book ${inSeries.number}` : inSeries.name),
    rating: ratingOf(b.rating),
    ratings: numberOf(b.ratings_count),
    year: numberOf(b.release_year),
    narrators: narratorsOf(objectOf(edition).cached_contributors),
    askedOn: today,
  });
}

export async function detailsOf(ask: Ask, bookId: number, editionId: number | null, today: string, signal?: AbortSignal): Promise<Details> {
  const { books_by_pk: raw, editions } = await ask<{ books_by_pk?: unknown; editions?: unknown }>(
    `query BardDetails($book: Int!, $edition: Int!) {
      books_by_pk(id: $book) { ${BOOK_FIELDS} }
      editions(where: { id: { _eq: $edition } }, limit: 1) { cached_contributors } }`,
    { book: bookId, edition: editionId ?? 0 },
    signal,
  );
  if (!raw) throw new HardcoverError('refused', 'Hardcover has no such book');
  return detailsFrom(raw, listOf(editions)[0], { bookId, editionId }, today);
}

/** What was stored, which another version of Bard may have written. */
export function readDetails(v: unknown): Details | null {
  const d = objectOf(v);
  const bookId = numberOf(d.bookId);
  if (typeof d.askedOn !== 'string' || bookId === undefined) return null;
  return known<Details>({
    bookId,
    editionId: numberOf(d.editionId) ?? null,
    description: plainText(d.description),
    genres: words(d.genres),
    moods: words(d.moods),
    title: textOf(d.title),
    author: textOf(d.author),
    inSeries: seriesOf(d.inSeries),
    series: textOf(d.series),
    rating: ratingOf(d.rating),
    ratings: numberOf(d.ratings),
    year: numberOf(d.year),
    narrators: words(d.narrators),
    askedOn: d.askedOn,
  });
}
