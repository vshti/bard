/**
 * An ebook that is open for reading (plan 4.2 Task 4): its files, its chapters
 * and their lengths, and the place in it. One at a time. What shows it is
 * `ui/reader/bookView.ts`.
 */
import { get, readable, writable, type Readable } from 'svelte/store';
import { chapterBody, countChapters, guessChapters, idle, plainText } from '../core/reading/bookText';
import { bookSource } from '../core/reading/bookSource';
import { dropEbook, NoRoomError, NotOnDeviceError, openEbookFiles, sizeOfTexts, type EbookFiles } from '../core/reading/ebookFiles';
import { buildNarration, Narration, type NarrationTable, type Sentence } from '../core/reading/narration';
import { pairedTable, withLengths, type SoundFile } from '../core/pairing/table';
import type { ChapterText } from '../core/pairing/align';
import { heldIn, ReadingPlace } from '../core/reading/readingPlace';
import { partsOf, textIn, textsIn, UNIT_MS, unitsBefore, type Chapter, type TextPlace } from '../core/reading/units';
import { noteFrom, type Note } from '../core/reading/notes';
import { driveRangeReader, type RangeReader } from '../core/media/rangeReader';
import type { DriveClient } from '../core/drive/driveClient';
import { inTime } from '../core/drive/timeLimit';
import { partsKeyOf, type IndexEntry, type LibraryIndex } from '../core/library/index';
import type { BookParts, FilePlace } from '../core/sync/place';
import type { SyncEngine } from '../core/sync/syncEngine';
import type { Book } from '../core/types';
import type { KeyValueStore } from '../platform/types';
import type { EPUB, TocEntry } from '../vendor/foliate-js/epub';
import type { BookToTell } from './explain';

export interface TocItem {
  title: string;
  /** 0 for the outermost. */
  level: number;
  /** Where it leads, for `placeOf`. */
  href: string;
  /** The chapter's start until the text has been counted. */
  place: TextPlace;
  /** It leads into a chapter, and `place` doesn't say where yet. */
  isLoose?: boolean;
}

export interface OpenedBook {
  book: Book;
  files: EbookFiles;
  /** The engine's own book, only for `bookView`. */
  engine: unknown;
  /** `counted`: the lengths are the real ones, not guessed by the files' sizes. */
  chapters: Readable<{ list: Chapter[]; counted: boolean }>;
  toc: Readable<TocItem[]>;
  place: ReadingPlace;
  /** Where the reader was, or null for the first page. */
  start: FilePlace | null;
  /** Where an address inside the book leads; null when it isn't in the book, or not here. */
  placeOf(href: string): Promise<TextPlace | null>;
  /** The note that a link's mark leads to; null when the link is no note's, or better followed. */
  noteAt(link: Element, href: string): Promise<Note | null>;
  /** The heading that a page belongs to: the last one before it in its chapter, or the first on it. */
  headingOf(from: TextPlace, end: TextPlace): Promise<string | null>;
  close(): void;
}

/** An audiobook that is the voice of an ebook. */
export interface OtherVoice {
  /** Another one when its files are others, or are put together in another way. */
  key: string;
  /** How long its files are, as far as this is known. */
  parts(): ReadonlyArray<{ fileId: string; durationMs: number }>;
  /** What is said in it. Rejects with `UnreadableError`: `offline`, or `silent` when nobody has written it down. */
  sounds(): Promise<SoundFile[]>;
}

/** Why a book can't be opened. `other`: the audiobook that shall be its voice says something else. */
export type Unreadable = 'offline' | 'damaged' | 'fixed' | 'protected' | 'gone' | 'silent' | 'other';
export class UnreadableError extends Error {
  constructor(readonly why: Unreadable) {
    super(`This book can't be read: ${why}`);
    this.name = 'UnreadableError';
  }
}

