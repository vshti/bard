/** Plan 7: what a book's details say. Pure, like `libraryView`. */
import type { Details } from '../app/hardcover';
import { isEbook, type Book, type DriveNode } from '../core/types';
import type { IndexEntry } from '../core/library/index';
import { addedAt } from './homeShelves';
import type { ProgressRecord } from '../core/sync/records';
import { dayText } from './bookStats';
import { bookStatusText, bookTotalMs, formatBytes, formatLeft, formatLength, orderedSeriesBooks, progressOf, type LibraryState } from './libraryView';

const dayFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'long', year: 'numeric' });

/** Names of the folders down to a book, and its own. Null where the tree doesn't have it. */
export function pathIn(root: DriveNode, id: string): string[] | null {
  if (root.id === id) return [root.name];
  for (const child of root.children ?? []) {
    const below = pathIn(child, id);
    if (below) return [root.name, ...below];
  }
  return null;
}

export interface Said {
  description: string;
  narrator: string;
  genres: string[];
  moods: string[];
  year: number | null;
}
/** What a book is about: what its files or the reader say of it, and else what Hardcover says. */
export function saidOf(entry: Pick<IndexEntry, 'meta'> | undefined, details: Details | null | undefined): Said {
  const { description, narrator, genres, moods, year } = entry?.meta ?? {};
  return {
    description: description ?? details?.description ?? '',
    narrator: narrator ?? details?.narrators?.join(', ') ?? '',
    genres: genres ?? details?.genres ?? [],
    moods: moods ?? details?.moods ?? [],
    year: year === undefined ? (details?.year ?? null) : year,
  };
}

/** Of an ebook its narration; '' while it isn't known. */
export function lengthText(entry: IndexEntry | undefined): string {
  if (entry?.ebook) return entry.ebook.narrated && entry.ebook.narrationMs ? `${formatLength(entry.ebook.narrationMs)} of narration` : '';
  const total = entry && !entry.unread ? bookTotalMs({ index: { [entry.bookId]: entry } }, entry.bookId) : 0;
  return total > 0 ? formatLength(total) : '';
}

/**
 * Where the reader is in it. `left`: of an audiobook under way, for the button that goes on with it. `finishedAt`: in
 * seconds, when it was finished as far as that was counted.
 */
export function placeText(book: Book, entry: IndexEntry | undefined, record: ProgressRecord | undefined, finishedAt?: number, now = Date.now()): { left: string; text: string } {
  const status = bookStatusText({ index: entry ? { [book.id]: entry } : {}, progress: record ? { [book.id]: record } : {} }, book);
  const length = lengthText(entry);
  if (record && !record.finished && record.bookPositionMs > 0 && !isEbook(book)) {
    const { ms, totalMs } = progressOf(entry, record);
    if (totalMs > 0) return { left: formatLeft(totalMs - ms), text: `${Math.min(99, Math.floor((ms / totalMs) * 100))}% of ${formatLength(totalMs)}` };
  }
  const day = record?.finished && finishedAt ? ` ${dayText(finishedAt, now)}` : '';
  return { left: '', text: [`${status}${day}`, length].filter(Boolean).join(' · ') };
}

/** The names and values of its file or files. `path`: '' while it isn't known. */
export function fileFacts(book: Book, entry: IndexEntry | undefined, path: string): Array<[string, string]> {
  const files = book.epub ? [book.epub] : book.parts;
  const kinds = [...new Set(files.map((f) => f.name.split('.').at(-1)!.toUpperCase()))].join(', ');
  const size = files.reduce((sum, f) => sum + f.size, 0);
  const added = addedAt(book);
  const { metadataJson, opf } = book.sidecars;
  const facts: Array<[string, string]> = [
    ['Kind', isEbook(book) ? (entry?.ebook?.narrated ? 'Ebook with narration' : 'Ebook') : 'Audiobook'],
    ['Files', `${files.length} ${files.length === 1 ? 'file' : 'files'}, ${kinds}`],
    ['Size', size > 0 ? formatBytes(size) : ''],
    ['Chapters', entry && entry.chapters.length > 1 ? String(entry.chapters.length) : ''],
    // Of a library that was listed before, the file's own day: `addedAt`.
    [files.some((f) => f.createdTime) ? 'Added' : 'File from', added > 0 ? dayFormat.format(added) : ''],
    ['In Drive', path],
    ['Details from', metadataJson ? 'metadata.json' : opf ? 'metadata.opf' : isEbook(book) ? 'the ebook' : 'the files'],
  ];
  return facts.filter(([, value]) => value !== '');
}

export const nameOf = (author: string | undefined): string => author?.trim().toLowerCase() ?? '';

/** So many covers in one row; a series has a page with all of them. */
const ROW = 30;

/** The other books of its series in their order, the nearest of a long one, and those of its author that aren't among them. */
export function relatedBooks(state: Pick<LibraryState, 'library' | 'index'>, book: Book): { series: Book[]; author: Book[] } {
  const inOrder = book.seriesId ? orderedSeriesBooks(state.library, book.seriesId) : [];
  const from = Math.max(0, Math.min(inOrder.findIndex((b) => b.id === book.id) - ROW / 2, inOrder.length - ROW - 1));
  const series = inOrder.filter((b) => b.id !== book.id).slice(from, from + ROW);
  const author = nameOf(state.index[book.id]?.meta.author);
  const shown = new Set([book.id, ...inOrder.map((b) => b.id)]);
  return {
    series,
    author: author === '' ? [] : Object.values(state.library.books).filter((b) => !shown.has(b.id) && nameOf(state.index[b.id]?.meta.author) === author).slice(0, ROW),
  };
}
