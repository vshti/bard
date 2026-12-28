/**
 * An ebook that is open for reading (plan 4.2 Task 4): its files, its chapters
 * and their lengths, and the place in it. One at a time. What shows it is
 * `ui/reader/bookView.ts`.
 */
import { get, writable, type Readable } from 'svelte/store';
import { chapterBody, countChapters, guessChapters } from '../core/reading/bookText';
import { bookSource } from '../core/reading/bookSource';
import { NotOnDeviceError, openEbookFiles, type EbookFiles } from '../core/reading/ebookFiles';
import { ReadingPlace } from '../core/reading/readingPlace';
import { partsOf, UNIT_MS, unitsBefore, type Chapter, type TextPlace } from '../core/reading/units';
import { driveRangeReader } from '../core/media/rangeReader';
import type { DriveClient } from '../core/drive/driveClient';
import { inTime } from '../core/drive/timeLimit';
import { partsKeyOf, type IndexEntry, type LibraryIndex } from '../core/library/index';
import type { BookParts, FilePlace } from '../core/sync/place';
import type { SyncEngine } from '../core/sync/syncEngine';
import type { Book } from '../core/types';
import type { KeyValueStore } from '../platform/types';
import type { EPUB, TocEntry } from '../vendor/foliate-js/epub';

export interface TocItem {
  title: string;
  /** 0 for the outermost. */
  level: number;
  /** Where it leads, for `placeOf`. */
  href: string;
  /** The chapter's start until the text has been counted. */
  place: TextPlace;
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
  /** The heading that a page belongs to: the last one before it in its chapter, or the first on it. */
  headingOf(from: TextPlace, end: TextPlace): Promise<string | null>;
  close(): void;
}

/** Why a book can't be opened. */
export type Unreadable = 'offline' | 'damaged' | 'fixed' | 'protected' | 'gone';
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
  /** The chapters of the open book, for the sync engine. */
  partsOf(bookId: string): BookParts | undefined;
  /** The device woke, or Bard came back on the screen. */
  woke(): void;
  asleep(): void;
  online(): void;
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

  let open: { bookId: string; place: ReadingPlace; parts(): BookParts; close(): void; fetchRest(): void } | null = null;

  async function openBook(bookId: string, goTo: (p: FilePlace) => Promise<void>): Promise<OpenedBook> {
    const book = deps.rawBook(bookId);
    if (!book?.epub) throw new UnreadableError('gone');
    if (deps.rawEntry(bookId)?.ebook?.locked === 'protected') throw new UnreadableError('protected');
    const { fileId } = book.epub;
    let files: EbookFiles;
    let engine: EPUB;
    try {
      const { EPUB } = await import('../vendor/foliate-js/epub');
      files = await openEbookFiles(
        {
          local: deps.local,
          // The library may list an older file, or none of its size.
          reader: async () => {
            const { size } = await asked(() => deps.drive.getFile(fileId));
            const drive = { readRange: (id: string, at: number, length: number) => asked((signal) => deps.drive.readRange(id, at, length, signal)) };
            return driveRangeReader(drive, { id: fileId, size: Number(size ?? 0) });
          },
          now: deps.now,
        },
        { id: bookId, key: partsKeyOf(book) },
      );
      engine = await new EPUB(bookSource(files)).init();
    } catch (err) {
      throw new UnreadableError(err instanceof NotOnDeviceError ? 'offline' : 'damaged');
    }
    if (engine.rendition?.layout === 'pre-paginated') throw new UnreadableError('fixed');
    if (!engine.sections.some((s) => s.linear !== 'no')) throw new UnreadableError('damaged');
    oneLoadAtATime(engine);

    const sections = engine.sections.map((s) => ({ path: s.id, aside: s.linear === 'no' }));
    const isSame = (list: Chapter[] | undefined): list is Chapter[] =>
      !!list && list.length === sections.length && list.every((c, i) => c.path === sections[i]!.path);
    const kept = files.chapters;
    const chapters = writable(isSame(kept) ? { list: kept, counted: true } : { list: guessChapters(files, sections), counted: false });
    const parts = (): BookParts => {
      const { list, counted } = get(chapters);
      return partsOf(fileId, list, counted);
    };

    const placeOf = async (href: string): Promise<TextPlace | null> => {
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
    });
    const start = await place.start(deps.known(bookId));

    // ---- in the background: the lengths, then the rest of the book for reading without a connection
    const closing = new AbortController();
    const contents = tocOf(engine, sections.length);
    /** Whether the contents have their names; without any, the chapters go by their first headings. */
    let named = contents.length > 0;
    const toc = writable(
      named ? contents : sections.flatMap(({ path, aside }, chapter) => (aside ? [] : [{ title: '', level: 0, href: path, place: { chapter, unit: 0 } }])).map((item, i) => ({ ...item, title: `Chapter ${i + 1}` })),
    );
    let fetching = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    const tellLength = (): void => {
      const textMs = get(chapters).list.reduce((sum, c) => sum + c.units, 0) * UNIT_MS;
      // The book may have changed in the library since it was opened: then this isn't its length.
      if (deps.rawBook(bookId) && deps.index.setTextLength(book, textMs)) deps.addEntry(deps.index.all()[bookId]!);
    };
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
        tellLength();
        // Entries that lead into the middle of a chapter, by chapter, so that each is read once.
        const items = get(toc);
        if (items.some((i) => i.href.includes('#'))) {
          const places: TextPlace[] = [];
          for (const item of items) {
            closing.signal.throwIfAborted();
            places.push(item.href.includes('#') ? ((await placeOf(item.href)) ?? item.place) : item.place);
          }
          toc.set(items.map((item, i) => ({ ...item, place: places[i]! })));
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
      },
    };
    open?.close();
    open = mine;
    void fetchRest();
    return { book, files, engine, chapters, toc, place, start, placeOf, headingOf, close: mine.close };
  }

  return {
    open: openBook,
    partsOf: (bookId) => (open?.bookId === bookId ? open.parts() : undefined),
    woke() {
      open?.place.woke();
      open?.fetchRest();
    },
    asleep: () => open?.place.asleep(),
    online() {
      deafUntil = 0;
      open?.place.online();
      open?.fetchRest();
    },
    close: () => open?.close(),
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

function tocOf(engine: EPUB, count: number): TocItem[] {
  const items: TocItem[] = [];
  const add = (entries: TocEntry[] | null | undefined, level: number): void => {
    for (const { label, href, subitems } of entries ?? []) {
      const chapter = href ? (resolved(engine, href)?.index ?? -1) : -1;
      const title = (label ?? '').replace(/\s+/g, ' ').trim();
      const isIn = chapter >= 0 && chapter < count;
      if (href && isIn && title) items.push({ title, level, href, place: { chapter, unit: 0 } });
      // A heading that leads nowhere has its entries one step further out.
      add(subitems, isIn && title ? level + 1 : level);
    }
  };
  add(engine.toc, 0);
  return items;
}
