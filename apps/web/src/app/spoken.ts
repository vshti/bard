/**
 * The text of audiobooks. The Windows app listens to a book once and writes down what is said (`writer`); every device
 * gets that from Drive when the book is opened, and keeps it. What to do with a text is up to the screens.
 */
import { derived, get, readonly, writable, type Readable } from 'svelte/store';
import { inTime } from '../core/drive/timeLimit';
import type { ControllerState } from '../core/player/controller';
import type { IndexEntry } from '../core/library/index';
import { LineMaker, type Word } from '../core/spoken/lines';
import { fitted, further, isWhole, parseTranscript, SPOKEN_FOLDER, type SpokenPart, type Transcript } from '../core/spoken/record';
import { SpokenText } from '../core/spoken/text';
import type { AppDataStore } from '../core/sync/syncEngine';
import { isEbook, type Book, type Library } from '../core/types';
import type { KeyValueStore, Scribe, ScribeTrouble } from '../platform/types';
import type { BookToTell } from './explain';

export type { SpokenHit, SpokenText } from '../core/spoken/text';

/** On this device. */
const KEPT = 'spoken/';
const LIST = 'spoken-list';
const QUEUE = 'spoken-queue';
const READ_LIMIT_MS = 60_000;
const WRITE_LIMIT_MS = 120_000;
/** While a book is written down. More often would only cost. */
const KEEP_EVERY_MS = 20_000;
const SEND_EVERY_MS = 5 * 60_000;
const SHOW_EVERY_MS = 3_000;
/** Without a connection, a sign-in or room. */
const AGAIN_MS = 60_000;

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
  | { is: 'waiting'; why: Extract<ScribeTrouble, 'offline' | 'signin' | 'full'> };

export interface Writer {
  step: Readable<WriterStep>;
  /** Asked for, in this order. The one that is being written is among them. */
  queue: Readable<string[]>;
  all: Readable<boolean>;
  /** Until Bard is closed. */
  failed: Readable<Record<string, ScribeTrouble>>;
  /** Null: not known yet. */
  model: Readable<{ isHere: boolean; bytes: number } | null>;
  add(bookId: string): Promise<void>;
  /** What is written of it stays. */
  drop(bookId: string): Promise<void>;
  /** Here and everywhere. */
  forget(bookId: string): Promise<void>;
  setAll(on: boolean): Promise<void>;
  /** When it is stuck or waits. */
  again(): void;
  /** Everything stops, and the space is free again. */
  removeModel(): Promise<void>;
}

/** The text of a book so far. */
export interface Written {
  text: SpokenText;
  whole: boolean;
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
  /** For Explain. The same one for the same text. */
  asBook(bookId: string, text: SpokenText): BookToTell;
  sync(): Promise<void>;
  /** Only in the Windows app. */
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
    const written = { text: new SpokenText(its, parts, entry?.chapters ?? []), whole: isWhole(its, files) };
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
  const model = writable<{ isHere: boolean; bytes: number } | null>(null);
  const readQueue = scribe ? local.get<Queue>(QUEUE).then((q) => q && queue.set({ bookIds: q.bookIds ?? [], all: q.all === true, without: q.without ?? [] })).catch(() => {}) : Promise.resolve();
  const changeQueue = async (change: (q: Queue) => Queue): Promise<void> => {
    await readQueue;
    queue.update(change);
    await local.set(QUEUE, get(queue)).catch(() => {});
  };
  const learnModel = async (): Promise<boolean> => {
    const { hasModel, modelBytes } = await scribe!.state();
    model.set({ isHere: hasModel, bytes: modelBytes });
    return hasModel;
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
          if (!(await learnModel())) {
            step.set({ is: 'model', part: 0 });
            await scribe.loadModel((part) => mine === turn && step.set({ is: 'model', part }));
            if (!(await learnModel())) throw 'model' satisfies ScribeTrouble;
          }
          if (mine === turn) await write(book, () => mine === turn && !stopped);
        } catch (err) {
          const why = troubleOf(err);
          if (why === 'stopped' || mine !== turn) continue;
          if (why === 'offline' || why === 'signin' || why === 'full') {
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

  async function write(book: Book, isWanted: () => boolean): Promise<void> {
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
    const tell = (): void => {
      const [ms, took] = [heard(), deps.now().getTime() - began.at];
      const leftMs = took > 10_000 && ms > began.heard ? ((total - ms) * took) / (ms - began.heard) : null;
      step.set({ is: 'writing', bookId, part: total ? Math.min(1, ms / total) : 0, leftMs });
    };
    const textNow = (): Transcript => ({ schemaVersion: 1, bookId, updatedAt: deps.now().toISOString(), parts: files.flatMap(({ fileId }) => (parts.has(fileId) ? [parts.get(fileId)!] : [])) });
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
        await scribe!.writeDown({ fileId, ext, fromMs: part.toMs }, (piece: { toMs: number; words: Word[] }) => {
          if (!isWanted()) return;
          const more = maker.hear(piece.words, piece.toMs);
          toMs = piece.toMs;
          part = { ...part, toMs: more.toMs, lines: more.lines.length ? [...part.lines, ...more.lines] : part.lines };
          parts.set(fileId, part);
          text = textNow();
          tell();
          const at = deps.now().getTime();
          if (at - last.shown > SHOW_EVERY_MS) (last.shown = at), show();
          if (at - last.kept > KEEP_EVERY_MS) (last.kept = at), void keep().catch(() => {});
          if (at - last.sent > SEND_EVERY_MS) (last.sent = at), void keep().then(() => send(bookId)).catch(() => {});
        });
        if (!isWanted()) return;
        parts.set(fileId, { ...part, toMs, whole: true, lines: [...part.lines, ...maker.end(toMs)] });
        text = textNow();
      }
      done.add(bookId);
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
    step: readonly(step),
    queue: derived(queue, (q) => q.bookIds),
    all: derived(queue, (q) => q.all),
    failed: readonly(failed),
    model: readonly(model),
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
    again: () => void run(),
    async removeModel() {
      await changeQueue((q) => ({ ...q, bookIds: [], all: false }));
      restart();
      await scribe.removeModel();
      await learnModel();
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
      void learnModel().catch(() => {});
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
