/**
 * The search inside all books whose text Bard has: ebooks, and audiobooks that were written down. What is on this device
 * is searched at once. The rest has to come from Drive first, and only when the listener asks for that.
 */
import { get, writable, type Readable } from 'svelte/store';
import { idle } from '../core/reading/bookText';
import { readWords, searchWords, type BookWords } from '../core/reading/bookWords';
import { keptKeyOf, NotOnDeviceError } from '../core/reading/ebookFiles';
import { toFilePlace, UNIT_MS } from '../core/reading/units';
import { partsKeyOf, type IndexEntry } from '../core/library/index';
import type { Place } from '../core/sync/place';
import { isEbook, type Book, type Library } from '../core/types';
import type { KeyValueStore } from '../platform/types';
import { UnreadableError, type Reading } from './reading';
import type { Spoken, SpokenText } from './spoken';

/** The texts of ebooks. Clear cache takes them away; they are read again. */
export const WORDS_PREFIX = 'book-words/';
/** Of one book. */
export const MOST_IN_BOOK = 200;
const SHORTEST = 2;
const TYPED_MS = 400;
/** So many letters stay in memory while one types on. */
const MOST_KEPT = 20_000_000;

export interface InsideHit {
  before: string;
  match: string;
  after: string;
  /** Its `bookPositionMs` is on the scale of a stored place. */
  place: Place;
  /** How far it goes in an ebook, and how much of the book comes before it, from 0 to 1. */
  units?: number;
  share?: number;
  /** The name of its chapter. */
  chapter: string;
}
export interface FoundBook {
  bookId: string;
  hits: InsideHit[];
}
export interface InsideState {
  query: string;
  /** `short`: too few letters to look for. */
  is: 'short' | 'searching' | 'done';
  /** In the order in which the books were last used. */
  found: FoundBook[];
  /** So many books were looked through. */
  searched: number;
  /** Their text isn't on this device. */
  notHere: string[];
  /** It is being fetched, and so much of it is done. */
  getting: { done: number; of: number } | null;
  /** The last try to get some of them failed. */
  failed: boolean;
}
export interface Inside extends Readable<InsideState> {
  /** Whether there is any book to look into. */
  hasBooks(): boolean;
  type(query: string): void;
  /** Gets what isn't here from Drive, book by book, and looks into it. Goes on while other screens show. */
  getRest(): Promise<void>;
  stopGetting(): void;
  /** Nobody looks any more: the texts leave the memory. What was found stays. */
  leave(): void;
  stop(): void;
}

export interface InsideDeps {
  local: KeyValueStore;
  reading: Pick<Reading, 'textOf'>;
  spoken: Pick<Spoken, 'books' | 'here' | 'textOf'>;
  /** Without the hidden ones. */
  shown: Readable<Library>;
  entries: Readable<Record<string, IndexEntry>>;
  lastUsed(bookId: string): string;
}

type Text = { words: BookWords; fileId: string } | { spoken: SpokenText };
const EMPTY: InsideState = { query: '', is: 'short', found: [], searched: 0, notHere: [], getting: null, failed: false };