export interface Reading {
  /**
   * Opens the book, from this device when it is kept here. `goTo` shows a place
   * and rejects when that can't be done. Rejects with `UnreadableError`.
   */
  open(bookId: string, goTo: (p: FilePlace) => Promise<void>): Promise<OpenedBook>;
  /**
   * Plan 4.3: the narration of a book, open or not: made the first time it is asked for on this device, which reads all
   * of the book's text and can take a while. Rejects with `UnreadableError`, `silent` when there is nothing to hear.
   */
  narrationOf(bookId: string): Promise<Narration>;
  /** The same if it is at hand already. */
  heard(bookId: string): Narration | undefined;
  /** Plan 6.3: what these sentences say. Rejects with `UnreadableError`. */
  wordsOf(bookId: string, sentences: Sentence[]): Promise<string[]>;
  /** What all of them say, in the order of the narration. It reads the whole book. Rejects with `UnreadableError`. */
  allWords(bookId: string): Promise<string[]>;
  /**
   * Plan 4.5: keeps the texts, fonts and pictures of a book on this device; `narration`: the table of its narration too.
   * Resolves with which version it was, and its size. Rejects with `UnreadableError`, `NoRoomError`, and the signal's reason.
   */
  keep(bookId: string, how: { signal: AbortSignal; narration: boolean; onProgress(done: number, total: number): void }): Promise<{ key: string; bytes: number }>;
  /** The text of a book that isn't opened, with its chapters and their names: for the story of an earlier one. Rejects with `UnreadableError`. `aside`: as for `openEbookFiles`. */
  textOf(bookId: string, how?: { aside?: boolean }): Promise<BookToTell>;
  /** How much that would be, if Drive or this device can say it. */
  sizeOf(bookId: string): Promise<number>;
  isOpen(bookId: string): boolean;
  /** On the page is a version from before the one that Drive has by now. */
  showsOlder(bookId: string): boolean;
  /** The files of the book by which its places are told apart, if they are known: for the sync engine. */
  partsOf(bookId: string): BookParts | undefined;
  /** The device woke, or Bard came back on the screen. */
  woke(): void;
  asleep(): void;
  /**
   * Plan 4.5: Bard has left the screen of the phone, and the native part has the place from now on. Resolves once the
   * page's own is stored. `back`: it has given it back.
   */
  away(): Promise<void>;
  back(): Promise<void>;
  online(): void;
  /** A page that was turned here without a connection, and that nobody is asked about. */
  heldOf(bookId: string): Promise<{ place: FilePlace; at: string } | null>;
  close(): void;
}

export interface ReadingDeps {
  local: KeyValueStore;
  drive: Pick<DriveClient, 'getFile' | 'readRange' | 'reachable'>;
  sync: SyncEngine;
  index: Pick<LibraryIndex, 'setTextLength' | 'all'>;
  rawBook(bookId: string): Book | undefined;
  rawEntry(bookId: string): IndexEntry | undefined;
  addEntry(entry: IndexEntry): void;
  /** What the library shows as the place in the book. */
  known(bookId: string): FilePlace | undefined;
  follow(): boolean;
  now(): number;
  flush(): Promise<void>;
  /** Whether its narration plays: then the place is the voice's. */
  isSpoken?(bookId: string): boolean;
  /** Playing or not: its narration stays at hand. */
  isInPlayer?(bookId: string): boolean;
  /** Plan 4.5: Bard is off the screen, or has only just come back: the place is the native part's. */
  isAway?(): boolean;
  /** Before its place is looked up: what the player still has to store. */
  beforeStart?(bookId: string): Promise<void>;
  /** Plan 4.5: a page is held on this device, or no longer. */
  onHeld?(): void;
  onClosed?(): void;
  /** The audiobook that is its voice, of an ebook that has none inside. */
  voiceOf?(bookId: string): OtherVoice | null;
  /** A narration was read. */
  onNarration?(bookId: string, narration: Narration): void;
}

/** After a lost connection the rest of the book is fetched again at the next sign of one, or this much later. */
const FETCH_AGAIN_MS = 60_000;
/** For a quarter of a megabyte at most, or the file's name and size. */
const ANSWER_MS = 20_000;
/** After no answer in that time. */
const DEAF_MS = 5_000;

