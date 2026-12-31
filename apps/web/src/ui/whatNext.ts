/** "What next?": from the listener's own books, by how long one may take and how it feels. No AI. Pure, like `homeShelves`. */
import { PAUSED, READ, STOPPED, WANT } from '../core/hardcover/types';
import { UNIT_MS } from '../core/reading/units';
import { isEbook, type Book } from '../core/types';
import { lotOf } from './homeShelves';
import { bookTotalMs, orderedSeriesBooks, type LibraryState } from './libraryView';
import type { BookTags } from './libraryChoice';

export type Way = 'listen' | 'read';
export type Span = 'short' | 'middle' | 'long' | 'longest';
const HOUR = 3600;
export const SPANS: Array<{ id: Span; name: string; upTo: number }> = [
  { id: 'short', name: 'Under 8 hours', upTo: 8 * HOUR },
  { id: 'middle', name: '8 to 15 hours', upTo: 15 * HOUR },
  { id: 'long', name: '15 to 25 hours', upTo: 25 * HOUR },
  { id: 'longest', name: 'Over 25 hours', upTo: Infinity },
];

/** Null and empty: any. */
export interface Wanted {
  way: Way | null;
  span: Span | null;
  moods: string[];
}
export const ANYTHING: Wanted = { way: null, span: null, moods: [] };

export interface Candidate {
  book: Book;
  /** In seconds: of an audiobook its own length, of an ebook how long this reader takes. Null while nobody knows. */
  length: number | null;
  /** How long it takes this listener, at their usual speed. */
  secs: number | null;
  /** The most named first. */
  moods: string[];
  narrated: boolean;
  /** "Next in The Lantern Cycle, book 3" of a series that was begun. */
  after: string;
  isListed: boolean;
  isWanted: boolean;
}

export interface WhatNextState extends Pick<LibraryState, 'library' | 'index' | 'progress'> {
  /** With the hidden books: one that was finished still tells which comes next. */
  whole: LibraryState['library'];
  tags: Record<string, BookTags>;
  /** Was gone through before, whatever its place is now. */
  isKnown: (bookId: string) => boolean;
  listed: ReadonlySet<string>;
  /** So much of the book, in seconds of sound or characters, takes so many seconds. */
  secsFor: (book: Book, units: number) => number;
}

const keyOf = (tag: string): string => tag.trim().toLowerCase();

/** What can be begun: neither begun nor finished nor given up, and of a numbered series only the one that comes next. */
export function candidates(state: WhatNextState): Candidate[] {
  const { library, whole, index, progress, tags } = state;
  const isDone = (b: Book): boolean => !!progress[b.id]?.finished || state.isKnown(b.id);
  const isUnderWay = (b: Book): boolean => !progress[b.id]?.finished && (progress[b.id]?.bookPositionMs ?? 0) > 0;
  /** Of each series the books that are next, with whether one before them was finished. */
  const next = new Map<string, boolean>();
  for (const id of Object.keys(whole.series)) {
    const books = orderedSeriesBooks(whole, id).filter((b) => b.seriesIndex !== null);
    if (books.some(isUnderWay)) continue;
    const done = new Set(books.filter(isDone).map((b) => b.seriesIndex));
    const at = books.find((b) => !done.has(b.seriesIndex))?.seriesIndex;
    for (const b of books) if (b.seriesIndex === at) next.set(b.id, done.size > 0);
  }
  return Object.values(library.books).flatMap((book): Candidate[] => {
    const entry = index[book.id];
    const { moods = [], shelf } = tags[book.id] ?? {};
    if (isDone(book) || isUnderWay(book) || entry?.ebook?.locked || shelf === READ || shelf === STOPPED || shelf === PAUSED) return [];
    const isNumbered = book.seriesId !== null && book.seriesIndex !== null;
    if (isNumbered && !next.has(book.id)) return [];
    const total = bookTotalMs({ index }, book.id) / (isEbook(book) ? UNIT_MS : 1000);
    const series = isNumbered && next.get(book.id) ? whole.series[book.seriesId!]?.title : undefined;
    const secs = total > 0 ? state.secsFor(book, total) : null;
    return [{
      book, moods, secs,
      length: isEbook(book) || secs === null ? secs : total,
      narrated: !!entry?.ebook?.narrated,
      after: series ? `Next in ${series}, book ${book.seriesIndex}` : '',
      isListed: state.listed.has(book.id),
      isWanted: shelf === WANT,
    }];
  });
}

