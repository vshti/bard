/** What the Library shows and in which order: its filters and its sorting. Pure, like `libraryView`. */
import { isEbook, type Book } from '../core/types';
import { naturalCompare } from '../core/library/naturalSort';
import { PAUSED, STOPPED, WANT, type Status } from '../core/hardcover/types';
import { addedAt } from './homeShelves';
import { bookTotalMs, filterBooks, filterSeries, progressOf, type LibraryState } from './libraryView';
import { isReset } from './stores/place';

export type Kind = 'audiobooks' | 'ebooks' | 'narrated';
export type ReadingStatus = 'notStarted' | 'inProgress' | 'finished' | 'want' | 'paused' | 'stopped';
export const TAG_GROUPS = ['genres', 'moods', 'authors'] as const;
export type TagGroup = (typeof TAG_GROUPS)[number];

/** Null and false: all of them. Of a tag group a book needs one of those chosen, of the groups each. */
export interface LibraryChoice extends Record<TagGroup, string[]> {
  kind: Kind | null;
  status: ReadingStatus | null;
  downloaded: boolean;
  /** Series as tiles, those with a book that fits. */
  series: boolean;
}
export const EVERYTHING: LibraryChoice = { kind: null, status: null, downloaded: false, series: false, genres: [], moods: [], authors: [] };

/** What is known of a book beyond the library itself, from the reader's edits and Hardcover. */
export interface BookTags {
  genres?: string[];
  moods?: string[];
  year?: number;
  rating?: number;
  /** The status that was chosen in Bard. */
  shelf?: Status;
}
export interface ChoiceState extends LibraryState {
  tags: Record<string, BookTags>;
}

const SHELVES: Partial<Record<ReadingStatus, Status>> = { want: WANT, paused: PAUSED, stopped: STOPPED };

/** Tags are the same whatever their capitals. */
const keyOf = (tag: string): string => tag.trim().toLowerCase();
const tagsIn = (state: ChoiceState, book: Book, group: TagGroup): string[] => {
  if (group !== 'authors') return state.tags[book.id]?.[group] ?? [];
  const author = state.index[book.id]?.meta.author?.trim();
  return author ? [author] : [];
};

function hasStatus(state: ChoiceState, book: Book, status: ReadingStatus): boolean {
  const shelf = SHELVES[status];
  if (shelf !== undefined) return state.tags[book.id]?.shelf === shelf;
  const rec = state.progress[book.id];
  if (status === 'finished') return !!rec?.finished;
  const isBegun = !rec?.finished && (rec?.bookPositionMs ?? 0) > 0;
  return status === 'inProgress' ? isBegun : !isBegun && !rec?.finished;
}

function hasKind(state: ChoiceState, book: Book, kind: Kind): boolean {
  if (kind === 'narrated') return !!state.index[book.id]?.ebook?.narrated;
  return isEbook(book) === (kind === 'ebooks');
}

/** `except`: as if nothing were chosen in that part. */
export function fits(state: ChoiceState, choice: LibraryChoice, book: Book, except?: keyof LibraryChoice): boolean {
  if (choice.kind && except !== 'kind' && !hasKind(state, book, choice.kind)) return false;
  if (choice.status && except !== 'status' && !hasStatus(state, book, choice.status)) return false;
  if (choice.downloaded && except !== 'downloaded' && !state.downloaded.has(book.id)) return false;
  return TAG_GROUPS.every((group) => {
    if (group === except || choice[group].length === 0) return true;
    const wanted = new Set(choice[group].map(keyOf));
    return tagsIn(state, book, group).some((t) => wanted.has(keyOf(t)));
  });
}

export const isFiltered = (c: LibraryChoice): boolean => c.kind !== null || c.status !== null || c.downloaded || TAG_GROUPS.some((g) => c[g].length > 0);