export function createReading(deps: ReadingDeps): Reading {
  /** Until then nothing is asked: each of a chapter's pictures would wait for as long again. */
  let deafUntil = 0;
  /** From Drive, or not at all: chapters load one after another, so one that never came would hold up all others. */
  async function asked<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const left = deafUntil - deps.now();
    if (left > 0 && left <= DEAF_MS) throw new NotOnDeviceError(); // more would be a clock that was set back
    return inTime((signal) => {
      signal.addEventListener('abort', () => (deafUntil = deps.now() + DEAF_MS));
      return work(signal);
    }, ANSWER_MS);
  }

  let open: { bookId: string; found: Found; place: ReadingPlace; parts(): BookParts; close(): void; fetchRest(): void } | null = null;

  /** The library may list an older file, or none of its size. */
  const readerOf = (fileId: string) => async (): Promise<RangeReader> => {
    const { size } = await asked(() => deps.drive.getFile(fileId));
    const drive = { readRange: (id: string, at: number, length: number) => asked((signal) => deps.drive.readRange(id, at, length, signal)) };
    return driveRangeReader(drive, { id: fileId, size: Number(size ?? 0) });
  };

  async function find(bookId: string, aside = false): Promise<Found> {
    const book = deps.rawBook(bookId);
    if (!book?.epub) throw new UnreadableError('gone');
    if (deps.rawEntry(bookId)?.ebook?.locked === 'protected') throw new UnreadableError('protected');
    const { fileId } = book.epub;
    let files: EbookFiles;
    let engine: EPUB;
    try {
      const { EPUB } = await import('../vendor/foliate-js/epub');
      files = await openEbookFiles(
        { local: deps.local, reader: readerOf(fileId), now: deps.now },
        { id: bookId, key: partsKeyOf(book) },
        { aside },
      );
      engine = await new EPUB(bookSource(files)).init();
    } catch (err) {
      throw new UnreadableError(err instanceof NotOnDeviceError ? 'offline' : 'damaged');
    }
    if (engine.rendition?.layout === 'pre-paginated') throw new UnreadableError('fixed');
    if (!engine.sections.some((s) => s.linear !== 'no')) throw new UnreadableError('damaged');
    oneLoadAtATime(engine);
    const sections = engine.sections.map((s) => ({ path: s.id, aside: s.linear === 'no' }));
    return { book, files, engine, sections, placeOf: placesIn(files, engine, sections) };
  }

  async function openBook(bookId: string, goTo: (p: FilePlace) => Promise<void>): Promise<OpenedBook> {
    const found = await find(bookId);
    const { book, files, engine, sections, placeOf } = found;
    const { fileId } = book.epub!;
    const kept = keptChapters(found);
    const chapters = writable(kept ? { list: kept, counted: true } : { list: guessChapters(files, sections), counted: false });
    const parts = (): BookParts => {
      const { list, counted } = get(chapters);
      return partsOf(fileId, list, counted);
    };

    const headingOf = async (from: TextPlace, end: TextPlace): Promise<string | null> => {
      const body = await chapterBody(files, sections[from.chapter]!.path).catch(() => null);
      let name: string | null = null;
      for (const h of body?.querySelectorAll('h1,h2,h3,h4,h5,h6') ?? []) {
        const unit = unitsBefore(body!, h, 0);
        if (unit > from.unit && (name || unit >= end.unit)) break;
        name = h.textContent?.replace(/\s+/g, ' ').trim().slice(0, 200) || name;
      }
      return name;
    };

    const place = new ReadingPlace({
      sync: deps.sync,
      local: deps.local,
      bookId,
      follow: deps.follow,
      parts,
      goTo,
      reachable: (signal) => deps.drive.reachable(signal),
      now: deps.now,
      onHeld: deps.onHeld,
    });
    await deps.beforeStart?.(bookId);
    const begunAway = deps.isAway?.() ?? false;
    const start = await place.start(deps.known(bookId), { resting: begunAway || (deps.isSpoken?.(bookId) ?? false) });

    // ---- in the background: the lengths, then the rest of the book for reading without a connection
    const closing = new AbortController();
    const contents = tocOf(engine, sections.length);
    /** Whether the contents have their names; without any, the chapters go by their first headings. */
    let named = contents.length > 0;
    const toc = writable<TocItem[]>(
      named ? contents : numbered(sections),
    );
    let fetching = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    const fetchRest = async (): Promise<void> => {
      if (fetching || closing.signal.aborted) return;
      fetching = true;
      clearTimeout(again);
      try {
        if (!get(chapters).counted) {
          const list = await countChapters(files, sections, closing.signal);
          await files.rememberChapters(list);
          chapters.set({ list, counted: true });
        }
        tellLength(book, get(chapters).list);
        // Entries that lead into the middle of a chapter, by chapter, so that each is read once.
        const items = get(toc);
        if (items.some((i) => i.href.includes('#'))) {
          const found: TocItem[] = [];
          for (const item of items) {
            closing.signal.throwIfAborted();
            const place = item.href.includes('#') ? await placeOf(item.href) : null;
            const { isLoose: _, ...known } = item;
            found.push(place ? { ...known, place } : item);
          }
          toc.set(found);
        }
        if (!named) {
          named = true;
          for (const item of get(toc)) {
            closing.signal.throwIfAborted();
            const heading = (await chapterBody(files, sections[item.place.chapter]!.path).catch(() => null))?.querySelector('h1,h2,h3')?.textContent;
            const title = heading?.replace(/\s+/g, ' ').trim().slice(0, 200);
            if (title) toc.update((all) => all.map((i) => (i.href === item.href ? { ...i, title } : i)));
          }
        }
        await files.keep(closing.signal);
      } catch {
        if (!closing.signal.aborted) again = setTimeout(() => void fetchRest(), FETCH_AGAIN_MS);
      } finally {
        fetching = false;
      }
    };

    const mine = {
      bookId,
      found,
      place,
      parts,
      fetchRest: () => void fetchRest(),
      close(): void {
        if (closing.signal.aborted) return;
        closing.abort();
        clearTimeout(again);
        place.stop();
        engine.destroy();
        if (open === mine) open = null;
        void deps.flush();
        deps.onClosed?.();
      },
    };
    open?.close();
    open = mine;
    if (begunAway && !deps.isAway?.()) void back();
    void fetchRest();
    return { book, files, engine, chapters, toc, place, start, placeOf, noteAt: notesIn(files, engine, found.sections), headingOf, close: mine.close };
  }

  /** Counts how often Bard has left the screen or come back. */
  let visits = 0;
  /** Not while its narration plays: then the voice has the place. */
  async function back(): Promise<void> {
    visits++;
    if (open && !deps.isSpoken?.(open.bookId)) await open.place.takeBack(undefined, { follow: true });
  }

  // ---- the narration (plan 4.3): of the book asked for last, and of the one that plays
  const narrated = new Map<string, { key: string; at: Narration | null; coming: Promise<Narration> }>();
  const versionOf = (bookId: string): string => {
    const book = deps.rawBook(bookId);
    return book ? partsKeyOf(book) : '';
  };
  /** Of its text and its voice. */
  const keyOf = (bookId: string): string => {
    const voice = deps.voiceOf?.(bookId);
    return voice ? `${versionOf(bookId)} ${voice.key}` : versionOf(bookId);
  };
  const heard = (bookId: string): Narration | undefined => {
    const n = narrated.get(bookId);
    return (n?.key === keyOf(bookId) && n.at) || undefined;
  };

  async function keep(bookId: string, { signal, narration, onProgress }: Parameters<Reading['keep']>[1]): Promise<{ key: string; bytes: number }> {
    const found = await find(bookId);
    const { book, files, engine, sections } = found;
    try {
      signal.throwIfAborted();
      const bytes = await files.keepAll(signal, onProgress);
      if (!keptChapters(found)) {
        const chapters = await countChapters(files, sections, signal);
        await files.rememberChapters(chapters);
        tellLength(book, chapters);
      }
      if (narration && (deps.rawEntry(bookId)?.ebook?.narrated || deps.voiceOf?.(bookId))) {
        await readNarration(bookId).catch((err: unknown) => {
          // It can be read all the same.
          if (!(err instanceof UnreadableError) || err.why === 'offline') throw err;
        });
      }
      signal.throwIfAborted();
      return { key: partsKeyOf(book), bytes };
    } catch (err) {
      if (signal.aborted || err instanceof UnreadableError || err instanceof NoRoomError) throw err;
      throw new UnreadableError(err instanceof NotOnDeviceError ? 'offline' : 'damaged');
    } finally {
      engine.destroy();
    }
  }

  async function textOf(bookId: string, { aside = false } = {}): Promise<BookToTell> {
    const found = await find(bookId, aside);
    const { book, files, engine, sections, placeOf } = found;
    try {
      let list = keptChapters(found);
      if (!list) {
        list = await countChapters(files, sections, new AbortController().signal);
        await files.rememberChapters(list).catch(() => {}); // counted again the next time
        tellLength(book, list);
      }
      const toc: TocItem[] = [];
      for (const item of tocOf(engine, sections.length)) {
        const { isLoose: _, ...known } = item;
        const place = item.href.includes('#') ? await placeOf(item.href) : null;
        toc.push(place ? { ...known, place } : item);
      }
      const items = toc.length ? toc : numbered(sections);
      const said = [engine.metadata?.language].flat()[0];
      return { book, files, chapters: readable({ list, counted: true }), toc: readable(items), language: typeof said === 'string' ? said : '' };
    } catch (err) {
      throw new UnreadableError(err instanceof NotOnDeviceError ? 'offline' : 'damaged');
    } finally {
      engine.destroy();
    }
  }

  async function readNarration(bookId: string): Promise<Narration> {
    const isOpen = open?.bookId === bookId ? open.found : null;
    const found = isOpen && partsKeyOf(isOpen.book) === versionOf(bookId) ? isOpen : await find(bookId);
    const voice = deps.voiceOf?.(bookId) ?? null;
    const { book, files, engine, sections, placeOf } = found;
    try {
      // Its sound would be looked for at the places of the older version.
      if (files.isOld) throw new NotOnDeviceError();
      let table: NarrationTable | null | undefined = await files.narration();
      const isFit = table?.of === voice?.key && table?.chapters.length === sections.length && table.chapters.every((c, i) => c.path === sections[i]!.path);
      if (!isFit) {
        const { signal } = new AbortController();
        let chapters = keptChapters(found);
        if (!chapters) {
          chapters = await countChapters(files, sections, signal);
          await files.rememberChapters(chapters);
        }
        const toc: Array<{ title: string; place: TextPlace }> = [];
        for (const { title, href, place } of tocOf(engine, sections.length)) {
          toc.push({ title, place: href.includes('#') ? ((await placeOf(href)) ?? place) : place });
        }
        if (voice) {
          const sounds = await voice.sounds();
          const texts: Array<ChapterText | null> = [];
          for (const { path, units } of chapters) {
            await idle();
            texts.push(units ? await chapterBody(files, path).then(plainText, orNone) : null);
          }
          table = pairedTable({ chapters, texts, sounds, toc, of: voice.key });
          if (!table) throw new UnreadableError('other');
        } else {
          const smils = engine.sections.flatMap((s) => (s.mediaOverlay ? [s.mediaOverlay.href] : []));
          table = await buildNarration({ files, chapters, smils, toc, signal });
        }
        if (table) await files.rememberNarration(table);
        tellLength(book, chapters);
      }
      if (!table) throw new UnreadableError('silent');
      return new Narration(book.epub!.fileId, voice ? withLengths(table, voice.parts()) : table);
    } catch (err) {
      if (err instanceof UnreadableError) throw err;
      throw new UnreadableError(err instanceof NotOnDeviceError ? 'offline' : 'damaged');
    } finally {
      if (found !== isOpen) engine.destroy();
    }
  }

  function narrationOf(bookId: string): Promise<Narration> {
    const key = keyOf(bookId);
    const kept = narrated.get(bookId);
    if (kept?.key === key) return kept.coming;
    const mine = { key, at: null as Narration | null, coming: readNarration(bookId) };
    for (const id of [...narrated.keys()]) if (!deps.isSpoken?.(id) && !deps.isInPlayer?.(id)) narrated.delete(id);
    narrated.set(bookId, mine);
    mine.coming = mine.coming.then(
      (narration) => {
        mine.at = narration;
        if (narrated.get(bookId) === mine) deps.onNarration?.(bookId, narration);
        return narration;
      },
      (err: unknown) => {
        if (narrated.get(bookId) === mine) narrated.delete(bookId); // to be tried again
        throw err;
      },
    );
    return mine.coming;
  }

  /** Plan 6.3: the voice asks for a sentence every few seconds, out of the same chapter. */
  let said: { key: string; files: Promise<EbookFiles>; bodies: Map<number, Promise<Element>> } | null = null;
  const BODIES = 2;

  const filesFor = (book: Book, epubId: string): EbookFiles | Promise<EbookFiles> =>
    open?.bookId === book.id && partsKeyOf(open.found.book) === versionOf(book.id)
      ? open.found.files
      : openEbookFiles({ local: deps.local, reader: readerOf(epubId), now: deps.now }, { id: book.id, key: partsKeyOf(book) });

  async function allWords(bookId: string): Promise<string[]> {
    const { table } = await narrationOf(bookId);
    const book = deps.rawBook(bookId);
    if (!book?.epub) throw new UnreadableError('gone');
    const inChapter = new Map<number, number[]>();
    table.chapter.forEach((chapter, i) => {
      const its = inChapter.get(chapter);
      if (its) its.push(i);
      else inChapter.set(chapter, [i]);
    });
    const words: string[] = new Array<string>(table.chapter.length).fill('');
    try {
      const files = await filesFor(book, book.epub.fileId);
      for (const [chapter, its] of inChapter) {
        await idle();
        const found = textsIn(await chapterBody(files, table.chapters[chapter]!.path), its.map((i) => ({ from: table.from[i]!, to: table.to[i]! })));
        its.forEach((i, k) => (words[i] = found[k]!));
      }
      return words;
    } catch (err) {
      throw new UnreadableError(err instanceof NotOnDeviceError ? 'offline' : 'damaged');
    }
  }

  async function wordsOf(bookId: string, sentences: Sentence[]): Promise<string[]> {
    const narration = await narrationOf(bookId);
    const book = deps.rawBook(bookId);
    if (!book?.epub) throw new UnreadableError('gone');
    try {
      const key = `${bookId} ${keyOf(bookId)}`;
      if (said?.key !== key) said = { key, files: Promise.resolve(filesFor(book, book.epub.fileId)), bodies: new Map() };
      const { files, bodies } = said;
      const bodyOf = (chapter: number): Promise<Element> => {
        const body = bodies.get(chapter) ?? files.then((f) => chapterBody(f, narration.table.chapters[chapter]!.path));
        bodies.delete(chapter);
        bodies.set(chapter, body); // the last used is at the end
        for (const old of [...bodies.keys()].slice(0, -BODIES)) bodies.delete(old);
        return body;
      };
      return await Promise.all(sentences.map(async ({ place, units }) => textIn(await bodyOf(place.chapter), place.unit, place.unit + units)));
    } catch (err) {
      said = null; // to be tried again
      throw new UnreadableError(err instanceof NotOnDeviceError ? 'offline' : 'damaged');
    }
  }

  /** The book may have changed in the library since it was opened: then this isn't its length. */
  function tellLength(book: Book, chapters: Chapter[]): void {
    const textMs = chapters.reduce((sum, c) => sum + c.units, 0) * UNIT_MS;
    if (deps.rawBook(book.id) && deps.index.setTextLength(book, textMs)) deps.addEntry(deps.index.all()[book.id]!);
  }

  return {
    open: openBook,
    narrationOf,
    textOf,
    heard,
    wordsOf,
    allWords,
    keep,
    async sizeOf(bookId) {
      const book = deps.rawBook(bookId);
      if (!book?.epub) throw new UnreadableError('gone');
      return sizeOfTexts({ local: deps.local, reader: readerOf(book.epub.fileId) }, { id: bookId, key: partsKeyOf(book) });
    },
    isOpen: (bookId) => open?.bookId === bookId,
    showsOlder: (bookId) => open?.bookId === bookId && (open.found.files.isOld || partsKeyOf(open.found.book) !== versionOf(bookId)),
    partsOf: (bookId) => heard(bookId)?.parts ?? (open?.bookId === bookId ? open.parts() : undefined),
    woke() {
      open?.place.woke();
      open?.fetchRest();
    },
    asleep: () => open?.place.asleep(),
    async away() {
      const visit = ++visits;
      await open?.place.done();
      // A slow disk: Bard is back already, and the page has the place.
      if (visit === visits) await open?.place.rest();
    },
    back,
    online() {
      deafUntil = 0;
      open?.place.online();
      open?.fetchRest();
    },
    heldOf: (bookId) => heldIn(deps.local, bookId),
    close: () => open?.close(),
  };
}

