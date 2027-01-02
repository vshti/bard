/**
 * The text of audiobooks. The Windows or Android app listens to a book once and writes down what is said (`writer`); every device
 * gets that from Drive when the book is opened, and keeps it. What to do with a text is up to the screens.
 */
import { derived, get, readonly, writable, type Readable } from 'svelte/store';
import { inTime } from '../core/drive/timeLimit';
import type { ControllerState } from '../core/player/controller';
import type { IndexEntry } from '../core/library/index';
import { LineMaker, type Word } from '../core/spoken/lines';
import { fitted, further, isWhole, parseTranscript, SPOKEN_FOLDER, type Line, type SpokenPart, type Transcript } from '../core/spoken/record';
import { EbookError, namesIn, readEbook } from '../core/spoken/ebook';
import type { EbookContents } from '../core/spoken/headings';
import { bookWords, Mender } from '../core/spoken/mend';
import { SpokenText } from '../core/spoken/text';
import type { AppDataStore } from '../core/sync/syncEngine';
import { isEbook, type Book, type Library } from '../core/types';
import type { Ear, EarName, Ears, KeyValueStore, Scribe, ScribeTrouble, ToHear } from '../platform/types';
import { scenesIn } from '../core/spoken/scenes';
import type { Heard } from './chapterFinder';
import type { BookToTell } from './explain';

export type { SpokenHit, SpokenText } from '../core/spoken/text';

/** On this device. */
const KEPT = 'spoken/';
const LIST = 'spoken-list';
const QUEUE = 'spoken-queue';
/** The text of an ebook that was added for a book. Only here, and only until the book is written down. */
const EBOOK = 'spoken-ebook/';
/** Which one listens, once that was chosen. */
const EAR = 'spoken-ear';
const READ_LIMIT_MS = 60_000;
const WRITE_LIMIT_MS = 120_000;
/** While a book is written down. More often would only cost. */
const KEEP_EVERY_MS = 20_000;
const SEND_EVERY_MS = 5 * 60_000;
const SHOW_EVERY_MS = 3_000;
/** Without a connection, a sign-in or room. */
const AGAIN_MS = 60_000;
/** So many new lines are compared with the ebook at once: the book's words are found by those around them. */
const MEND_EVERY = 12;

const nameOf = (bookId: string): string => `${SPOKEN_FOLDER}${bookId}.json`;

interface Kept {
  text: Transcript;
  /** The one in Drive that it was taken from, or became. */
  version: string | null;
}
interface List {
  /** By book: the file in Drive, as it was listed the last time. */
  drive: Record<string, string>;
  /** Written down here, and not in Drive yet. */
  unsent: string[];
}
interface Ebook {
  name: string;
  text: string;
  /** Missing in what an older Bard kept. */
  chapters?: EbookContents['chapters'];
}
/** The ebook that helps with a book. `isOwn`: one of the library. */
export interface Helper {
  name: string;
  isOwn: boolean;
}
interface Queue {
  bookIds: string[];
  /** Every audiobook, one after another. */
  all: boolean;
  /** Not these: their text was deleted. */
  without: string[];
}

export type WriterStep =
  | { is: 'rest' }
  /** `part`: 0 to 1. */
  | { is: 'model'; part: number }
  | { is: 'writing'; bookId: string; part: number; leftMs: number | null }
  /** The model could not be set up. Only asking again helps. */
  | { is: 'stuck' }
  /** It goes on by itself. */
  | { is: 'waiting'; why: Extract<ScribeTrouble, 'offline' | 'signin' | 'wifi' | 'full' | 'card'> };