export const spanOf = (secs: number): Span => SPANS.find((s) => secs < s.upTo)!.id;

const isOfWay = (c: Candidate, way: Way): boolean => (isEbook(c.book) ? way === 'read' || c.narrated : way === 'listen');
const sharedOf = (c: Candidate, moods: string[]): string[] => {
  const chosen = new Set(moods.map(keyOf));
  return c.moods.filter((m) => chosen.has(keyOf(m)));
};
/** `except`: as if nothing were chosen there. */
function fits(c: Candidate, want: Wanted, except?: keyof Wanted): boolean {
  if (want.way && except !== 'way' && !isOfWay(c, want.way)) return false;
  if (want.span && except !== 'span' && (c.length === null || spanOf(c.length) !== want.span)) return false;
  return except === 'moods' || want.moods.length === 0 || sharedOf(c, want.moods).length > 0;
}

const MOST_MOODS = 8;

/** What there is to choose, so that no choice leads to nothing. What is chosen stays. */
export function choices(all: Candidate[], want: Wanted): { ways: Way[]; spans: Span[]; moods: string[] } {
  const ways = (['listen', 'read'] as const).filter((w) => want.way === w || all.some((c) => fits(c, want, 'way') && isOfWay(c, w)));
  const spans = SPANS.map((s) => s.id).filter((id) => want.span === id || all.some((c) => fits(c, want, 'span') && c.length !== null && spanOf(c.length) === id));
  const found = new Map<string, { tag: string; count: number }>(want.moods.map((tag) => [keyOf(tag), { tag, count: 1e9 }]));
  for (const c of all) {
    if (!fits(c, want, 'moods')) continue;
    for (const [key, tag] of new Map(c.moods.map((m) => [keyOf(m), m]))) {
      const one = found.get(key);
      if (one) one.count++;
      else found.set(key, { tag, count: 1 });
    }
  }
  const moods = [...found.values()].sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1)).slice(0, Math.max(MOST_MOODS, want.moods.length)).map((m) => m.tag);
  // One of a kind is no choice.
  return { ways: ways.length > 1 || want.way ? ways : [], spans: spans.length > 1 || want.span ? spans : [], moods };
}

/** Those that fit, the best first. By luck where nothing tells them apart, the same all day. A book in both kinds comes once. */
export function picks(all: Candidate[], want: Wanted, day: string): Candidate[] {
  const scored = all
    .filter((c) => fits(c, want))
    .map((c) => ({ c, by: 2 * sharedOf(c, want.moods).length + (c.isListed ? 0.6 : 0) + (c.isWanted ? 0.4 : 0) + (c.after ? 0.3 : 0) + lotOf(c.book.id, day) / 2 ** 32 }))
    .sort((a, b) => b.by - a.by);
  const places = new Set<string>();
  return scored.flatMap(({ c }) => {
    const { seriesId, seriesIndex, id } = c.book;
    const place = seriesId !== null && seriesIndex !== null ? `${seriesId} ${seriesIndex}` : id;
    if (places.has(place)) return [];
    places.add(place);
    return [c];
  });
}

/** Why this one: what was asked for, else what is known of it. */
export function reasonOf(c: Candidate, want: Wanted): string {
  const shared = sharedOf(c, want.moods);
  const moods = (shared.length > 0 ? shared : c.moods.slice(0, 2)).map((m) => m.toLowerCase()).join(', ');
  return [c.isListed ? 'On your Up next list' : c.isWanted ? 'You want to read it' : c.after, moods && moods[0]!.toUpperCase() + moods.slice(1)].filter(Boolean).join(' · ');
}
