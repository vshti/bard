/**
 * The search over the whole library, the same in the title bar of the Windows app and in the panel that every other
 * Bard has (`SearchPanel`): what is typed, what it finds, and what a choice opens.
 */
import { fromStore } from 'svelte/store';
import type { BookMark } from '../app/services';
import { isHeard } from '../core/reading/units';
import { isEbook } from '../core/types';
import { bookmarkHits, quickSearch, type MarkHit } from './libraryView';
import { EVERYTHING } from './libraryChoice';
import { downloadedIds, getAppContext, indexEntries, markToShow, openAndShow, countedProgress, showDetails, shownLibrary, type Book } from './stores/app';
import { libraryChoice, librarySearch } from './stores/libraryChoice';

export type Hit = { key: string } & (
  | { kind: 'series'; id: string }
  | { kind: 'author'; name: string; count: number }
  | { kind: 'book'; book: Book }
  | { kind: 'all'; count: number }
  | ({ kind: 'mark' } & MarkHit)
  | { kind: 'inside' }
);

const library = fromStore(shownLibrary);
const index = fromStore(indexEntries);
const progress = fromStore(countedProgress);
const downloaded = fromStore(downloadedIds);

/** Whether the text of any book can be searched for that. */
export const canSearchInside = (query: string): boolean => query.trim().length > 1 && !!getAppContext()?.inside?.hasBooks();
export function searchInside(query: string): void {
  getAppContext()?.inside?.type(query.trim());
  location.hash = '#/inside';
}

export class Finder {
  open = $state(false);
  query = $state('');
  private at = $state(0);
  private marks = $state.raw<BookMark[]>([]);

  readonly hits = $derived.by((): Hit[] => {
    if (!this.open) return [];
    const state = { library: library.current, index: index.current, progress: progress.current, downloaded: downloaded.current };
    const found = quickSearch(state, this.query);
    return [
      ...found.series.map((id) => ({ key: `series:${id}`, kind: 'series' as const, id })),
      ...found.authors.map((a) => ({ key: `author:${a.name}`, kind: 'author' as const, ...a })),
      ...found.books.map((book) => ({ key: book.id, kind: 'book' as const, book })),
      ...(found.more ? [{ key: 'all', kind: 'all' as const, count: found.more }] : []),
      ...bookmarkHits(state, this.marks, this.query).map((m) => ({ key: `mark:${m.mark.id}`, kind: 'mark' as const, ...m })),
      ...(canSearchInside(this.query) ? [{ key: 'inside', kind: 'inside' as const }] : []),
    ];
  });
  readonly active = $derived(this.hits[Math.min(this.at, this.hits.length - 1)]);

  start(): void {
    if (!this.open) void this.loadMarks();
    this.open = true;
    this.at = 0;
  }

  end(): void {
    this.open = false;
    this.query = '';
  }

  /** Other words: the first of what they find. */
  typed(): void {
    this.at = 0;
  }

  point(i: number): void {
    this.at = i;
  }

  /** The arrows, round at the ends. */
  step(by: 1 | -1): void {
    const { length } = this.hits;
    if (length) this.at = (Math.min(this.at, length - 1) + by + length) % length;
  }

  /** Close the search first: it has the focus. */
  choose(hit: Hit, query = this.query): void {
    if (hit.kind === 'series') location.hash = `#/series/${encodeURIComponent(hit.id)}`;
    else if (hit.kind === 'book') showDetails(hit.book.id);
    else if (hit.kind === 'mark') this.goToMark(hit);
    else if (hit.kind === 'inside') searchInside(query);
    else {
      libraryChoice.set(EVERYTHING);
      librarySearch.set(hit.kind === 'author' ? hit.name : query.trim());
      location.hash = '#/library';
    }
  }

  private goToMark({ book, mark }: MarkHit): void {
    if (!isEbook(book) || isHeard(mark)) return void openAndShow(book, { as: 'listen', at: mark });
    markToShow.set({ bookId: book.id, mark });
    void openAndShow(book, { as: 'read' });
  }

  /** What this device has at once, and then what others have made. */
  private async loadMarks(): Promise<void> {
    const services = getAppContext()?.services;
    if (!services?.everyBookmark) return;
    try {
      this.marks = await services.everyBookmark();
      this.marks = await services.everyBookmark({ alsoDrive: true });
    } catch {
      // Without a connection: those of this device.
    }
  }
}
