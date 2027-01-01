/** Chapters for audiobooks that have none, from their text: by themselves once a book is written down, and when they are asked for. */
import { derived, get, type Readable } from 'svelte/store';
import { hasNoChapters, type AllFound } from '../core/library/foundChapters';
import { needsReading, type IndexEntry } from '../core/library/index';
import { findChapters, type EbookContents } from '../core/spoken/headings';
import type { Transcript } from '../core/spoken/record';
import type { FoundStore } from '../core/sync/foundStore';

/** `own`: the book has chapters. `new`: nobody has looked yet. `off`: the listener took them away. */
export type FoundState = { is: 'own' | 'new' | 'none' | 'off' } | { is: 'found'; count: number };

/** What a whole text is looked through with. */
export interface Heard {
  text: Transcript;
  ebook: EbookContents | null;
}

export interface ChapterFinder {
  of(bookId: string): Readable<FoundState>;
  /** Resolves with how many there are. Rejects when the text isn't whole, can't be had, or nothing can be stored. */
  find(bookId: string): Promise<number>;
  /** The book is as it was. */
  remove(bookId: string): Promise<void>;
  /** A book was written down, or its names corrected. Never rejects. */
  heard(bookId: string, heard: Heard): Promise<void>;
  /** Looks through the books that were written down before Bard could do this. Never rejects. */
  catchUp(): Promise<void>;
}

export function createChapterFinder(deps: {
  store: FoundStore;
  found: Readable<AllFound>;
  /** As the files are: without the edits, and without what was found. */
  entry(bookId: string): IndexEntry | undefined;
  /** Changes whenever `entry` may. */
  entries: Readable<unknown>;
  /** The listener gave names to its chapters. */
  isNamed(bookId: string): boolean;
  /** Null: not written down to its end. */
  textOf(bookId: string): Promise<Heard | null>;
  written: Readable<ReadonlySet<string>>;
  send(): void;
}): ChapterFinder {
  const { store, found } = deps;
  const isBare = (bookId: string): boolean => {
    const entry = deps.entry(bookId);
    return !!entry && !needsReading(entry) && hasNoChapters(entry);
  };

  async function look(bookId: string, { text, ebook }: Heard): Promise<number> {
    const files = findChapters(text, ebook) ?? {};
    await store.change(bookId, { files });
    deps.send();
    return Object.values(files).reduce((sum, list) => sum + list.length, 0);
  }
  async function byItself(bookId: string, heard: () => Promise<Heard | null>): Promise<void> {
    if (!isBare(bookId) || deps.isNamed(bookId) || get(found).books[bookId]?.isOff) return;
    try {
      const it = await heard();
      if (it) await look(bookId, it);
    } catch (err) {
      console.warn('bard chapters: could not look for them:', err);
    }
  }

  return {
    of: (bookId) =>
      derived([found, deps.entries], ([all]): FoundState => {
        const entry = deps.entry(bookId);
        if (!entry || !hasNoChapters(entry)) return { is: 'own' };
        const its = all.books[bookId];
        if (!its) return { is: 'new' };
        const count = Object.values(its.files).reduce((sum, list) => sum + list.length, 0);
        return its.isOff ? { is: 'off' } : count ? { is: 'found', count } : { is: 'none' };
      }),
    async find(bookId) {
      const heard = await deps.textOf(bookId);
      if (!heard) throw new Error('not written down');
      return look(bookId, heard);
    },
    async remove(bookId) {
      await store.change(bookId, { files: {}, isOff: true });
      deps.send();
    },
    heard: (bookId, heard) => byItself(bookId, () => Promise.resolve(heard)),
    async catchUp() {
      for (const bookId of get(deps.written)) if (!get(found).books[bookId]) await byItself(bookId, () => deps.textOf(bookId));
    },
  };
}