export interface Writer {
  isMobile: boolean;
  /** False as long as it isn't known on a phone, and where nothing can listen. */
  isAble: Readable<boolean>;
  step: Readable<WriterStep>;
  /** Asked for, in this order. The one that is being written is among them. */
  queue: Readable<string[]>;
  all: Readable<boolean>;
  /** Until Bard is closed. */
  failed: Readable<Record<string, ScribeTrouble>>;
  /** What can listen on this device, and which one does. Null: not known yet, or nothing can. */
  ears: Readable<(Ears & { now: Ear; isChosen: boolean }) | null>;
  /** Goes on with this one; what is written stays. */
  setEar(name: EarName): Promise<void>;
  add(bookId: string): Promise<void>;
  /** What is written of it stays. */
  drop(bookId: string): Promise<void>;
  /** Here and everywhere. */
  forget(bookId: string): Promise<void>;
  setAll(on: boolean): Promise<void>;
  /**
   * With the ebook it knows the names, and writes the book's own words where the audiobook says the same. The file stays
   * where it is, and its text on this PC. One that is written down already is corrected at once. Rejects with an `EbookError`.
   */
  giveEbook(bookId: string, file: Blob & { name: string }): Promise<void>;
  dropEbook(bookId: string): Promise<void>;
  /** Null: there is none. */
  helperOf(bookId: string): Promise<Helper | null>;
  /** The ebooks that turned out to be of another book, until Bard is closed. */
  strangers: Readable<ReadonlySet<string>>;
  /** When it is stuck or waits. */
  again(): void;
  /** The space is free again. Without the one that listens, everything stops. */
  removeEar(name: EarName): Promise<void>;
}

/** The text of a book so far. */
export interface Written {
  text: SpokenText;
  whole: boolean;
  /** With the words of its ebook. */
  mended: boolean;
  /** Where its scenes begin, as time in the book. */
  scenes: readonly number[];
}

export interface Spoken {
  /** Of the audiobook in the player. Null: there is none, or it isn't here yet. */
  now: Readable<(Written & { bookId: string }) | null>;
  /** The books whose text is here or in Drive, whole or not. */
  books: Readable<ReadonlySet<string>>;
  /** The book in the player was last heard then, and stood there. */
  before: Readable<{ bookId: string; heardAt: number; bookMs: number } | null>;
  /** From this device or from Drive. Null: there is none. Rejects without a connection. */
  textOf(bookId: string): Promise<Written | null>;
  /** Those of them that are on this device, and need no connection. */
  here(): Promise<Set<string>>;
  /** As it is kept, with the ebook that helped; to look for chapters. Null: it isn't written down to its end. Rejects as above. */
  wholeOf(bookId: string): Promise<Heard | null>;
  /** For Explain. The same one for the same text. */
  asBook(bookId: string, text: SpokenText): BookToTell;
  sync(): Promise<void>;
  /** Only in the apps for Windows and Android. */
  writer?: Writer;
  /** Goes on with what was left. */
  start(): void;
  stop(): void;
}

export interface SpokenDeps {
  local: KeyValueStore;
  remote: AppDataStore;
  hasDrive(): boolean;
  state: Readable<ControllerState | null>;
  library: Readable<Library>;
  /** Without the hidden ones: what "every audiobook" means. */
  shown: Readable<Library>;
  entries: Readable<Record<string, IndexEntry>>;
  /** When a book was last heard, and where it stood. */
  lastHeard(bookId: string): { at: number; bookMs: number } | null;
  now(): Date;
  scribe?: Scribe;
  /** The ebook of the same book in the library, if there is one. */
  ebookOf?(bookId: string): { name: string; text(): Promise<string>; contents?(): Promise<EbookContents> } | null;
  /** A book is written down to its end here, or was corrected with its ebook. */
  onWhole?(bookId: string, heard: Heard): void;
}

const troubleOf = (err: unknown): ScribeTrouble => (typeof err === 'string' ? (err as ScribeTrouble) : 'failed');
const filesOf = (book: Book | undefined): Array<{ fileId: string; size: number }> => book?.parts.map(({ fileId, size }) => ({ fileId, size })) ?? [];