export function toggleTag(choice: LibraryChoice, group: TagGroup, tag: string): LibraryChoice {
  const rest = choice[group].filter((t) => keyOf(t) !== keyOf(tag));
  return { ...choice, [group]: rest.length < choice[group].length ? rest : [...rest, tag] };
}
export const isChosen = (choice: LibraryChoice, group: TagGroup, tag: string): boolean => choice[group].some((t) => keyOf(t) === keyOf(tag));

// ------------------------------------------------------------------ what there is to choose

export interface TagOption {
  tag: string;
  /** Books that show when it is chosen, with what is chosen in the other parts. */
  count: number;
}

/** What is chosen stays, also when no book has it now. Genres and moods with the most books first, authors by name. */
export function tagOptions(state: ChoiceState, choice: LibraryChoice, group: TagGroup): TagOption[] {
  const found = new Map<string, TagOption>(choice[group].map((tag) => [keyOf(tag), { tag, count: 0 }]));
  for (const book of Object.values(state.library.books)) {
    if (!fits(state, choice, book, group)) continue;
    for (const [key, tag] of new Map(tagsIn(state, book, group).map((t) => [keyOf(t), t]))) {
      const option = found.get(key);
      if (option) option.count++;
      else found.set(key, { tag, count: 1 });
    }
  }
  const byName = (a: TagOption, b: TagOption): number => (group === 'authors' ? compareAuthors(a.tag, b.tag) : naturalCompare(a.tag, b.tag));
  return [...found.values()].sort((a, b) => (group === 'authors' ? 0 : b.count - a.count) || byName(a, b));
}

/** The kinds and statuses that some book of the library has. The status that is chosen stays, as a tag does. */
export function offered(state: ChoiceState, choice: LibraryChoice): { kinds: Kind[]; statuses: ReadingStatus[] } {
  const books = Object.values(state.library.books);
  const some = (test: (b: Book) => boolean): boolean => books.some(test);
  const both = some(isEbook) && some((b) => !isEbook(b));
  const kinds: Kind[] = both ? ['audiobooks', 'ebooks'] : [];
  if (some((b) => hasKind(state, b, 'narrated')) && some((b) => !hasKind(state, b, 'narrated'))) kinds.push('narrated');
  const more = (['want', 'paused', 'stopped'] as const).filter((s) => choice.status === s || some((b) => hasStatus(state, b, s)));
  return { kinds, statuses: ['notStarted', 'inProgress', 'finished', ...more] };
}

// ------------------------------------------------------------------ order

export type SortBy = 'library' | 'title' | 'author' | 'added' | 'opened' | 'progress' | 'length' | 'rating' | 'year';
export interface LibrarySort {
  by: SortBy;
  /** The other way round than `SORTS` has it first. */
  turned: boolean;
}
export const LIBRARY_ORDER: LibrarySort = { by: 'library', turned: false };

/** `ways`: what its order is called, and the other way round. `note`: which books it can't place. */
export const SORTS: Array<{ by: SortBy; name: string; ways?: [string, string]; note?: string }> = [
  { by: 'library', name: 'Series together' },
  { by: 'title', name: 'Title', ways: ['A to Z', 'Z to A'] },
  { by: 'author', name: 'Author', ways: ['A to Z', 'Z to A'] },
  { by: 'added', name: 'Added', ways: ['Newest first', 'Oldest first'] },
  { by: 'opened', name: 'Last opened', ways: ['Latest first', 'Longest ago first'] },
  { by: 'progress', name: 'Progress', ways: ['Furthest first', 'Least first'] },
  { by: 'length', name: 'Length', ways: ['Shortest first', 'Longest first'], note: "Ebooks you haven't opened yet are at the end: Bard doesn't know their length." },
  { by: 'rating', name: 'Rating', ways: ['Highest first', 'Lowest first'], note: 'Ratings come from Hardcover. Books without one are at the end.' },
  { by: 'year', name: 'Published', ways: ['Newest first', 'Oldest first'], note: 'Books whose year is not known are at the end.' },
];

export function parseSort(raw: string): LibrarySort | null {
  const [by, way] = raw.split(' ');
  const known = SORTS.find((s) => s.by === by);
  return known ? { by: known.by, turned: way === 'turned' && known.ways !== undefined } : null;
}
export const sortText = ({ by, turned }: LibrarySort): string => (turned ? `${by} turned` : by);