export function createInside(deps: InsideDeps): Inside {
  const { local, reading, spoken, shown, entries } = deps;
  const state = writable<InsideState>(EMPTY);
  const change = (next: Partial<InsideState>): void => state.update((s) => ({ ...s, ...next }));
  /** Books that can't be read at all. */
  const mute = new Set<string>();

  const canSearch = (book: Book): boolean => !mute.has(book.id) && (isEbook(book) ? !get(entries)[book.id]?.ebook?.locked : get(spoken.books).has(book.id));
  const booksToSearch = (): Book[] =>
    Object.values(get(shown).books)
      .filter(canSearch)
      .map((book) => ({ book, at: deps.lastUsed(book.id) }))
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.book.title.localeCompare(b.book.title)))
      .map(({ book }) => book);

  // ---- their texts
  const kept = new Map<string, { key: string; text: Text; size: number }>();
  const sizeKept = (): number => [...kept.values()].reduce((sum, { size }) => sum + size, 0);

  async function ebookText(book: Book, fetches: boolean): Promise<Text | null> {
    const key = partsKeyOf(book);
    const { fileId } = book.epub!;
    const name = WORDS_PREFIX + book.id;
    const stored = await local.get<BookWords>(name).catch(() => undefined);
    if (stored?.v === 1 && stored.key === key) return { words: stored, fileId };
    if (!fetches && (await keptKeyOf(local, book.id)) !== key) return null;
    const { files, chapters, toc } = await reading.textOf(book.id, { aside: true });
    const words: BookWords = {
      v: 1,
      key,
      chapters: await readWords(files, get(chapters).list, idle, (err) => err instanceof NotOnDeviceError),
      toc: get(toc).map(({ title, place }) => ({ title, place })),
    };
    await local.set(name, words).catch(() => {}); // no room: it is read again the next time
    return { words, fileId };
  }

  /** Null: it isn't on this device, or can't be had now. */
  async function textOf(book: Book, fetches: boolean, here?: ReadonlySet<string>): Promise<Text | null> {
    const key = isEbook(book) ? partsKeyOf(book) : '';
    const known = kept.get(book.id);
    if (known && known.key === key) return known.text;
    try {
      let text: Text | null = null;
      if (isEbook(book)) text = await ebookText(book, fetches);
      else if (fetches || here?.has(book.id)) {
        const written = await spoken.textOf(book.id);
        if (written) text = { spoken: written.text };
        else mute.add(book.id);
      }
      if (text) {
        const size = 'words' in text ? text.words.chapters.reduce((sum, c) => sum + c.text.length, 0) : text.spoken.chapters.reduce((sum, c) => sum + c.units, 0);
        if (sizeKept() + size <= MOST_KEPT) kept.set(book.id, { key, text, size });
      }
      return text;
    } catch (err) {
      if (err instanceof UnreadableError && err.why !== 'offline') mute.add(book.id);
      return null;
    }
  }

  function look(book: Book, text: Text, query: string): InsideHit[] {
    if ('spoken' in text) {
      return text.spoken.search(query).map(({ before, match, after, bookMs, sentence }) => ({
        before, match, after,
        place: { partFileId: book.parts[sentence.file]?.fileId, partOffsetMs: sentence.beginMs, bookPositionMs: bookMs },
        chapter: text.spoken.chapters[sentence.place.chapter]?.title ?? '',
      }));
    }
    const { words, fileId } = text;
    const total = words.chapters.reduce((sum, c) => sum + c.units, 0) * UNIT_MS;
    return searchWords(words, query, MOST_IN_BOOK).map(({ before, match, after, place, units }) => {
      const at = toFilePlace(place, fileId, words.chapters);
      return {
        before, match, after, units,
        place: at,
        share: total > 0 ? at.bookPositionMs / total : 0,
        chapter: words.toc.filter((t) => t.place.chapter < place.chapter || (t.place.chapter === place.chapter && t.place.unit <= place.unit)).at(-1)?.title ?? '',
      };
    });
  }

  // ---- searching
  let run = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** As they were sorted: what is found late goes where it belongs. */
  let order: string[] = [];

  function add(book: Book, text: Text, query: string): void {
    const hits = look(book, text, query);
    state.update((s) => ({
      ...s,
      searched: s.searched + 1,
      notHere: s.notHere.filter((id) => id !== book.id),
      found: hits.length === 0 ? s.found : [...s.found, { bookId: book.id, hits }].sort((a, b) => order.indexOf(a.bookId) - order.indexOf(b.bookId)),
    }));
  }

  async function search(): Promise<void> {
    const mine = ++run;
    const { query } = get(state);
    const here = await spoken.here().catch(() => new Set<string>());
    const books = booksToSearch();
    order = books.map((b) => b.id);
    for (const book of books) {
      if (mine !== run) return;
      const text = await textOf(book, false, here);
      if (mine !== run) return;
      if (text) add(book, text, query);
      else if (!mute.has(book.id)) state.update((s) => ({ ...s, notHere: [...s.notHere, book.id] }));
      await idle();
    }
    if (mine === run) change({ is: 'done' });
  }

  let getting = 0;
  return {
    subscribe: state.subscribe,
    hasBooks: () => Object.values(get(shown).books).some(canSearch),

    type(query) {
      clearTimeout(timer);
      run++;
      const isLong = query.trim().length >= SHORTEST;
      change({ query, found: [], searched: 0, notHere: [], failed: false, is: isLong ? 'searching' : 'short' });
      if (isLong) timer = setTimeout(() => void search(), TYPED_MS);
    },

    async getRest() {
      if (get(state).getting) return;
      const mine = ++getting;
      const ids = get(state).notHere;
      let failed = false;
      for (const [done, id] of ids.entries()) {
        if (mine !== getting) return;
        change({ getting: { done, of: ids.length }, failed: false });
        const book = get(shown).books[id];
        const text = book && (await textOf(book, true));
        if (text) {
          // Of other words by now: the search that runs for them finds it here, or has passed it by.
          if (get(state).notHere.includes(id)) add(book, text, get(state).query);
        } else if (book && !mute.has(id)) failed = true;
        else state.update((s) => ({ ...s, notHere: s.notHere.filter((other) => other !== id) }));
      }
      if (mine === getting) change({ getting: null, failed });
    },

    stopGetting() {
      getting++;
      change({ getting: null });
    },

    leave: () => kept.clear(),

    stop() {
      clearTimeout(timer);
      run++;
      getting++;
    },
  };
}