/** A damaged chapter has no words. Without a connection it can be tried again. */
const orNone = (err: unknown): null => {
  if (err instanceof NotOnDeviceError) throw err;
  return null;
};

/** A book's EPUB, opened. */
interface Found {
  book: Book;
  files: EbookFiles;
  engine: EPUB;
  sections: Array<{ path: string; aside: boolean }>;
  placeOf(href: string): Promise<TextPlace | null>;
}

/** The chapters' lengths from an earlier time, if they are of these chapters. */
function keptChapters({ files, sections }: Found): Chapter[] | null {
  const list = files.chapters;
  return list && list.length === sections.length && list.every((c, i) => c.path === sections[i]!.path) ? list : null;
}

function placesIn(files: EbookFiles, engine: EPUB, sections: Found['sections']): Found['placeOf'] {
  return async (href) => {
    const found = resolved(engine, href);
    if (!found || !sections[found.index]) return null;
    const start = { chapter: found.index, unit: 0 };
    const id = /#(.+)$/.exec(href)?.[1];
    if (!id) return start;
    try {
      const body = await chapterBody(files, sections[found.index]!.path);
      const doc = body.ownerDocument;
      const at = found.anchor(doc) ?? doc.getElementsByName(id)[0];
      if (!at || typeof at === 'number' || !('nodeType' in at) || !body.contains(at)) return start;
      return at === body ? start : { chapter: found.index, unit: unitsBefore(body, at.parentNode!, [...at.parentNode!.childNodes].indexOf(at)) };
    } catch {
      return start;
    }
  };
}

