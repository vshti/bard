/** Plan 1.6 Task 3: what the edit sheet needs to know of a book. Pure. */
import { plainText } from '../core/hardcover/details';
import { applyToEntry, chapterKey, DETAIL_FIELDS, editedCover, chapterNamedAfterBook, editedNames, type BookEdits, type SeriesRef } from '../core/library/edits';
import type { IndexEntry } from '../core/library/index';
import { naturalCompare } from '../core/library/naturalSort';
import { isEbook, type BookMeta, type Library } from '../core/types';
import { bareEntry } from './shownBooks';

export type DetailField = (typeof DETAIL_FIELDS)[number];

export interface BookForEdit {
  ebook: boolean;
  /** `original` is what Bard shows without the edit. */
  title: { original: string; current: string };
  /** '' = no author. */
  author: { original: string; current: string };
  series: { original: SeriesRef | null; current: SeriesRef | null };
  seriesIndex: { original: number | null; current: number | null };
  /**
   * What the book is about, as text to type in; lists have commas. `file`: what its files say. `own`: that, or the
   * edit. Null where there is none, so what Hardcover says shows; '' where an edit says there is nothing.
   */
  details: Record<DetailField, { file: string | null; own: string | null }>;
  coverEdited: boolean;
  /** Plan 4.3: of a narrated ebook, for the player: whether it has one of its own. */
  audioCover?: { edited: boolean };
  /** Every series that shows now, and the book's original one. Nested ones as `Fantasy › Woodland`. */
  seriesOptions: Array<{ id: string; label: string; title: string; topLevel: boolean }>;
  /**
   * Null when the book was never read and can't be read right now. `original`
   * is the name without a chapter edit, but with the title as it is saved now
   * (see `onlyChapter`). Two chapters at one time share a `key`. An ebook's
   * list is empty.
   */
  chapters: Array<{ key: string; startMs: number; original: string; current: string }> | null;
  /**
   * Set when the only chapter is called after the book: an edited title is its
   * name too. `unedited`: its name while the title isn't edited, which is the
   * title in the tags or the file's. `named`: it was given a name of its own,
   * which stays whatever the title is, even one that equals `original`.
   */
  onlyChapter: { unedited: string; named: boolean } | null;
}

function seriesOf(lib: Library, bookId: string): SeriesRef | null {
  const s = lib.series[lib.books[bookId]?.seriesId ?? ''];
  return s ? { id: s.id, title: s.title } : null;
}

/** The titles from the top level down to this series. */
function pathOf(lib: Library, seriesId: string): string[] {
  const path: string[] = [];
  const seen = new Set<string>();
  for (let s = lib.series[seriesId]; s && !seen.has(s.id); s = lib.series[s.parentSeriesId ?? '']) {
    seen.add(s.id);
    path.unshift(s.title);
  }
  return path;
}

/** Name by name, so a series comes right after the one around it. */
function comparePaths(a: string[], b: string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = naturalCompare(a[i]!, b[i]!);
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

function seriesOptions(raw: Library, shown: Library, own: SeriesRef | null): BookForEdit['seriesOptions'] {
  const from = Object.keys(shown.series).map((id) => ({ id, lib: shown }));
  // Emptied by the edits, it no longer shows; but it can be gone back to.
  if (own && !shown.series[own.id]) from.push({ id: own.id, lib: raw });
  return from
    .map(({ id, lib }) => ({ series: lib.series[id]!, path: pathOf(lib, id) }))
    .sort((a, b) => comparePaths(a.path, b.path))
    .map(({ series: s, path }) => ({ id: s.id, label: path.join(' › '), title: s.title, topLevel: s.parentSeriesId === null }));
}

function detailText(meta: BookMeta, field: DetailField): string | null {
  const v = meta[field];
  if (v === undefined) return null;
  if (field === 'description') return plainText(v);
  return Array.isArray(v) ? v.join(', ') : v === null ? '' : String(v).trim();
}

export function bookForEdit(
  bookId: string,
  from: {
    /** Without the edits, and an ebook with its own title. */
    raw: Library;
    shown: Library;
    entry: IndexEntry | undefined;
    edits: BookEdits | undefined;
    /** Of `audioCoverId`. */
    audioEdits?: BookEdits;
    /** The entry is a guess that a reading will replace, so its chapters are not to be named. */
    provisional: boolean;
  },
): BookForEdit {
  const { raw, shown, edits } = from;
  const book = raw.books[bookId]!;
  const entry = from.entry ?? bareEntry(bookId, book.title);
  const now = applyToEntry(entry, edits, book.title);
  const unnamed = applyToEntry(entry, edits && { ...edits, chapters: undefined }, book.title);
  const known = from.entry !== undefined && !from.provisional;
  const unedited = known ? chapterNamedAfterBook(entry, book.title) : null;
  const series = { original: seriesOf(raw, bookId), current: seriesOf(shown, bookId) };
  return {
    ebook: isEbook(book),
    // The library's, not the metadata's: that is what tiles and the player show.
    title: { original: book.title, current: shown.books[bookId]?.title ?? book.title },
    author: { original: entry.meta.author ?? '', current: now.meta.author ?? '' },
    series,
    // As above: this is the number the series page shows and sorts by.
    seriesIndex: { original: book.seriesIndex, current: shown.books[bookId]?.seriesIndex ?? null },
    details: Object.fromEntries(
      DETAIL_FIELDS.map((field) => [field, { file: detailText(entry.meta, field) || null, own: detailText(now.meta, field) }]),
    ) as BookForEdit['details'],
    coverEdited: editedCover(edits) !== '',
    ...(from.entry?.ebook?.narrated ? { audioCover: { edited: editedCover(from.audioEdits) !== '' } } : {}),
    seriesOptions: seriesOptions(raw, shown, series.original),
    chapters:
      known
        ? entry.chapters.map(({ startMs }, i) => ({
            key: chapterKey(entry, i),
            startMs,
            original: unnamed.chapters[i]!.title,
            current: now.chapters[i]!.title,
          }))
        : null,
    onlyChapter: unedited === null ? null : { unedited, named: editedNames(entry, edits)[0] !== undefined },
  };
}