/** "The Long Walk" stands at L. */
const plainTitle = (title: string): string => title.trim().replace(/^(?:the|an?)\s+(?=\S)/i, '');

/** The first author's last name, then the rest: "Mary Ann Reed & Tom Fox" and "Reed, Mary Ann" stand at R. */
function authorKey(author: string): string {
  const [first = '', second] = author.split(/\s*(?:[,;&]|\band\b)\s*/i);
  const words = first.trim().split(/\s+/);
  // One word before a comma is a last name already.
  if (words.length === 1) return author.includes(',') && second ? `${first} ${second}` : first;
  return `${words.at(-1)} ${words.slice(0, -1).join(' ')}`;
}
const compareAuthors = (a: string, b: string): number => naturalCompare(authorKey(a), authorKey(b));
const compareTitles = (a: Book, b: Book): number => naturalCompare(plainTitle(a.title), plainTitle(b.title));

/** What isn't known stands last, whichever way. Equal ones stay in the order they came in. */
export function sortBooks(state: ChoiceState, books: Book[], { by, turned }: LibrarySort): Book[] {
  if (by === 'library') return books;
  const way = turned ? -1 : 1;
  /** `up`: the least comes first. */
  const byValue = (up: boolean, valueOf: (b: Book) => number | undefined): Book[] => {
    const values = new Map(books.map((b) => [b.id, valueOf(b) ?? null]));
    return [...books].sort((a, b) => {
      const [x, y] = [values.get(a.id) ?? null, values.get(b.id) ?? null];
      if (x === null || y === null) return (x === null ? 1 : 0) - (y === null ? 1 : 0);
      return (up ? x - y : y - x) * way;
    });
  };
  switch (by) {
    case 'title':
      return [...books].sort((a, b) => compareTitles(a, b) * way);
    case 'author': {
      const authorOf = (b: Book): string => state.index[b.id]?.meta.author?.trim() ?? '';
      // Books come with their series in order, which stays so within an author, both ways.
      return [...books].sort((a, b) => {
        const [x, y] = [authorOf(a), authorOf(b)];
        if (!x || !y) return (x ? 0 : 1) - (y ? 0 : 1);
        return compareAuthors(x, y) * way;
      });
    }
    case 'added':
      return byValue(false, (b) => addedAt(b) || undefined);
    case 'opened':
      // Marked as finished is not opened: `listenedAt` is 1970 then.
      return byValue(false, (b) => (isReset(state.progress[b.id]) ? undefined : Date.parse(state.progress[b.id]?.listenedAt ?? state.progress[b.id]?.updatedAt ?? '') || undefined));
    case 'progress':
      return byValue(false, (b) => partOf(state, b));
    case 'length':
      return byValue(true, (b) => bookTotalMs(state, b.id) || state.index[b.id]?.ebook?.narrationMs);
    case 'rating':
      return byValue(false, (b) => state.tags[b.id]?.rating);
    case 'year':
      return byValue(false, (b) => state.tags[b.id]?.year);
  }
}

/** 0 to 1. */
function partOf(state: LibraryState, book: Book): number | undefined {
  const rec = state.progress[book.id];
  if (!rec || (!rec.finished && rec.bookPositionMs <= 0)) return 0;
  if (rec.finished) return 1;
  const { ms, totalMs } = progressOf(state.index[book.id], rec);
  return totalMs > 0 ? Math.min(1, ms / totalMs) : undefined;
}

export function chosenBooks(state: ChoiceState, choice: LibraryChoice, query: string, sort: LibrarySort): Book[] {
  return sortBooks(state, filterBooks(state, query).filter((b) => fits(state, choice, b)), sort);
}

/** The ids of the series with a book that fits, by name. */
export function chosenSeries(state: ChoiceState, choice: LibraryChoice, query: string): string[] {
  return filterSeries(state, query, (b) => fits(state, choice, b));
}