export function createSpoken(deps: SpokenDeps): Spoken {
  const { local, remote, state, library, entries, scribe } = deps;
  const list = writable<List>({ drive: {}, unsent: [] });
  const shownNow = writable<{ bookId: string; text: Transcript } | null>(null);
  const before = writable<{ bookId: string; heardAt: number; bookMs: number } | null>(null);
  const stops: Array<() => void> = [];
  const bookOf = (bookId: string): Book | undefined => get(library).books[bookId];

  /** One change of what is kept after another. */
  let changing: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = changing.then(fn);
    changing = run.catch(() => {});
    return run;
  };
  const readList = local.get<List>(LIST).then((kept) => kept && list.set({ drive: kept.drive ?? {}, unsent: kept.unsent ?? [] })).catch(() => {});
  const changeList = (change: (l: List) => List): Promise<void> => {
    list.update(change);
    return local.set(LIST, get(list)).catch(() => {});
  };

  // ---- what is kept

  async function kept(bookId: string): Promise<Kept | null> {
    const raw = await local.get<{ text: unknown; version: string | null }>(KEPT + bookId).catch(() => undefined);
    const text = parseTranscript(raw?.text, bookId);
    return text && { text, version: raw?.version ?? null };
  }

  /** What is here, and with a connection what Drive has more of. */
  async function load(bookId: string): Promise<Transcript | null> {
    await readList;
    const mine = await kept(bookId);
    const version = get(list).drive[bookId];
    const files = filesOf(bookOf(bookId));
    if (!version || version === mine?.version || get(list).unsent.includes(bookId) || (mine && isWhole(mine.text, files))) return mine?.text ?? null;
    if (!deps.hasDrive()) {
      if (mine) return mine.text;
      throw new Error('offline');
    }
    const file = await inTime(() => remote.get(nameOf(bookId)), READ_LIMIT_MS).catch((err: unknown) => {
      if (mine) return null;
      throw err;
    });
    const theirs = file && parseTranscript(safely(file.text), bookId);
    if (!theirs) return mine?.text ?? null;
    const text = mine ? further(mine.text, theirs) : theirs;
    await local.set(KEPT + bookId, { text, version: file.version } satisfies Kept).catch(() => {}); // no room: it is asked for again
    return text;
  }

  const made = new WeakMap<Transcript, { entry: IndexEntry | undefined; book: Book | undefined; written: Written }>();
  function writtenOf(t: Transcript): Written | null {
    const entry = get(entries)[t.bookId];
    const known = made.get(t);
    const book = bookOf(t.bookId);
    if (known && known.entry === entry && known.book === book) return known.written;
    const files = filesOf(book);
    const its = book ? fitted(t, files) : t;
    // Without the lengths no moment can be told, except in a book of one file.
    const parts = entry?.parts.length ? entry.parts : (book?.parts ?? its.parts).map(({ fileId }) => ({ fileId, durationMs: 0 }));
    if (!its.parts.some((p) => p.lines.length)) return null;
    const written = { text: new SpokenText(its, parts, entry?.chapters ?? []), whole: isWhole(its, files), mended: !!its.mended, scenes: entry ? scenesIn(its, entry) : [] };
    made.set(t, { entry, book, written });
    return written;
  }

  const now = derived([shownNow, entries, library], ([$shown]) => {
    const written = $shown && writtenOf($shown.text);
    return written ? { bookId: $shown.bookId, ...written } : null;
  });

  let current: string | null = null;
  async function showNow(): Promise<void> {
    const bookId = current;
    const book = bookId === null ? undefined : bookOf(bookId);
    if (bookId === null || (book && isEbook(book))) return;
    const text = await load(bookId).catch(() => null);
    if (bookId === current && text) shownNow.set({ bookId, text });
  }
  stops.push(
    state.subscribe((s) => {
      const bookId = s?.bookId ?? null;
      if (bookId === current) return;
      current = bookId;
      shownNow.set(null);
      const last = bookId === null ? null : deps.lastHeard(bookId);
      before.set(bookId === null || !last ? null : { bookId, heardAt: last.at, bookMs: last.bookMs });
      void showNow();
    }),
  );

  // ---- Drive

  async function send(bookId: string): Promise<void> {
    if (!deps.hasDrive()) return;
    const mine = await kept(bookId);
    if (!mine) return changeList((l) => ({ ...l, unsent: l.unsent.filter((id) => id !== bookId) }));
    const { version } = await inTime(() => remote.put(nameOf(bookId), JSON.stringify(mine.text)), WRITE_LIMIT_MS);
    await inTurn(async () => {
      // Forgotten while it was on its way.
      if (get(queue).without.includes(bookId)) return remote.del(nameOf(bookId));
      const latest = await kept(bookId);
      if (!latest) return;
      await local.set(KEPT + bookId, { ...latest, version }).catch(() => {});
      await changeList((l) => ({ drive: { ...l.drive, [bookId]: version }, unsent: latest.text.updatedAt === mine.text.updatedAt ? l.unsent.filter((id) => id !== bookId) : l.unsent }));
    });
  }

  let syncing: Promise<void> | null = null;
  async function exchange(): Promise<void> {
    await readList;
    if (!deps.hasDrive()) return;
    for (const bookId of get(list).unsent) await send(bookId);
    const was = get(list).drive;
    const files = await inTime(() => remote.list(SPOKEN_FOLDER), READ_LIMIT_MS);
    const drive = Object.fromEntries(files.flatMap(({ name, version }) => (name.endsWith('.json') ? [[name.slice(SPOKEN_FOLDER.length, -'.json'.length), version] as const] : [])));
    // Deleted on another device.
    const gone = Object.keys(was).filter((id) => !drive[id] && !get(list).unsent.includes(id) && writing !== id);
    // One that was sent a moment ago can be missing in the list: it goes only when it is missing again.
    const missing = gone.filter((id) => !doubted.delete(id));
    missing.forEach((id) => doubted.add(id));
    for (const id of gone.filter((id) => !missing.includes(id))) {
      await inTurn(() => local.del(KEPT + id)).catch(() => {});
      if (id === current) shownNow.set(null);
    }
    await changeList((l) => ({ ...l, drive: { ...drive, ...Object.fromEntries(missing.map((id) => [id, was[id]!])) } }));
    if (current && drive[current] && drive[current] !== was[current]) await showNow();
  }
  const doubted = new Set<string>();

  // ---- writing

  /** The book that is being written. */
  let writing: string | null = null;
  const queue = writable<Queue>({ bookIds: [], all: false, without: [] });
  const step = writable<WriterStep>({ is: 'rest' });
  const failed = writable<Record<string, ScribeTrouble>>({});
  const ears = writable<(Ears & { now: Ear; isChosen: boolean }) | null>(null);
  const isAble = writable(!scribe?.isMobile);
  let chosen: EarName | null = null;
  const readEar = scribe ? local.get<EarName>(EAR).then((name) => void (chosen = name ?? null)).catch(() => {}) : Promise.resolve();
  const readQueue = scribe ? local.get<Queue>(QUEUE).then((q) => q && queue.set({ bookIds: q.bookIds ?? [], all: q.all === true, without: q.without ?? [] })).catch(() => {}) : Promise.resolve();
  const changeQueue = async (change: (q: Queue) => Queue): Promise<void> => {
    await readQueue;
    queue.update(change);
    await local.set(QUEUE, get(queue)).catch(() => {});
    await lineUp();
  };
  /** So that a phone can go on while this page is halted. */
  async function lineUp(): Promise<void> {
    if (!scribe?.lineUp) return;
    const line: ToHear[] = [];
    for (const book of get(queue).bookIds.map(bookOf).filter(canBeHeard)) {
      const old = await kept(book.id);
      const parts = new Map((old ? fitted(old.text, filesOf(book)).parts : []).map((p) => [p.fileId, p]));
      for (const { fileId, size } of book.parts) if (!parts.get(fileId)?.whole) line.push({ bookId: book.id, title: book.title, fileId, size, fromMs: parts.get(fileId)?.toMs ?? 0 });
    }
    scribe.lineUp(line);
  }
  /** The one that was chosen; else one that is here already; else the best for this PC. */
  const learnEars = async (): Promise<Ear> => {
    await readEar;
    const { ears: all, card } = await scribe!.state();
    const can = all.filter((e) => e.name !== 'card' || card !== null);
    const now = can.find((e) => e.name === chosen) ?? can.find((e) => e.isHere) ?? can[0];
    isAble.set(!!now);
    if (!now) throw 'failed' satisfies ScribeTrouble;
    ears.set({ ears: all, card, now, isChosen: now.name === chosen });
    return now;
  };

  /** Books whose text is whole, as far as this was looked up. */
  const done = new Set<string>();
  const canBeHeard = (book: Book | undefined): book is Book => !!book && !isEbook(book) && book.parts.length > 0 && !book.parts.some((p) => p.sizeUnknown);
  async function nextBook(): Promise<Book | null> {
    const { bookIds, all, without } = get(queue);
    const asked = bookIds.map(bookOf).find(canBeHeard);
    if (asked || !all) return asked ?? null;
    const others = Object.values(get(deps.shown).books).filter((b) => canBeHeard(b) && !without.includes(b.id) && !get(failed)[b.id] && !done.has(b.id));
    others.sort((a, b) => (deps.lastHeard(b.id)?.at ?? 0) - (deps.lastHeard(a.id)?.at ?? 0));
    for (const book of others) {
      // Written down on another PC, as far as it is known, and out of reach.
      const text = await load(book.id).catch(() => undefined);
      if (text === undefined) continue;
      if (!isWhole(text, filesOf(book))) return book;
      done.add(book.id);
    }
    return null;
  }

  // ---- the ebook that helps

  const strangers = writable<ReadonlySet<string>>(new Set());
  const given = (bookId: string): Promise<Ebook | null> => local.get<Ebook>(EBOOK + bookId).then((e) => e ?? null).catch(() => null);
  async function helpFor(bookId: string): Promise<{ names: string[]; mender: Mender } | null> {
    const text = (await given(bookId))?.text ?? (await deps.ebookOf?.(bookId)?.text().catch(() => null));
    return text ? { names: namesIn(text), mender: new Mender(bookWords(text)) } : null;
  }

  /** Null: there is no ebook, or it is of another book. */
  async function contentsFor(bookId: string): Promise<EbookContents | null> {
    const own = await given(bookId);
    if (own) return { text: own.text, chapters: own.chapters ?? [] };
    return (await deps.ebookOf?.(bookId)?.contents?.().catch(() => null)) ?? null;
  }

  /** What is written down already, with the words of this ebook. Null: it is of another book. */
  function mendAll(t: Transcript, text: string): Transcript | null {
    const mender = new Mender(bookWords(text));
    const parts = t.parts.map((p) => {
      mender.next();
      return { ...p, lines: mender.mend(p.lines) };
    });
    return mender.fits === false ? null : { ...t, parts, mended: true, updatedAt: deps.now().toISOString() };
  }

  /** Counts whoever wants another book, or none. */
  let turn = 0;
  let running = false;
  let again: ReturnType<typeof setTimeout> | undefined;
  /** Goes to the next one: what it was at isn't wanted any more. */
  function restart(): void {
    turn++;
    scribe?.stop();
    void run();
  }
  async function run(): Promise<void> {
    if (!scribe || running || stopped) return;
    running = true;
    clearTimeout(again);
    try {
      await readQueue;
      for (;;) {
        const mine = turn;
        const book = await nextBook();
        if (stopped || !book) break;
        try {
          let ear = await learnEars();
          await lineUp();
          if (!ear.isHere) {
            step.set({ is: 'model', part: 0 });
            await scribe.loadModel(ear.name, (part) => mine === turn && step.set({ is: 'model', part }));
            ear = await learnEars();
            if (!ear.isHere) throw (mine === turn ? 'model' : 'stopped') satisfies ScribeTrouble;
          }
          if (mine === turn) await write(book, ear.name, () => mine === turn && !stopped);
        } catch (err) {
          const why = troubleOf(err);
          if (why === 'stopped' || mine !== turn) continue;
          if (why === 'offline' || why === 'signin' || why === 'wifi' || why === 'full' || why === 'card') {
            step.set({ is: 'waiting', why });
            again = setTimeout(() => void run(), AGAIN_MS);
            return;
          }
          if (get(step).is === 'model') {
            // Another book would only load it once more.
            step.set({ is: 'stuck' });
            return;
          }
          if (typeof err !== 'string') console.warn('bard spoken: could not write down a book:', err);
          failed.update((f) => ({ ...f, [book.id]: why }));
          await changeQueue((q) => ({ ...q, bookIds: q.bookIds.filter((id) => id !== book.id) }));
        }
      }
      step.set({ is: 'rest' });
      scribe.rest();
    } finally {
      running = false;
      writing = null;
    }
    // Asked for in the last moment.
    if (!stopped && get(queue).bookIds.some((id) => canBeHeard(bookOf(id)))) void run();
  }

  async function write(book: Book, ear: EarName, isWanted: () => boolean): Promise<void> {
    const bookId = book.id;
    writing = bookId;
    const files = filesOf(book);
    const old = await load(bookId).catch(() => {
      throw 'offline' satisfies ScribeTrouble;
    });
    const parts = new Map((old ? fitted(old, files).parts : []).map((p) => [p.fileId, p]));
    const lengths = new Map((get(entries)[bookId]?.parts ?? []).map((p) => [p.fileId, p.durationMs]));
    const total = [...lengths.values()].reduce((sum, ms) => sum + ms, 0);
    const heard = (): number => [...parts.values()].reduce((sum, p) => sum + p.toMs, 0);
    const began = { at: deps.now().getTime(), heard: heard() };
    /** What was heard while this page was halted says nothing about how fast it is. */
    let pace = began;
    const tell = (): void => {
      const [ms, took] = [heard(), deps.now().getTime() - pace.at];
      const leftMs = took > 10_000 && ms > pace.heard ? ((total - ms) * took) / (ms - pace.heard) : null;
      step.set({ is: 'writing', bookId, part: total ? Math.min(1, ms / total) : 0, leftMs });
    };
    const help = await helpFor(bookId);
    if (help && !old?.mended) {
      // Heard before the ebook was there.
      const better = [...parts].map(([id, p]) => {
        help.mender.next();
        return [id, { ...p, lines: help.mender.mend(p.lines) }] as const;
      });
      if (help.mender.fits !== false) better.forEach(([id, p]) => parts.set(id, p));
    }
    /** Nothing is taken from an ebook that isn't this book's. */
    const isMended = (): boolean => !!help && help.mender.fits !== false;
    const textNow = (): Transcript => ({ schemaVersion: 1, ...(isMended() ? { mended: true as const } : {}), bookId, updatedAt: deps.now().toISOString(), parts: files.flatMap(({ fileId }) => (parts.has(fileId) ? [parts.get(fileId)!] : [])) });
    let text = textNow();
    let last = { kept: began.at, sent: began.at, shown: 0 };
    const keep = (): Promise<void> =>
      inTurn(async () => {
        if (get(queue).without.includes(bookId)) return;
        await local.set(KEPT + bookId, { text, version: null } satisfies Kept);
        await changeList((l) => (l.unsent.includes(bookId) ? l : { ...l, unsent: [...l.unsent, bookId] }));
      });
    const show = (): void => void (current === bookId && shownNow.set({ bookId, text }));
    const isNew = (): boolean => heard() > began.heard;
    tell();
    try {
      for (const { fileId, size, ext } of book.parts) {
        const before = parts.get(fileId);
        if (before?.whole) continue;
        let part: SpokenPart = before ?? { fileId, size, toMs: 0, whole: false, lines: [] };
        const maker = new LineMaker();
        let toMs = part.toMs;
        let fresh = 0;
        help?.mender.next();
        const mended = (lines: Line[]): Line[] => {
          if (!help || !isMended()) return lines;
          const better = help.mender.mend(lines);
          if (isMended()) return better;
          strangers.update((s) => new Set([...s, bookId]));
          return lines;
        };
        await scribe!.writeDown({ bookId, fileId, size, ext, title: book.title, fromMs: part.toMs, names: help?.names ?? [], ear }, (piece: { toMs: number; words: Word[]; again?: true }) => {
          if (!isWanted()) return;
          const more = maker.hear(piece.words, piece.toMs);
          toMs = piece.toMs;
          part = { ...part, toMs: more.toMs, lines: more.lines.length ? [...part.lines, ...more.lines] : part.lines };
          fresh += more.lines.length;
          if (fresh >= MEND_EVERY) (fresh = 0), (part = { ...part, lines: mended(part.lines) });
          parts.set(fileId, part);
          text = textNow();
          if (piece.again) pace = { at: deps.now().getTime(), heard: heard() };
          tell();
          const at = deps.now().getTime();
          if (at - last.shown > SHOW_EVERY_MS) (last.shown = at), show();
          if (at - last.kept > KEEP_EVERY_MS) (last.kept = at), void keep().catch(() => {});
          if (at - last.sent > SEND_EVERY_MS) (last.sent = at), void keep().then(() => send(bookId)).catch(() => {});
        });
        if (!isWanted()) return;
        parts.set(fileId, { ...part, toMs, whole: true, lines: mended([...part.lines, ...maker.end(toMs)]) });
        text = textNow();
      }
      done.add(bookId);
      if (deps.onWhole) deps.onWhole(bookId, { text, ebook: help && isMended() ? await contentsFor(bookId) : null });
      await local.del(EBOOK + bookId).catch(() => {});
    } finally {
      if (isNew() || done.has(bookId)) {
        await keep();
        show();
        void send(bookId).catch(() => {}); // the next exchange does it
      }
    }
    await changeQueue((q) => ({ ...q, bookIds: q.bookIds.filter((id) => id !== bookId) }));
  }

  const goOn = (): void => {
    if (get(step).is === 'waiting' || get(step).is === 'rest') void run();
  };
  if (scribe) {
    globalThis.addEventListener?.('online', goOn);
    stops.push(() => globalThis.removeEventListener?.('online', goOn));
  }

  const writer: Writer | undefined = scribe && {
    isMobile: !!scribe.isMobile,
    isAble: readonly(isAble),
    step: readonly(step),
    queue: derived(queue, (q) => q.bookIds),
    all: derived(queue, (q) => q.all),
    failed: readonly(failed),
    ears: readonly(ears),
    async add(bookId) {
      failed.update(({ [bookId]: _, ...f }) => f);
      await changeQueue((q) => ({ ...q, bookIds: [...q.bookIds.filter((id) => id !== bookId), bookId], without: q.without.filter((id) => id !== bookId) }));
      // One of "every audiobook" waits for the one that was asked for.
      const { is } = get(step);
      if (is === 'writing' && writing && writing !== bookId && !get(queue).bookIds.includes(writing)) restart();
      else void run();
    },
    async drop(bookId) {
      await changeQueue((q) => ({ ...q, bookIds: q.bookIds.filter((id) => id !== bookId), without: q.all && !q.without.includes(bookId) ? [...q.without, bookId] : q.without }));
      if (writing === bookId || get(step).is !== 'writing') restart();
    },
    async forget(bookId) {
      await changeQueue((q) => ({ ...q, bookIds: q.bookIds.filter((id) => id !== bookId), without: [...q.without.filter((id) => id !== bookId), bookId] }));
      if (writing === bookId) restart();
      await remote.del(nameOf(bookId));
      done.delete(bookId);
      await inTurn(async () => {
        await local.del(KEPT + bookId);
        await changeList((l) => ({ drive: Object.fromEntries(Object.entries(l.drive).filter(([id]) => id !== bookId)), unsent: l.unsent.filter((id) => id !== bookId) }));
      });
      if (current === bookId) shownNow.set(null);
    },
    async setAll(on) {
      await changeQueue((q) => ({ ...q, all: on, without: on ? [] : q.without }));
      if (on || (writing && !get(queue).bookIds.includes(writing))) restart();
    },
    strangers: readonly(strangers),
    async giveEbook(bookId, file) {
      const { text, chapters } = await readEbook(file);
      strangers.update((s) => new Set([...s].filter((id) => id !== bookId)));
      const isNow = writing === bookId;
      const mine = isNow ? null : await load(bookId);
      if (mine) {
        const better = mendAll(mine, text);
        if (!better) throw new EbookError('other');
        await inTurn(async () => {
          await local.set(KEPT + bookId, { text: better, version: null } satisfies Kept);
          await changeList((l) => (l.unsent.includes(bookId) ? l : { ...l, unsent: [...l.unsent, bookId] }));
        });
        if (current === bookId) shownNow.set({ bookId, text: better });
        void send(bookId).catch(() => {});
        if (isWhole(better, filesOf(bookOf(bookId)))) {
          deps.onWhole?.(bookId, { text: fitted(better, filesOf(bookOf(bookId))), ebook: { text, chapters } });
          return;
        }
      }
      await local.set(EBOOK + bookId, { name: file.name, text, chapters } satisfies Ebook);
      // It begins again where it is, with the ebook.
      if (isNow) restart();
    },
    async dropEbook(bookId) {
      await local.del(EBOOK + bookId);
      strangers.update((s) => new Set([...s].filter((id) => id !== bookId)));
    },
    async helperOf(bookId) {
      const own = await given(bookId);
      if (own) return { name: own.name, isOwn: false };
      const there = deps.ebookOf?.(bookId);
      return there ? { name: there.name, isOwn: true } : null;
    },
    again: () => void run(),
    async setEar(name) {
      chosen = name;
      await local.set(EAR, name).catch(() => {});
      await learnEars();
      if (get(step).is !== 'rest') restart();
    },
    async removeEar(name) {
      if (name === get(ears)?.now.name) {
        await changeQueue((q) => ({ ...q, bookIds: [], all: false }));
        restart();
      }
      await scribe.removeModel(name);
      await learnEars();
    },
  };

  let stopped = false;
  const asBooks = new WeakMap<SpokenText, BookToTell>();
  return {
    now,
    before: readonly(before),
    books: derived(list, (l) => new Set([...Object.keys(l.drive), ...l.unsent])),
    async textOf(bookId) {
      const text = await load(bookId);
      return text && writtenOf(text);
    },
    here: async () => new Set((await local.keys(KEPT)).map((key) => key.slice(KEPT.length))),
    async wholeOf(bookId) {
      const text = await load(bookId);
      const files = filesOf(bookOf(bookId));
      return text && isWhole(text, files) ? { text: fitted(text, files), ebook: text.mended ? await contentsFor(bookId) : null } : null;
    },
    asBook(bookId, text) {
      let it = asBooks.get(text);
      if (!it) {
        it = {
          book: { id: bookId },
          chapters: readable({ list: text.chapters.map(({ units }, i) => ({ path: String(i), units })) }),
          toc: readable(text.chapters.map(({ title }, chapter) => ({ title, place: { chapter, unit: 0 } }))),
          files: { text: (path) => Promise.resolve(text.html(Number(path))) },
          isHeard: true,
        };
        asBooks.set(text, it);
      }
      return it;
    },
    sync() {
      syncing ??= exchange()
        .catch((err: unknown) => console.warn('bard spoken: could not exchange with Drive:', err))
        .finally(() => (syncing = null));
      return syncing;
    },
    writer,
    start() {
      if (!scribe) return;
      void learnEars().catch(() => {});
      void run();
    },
    stop() {
      stopped = true;
      clearTimeout(again);
      scribe?.stop();
      stops.forEach((stop) => stop());
    },
  };
}

const readable = <T>(value: T): Readable<T> => readonly(writable(value));
function safely(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