function notesIn(files: EbookFiles, engine: EPUB, sections: Found['sections']): OpenedBook['noteAt'] {
  return async (link, href) => {
    const found = resolved(engine, href);
    if (!found || !sections[found.index] || !/#.+$/.test(href)) return null;
    try {
      const body = await chapterBody(files, sections[found.index]!.path);
      const target = found.anchor(body.ownerDocument);
      return target && typeof target !== 'number' && 'nodeType' in target && body.contains(target) ? noteFrom(link, body, target as Element, found.index) : null;
    } catch {
      return null; // the link itself says what is wrong
    }
  };
}

/**
 * Two loads of one chapter at the same time would make two pages of it, and only one would be let go. The same goes for
 * two chapters with one style sheet. Each ends in time (`ANSWER_MS`).
 */
function oneLoadAtATime(engine: EPUB): void {
  let before: Promise<unknown> = Promise.resolve();
  for (const section of engine.sections) {
    const { load } = section;
    section.load = () => {
      const run = before.then(() => load());
      before = run.catch(() => {});
      return run;
    };
  }
}

/** Null also for an address that is written wrong. */
function resolved(engine: EPUB, href: string): ReturnType<EPUB['resolveHref']> {
  try {
    return engine.resolveHref(href);
  } catch {
    return null;
  }
}

/** For a book whose contents have no names. */
const numbered = (sections: Found['sections']): TocItem[] =>
  sections.flatMap(({ path, aside }, chapter) => (aside ? [] : [{ title: '', level: 0, href: path, place: { chapter, unit: 0 } }])).map((item, i) => ({ ...item, title: `Chapter ${i + 1}` }));

function tocOf(engine: EPUB, count: number): TocItem[] {
  const items: TocItem[] = [];
  const add = (entries: TocEntry[] | null | undefined, level: number): void => {
    for (const { label, href, subitems } of entries ?? []) {
      const chapter = href ? (resolved(engine, href)?.index ?? -1) : -1;
      const title = (label ?? '').replace(/\s+/g, ' ').trim();
      const isIn = chapter >= 0 && chapter < count;
      if (href && isIn && title) items.push({ title, level, href, place: { chapter, unit: 0 }, ...(href.includes('#') ? { isLoose: true } : {}) });
      // A heading that leads nowhere has its entries one step further out.
      add(subitems, isIn && title ? level + 1 : level);
    }
  };
  add(engine.toc, 0);
  return items;
}
