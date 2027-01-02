/**
 * An audiobook as the voice of the ebook of the same book. The listener says which two belong together (`PairStore`);
 * once the audiobook is written down, a device finds the ebook's sentences in it, and from then on the two are one book:
 * the ebook, as if the voice were inside. The audiobook's own place is never changed by that: it goes along to the
 * ebook, and comes back from there when the two are parted.
 */
import { get, readonly, writable, type Readable } from 'svelte/store';
import { NO_PAIRS, wantedPair, type AllPairs } from '../core/pairing/pairs';
import { pathStart, tableKeyOf } from '../core/pairing/table';
import type { Narration } from '../core/reading/narration';
import { isHeard } from '../core/reading/units';
import type { IndexEntry } from '../core/library/index';
import { isReset, listenedAtOf, timeOf, type Bookmark, type ProgressRecord } from '../core/sync/records';
import { bookMsAt, findPlace, partsOfEntry, type FilePlace } from '../core/sync/place';
import type { PairStore } from '../core/sync/pairStore';
import type { SyncEngine } from '../core/sync/syncEngine';
import { isEbook, type Book, type Library } from '../core/types';
import type { ShownBooks } from './shownBooks';
import type { Spoken } from './spoken';
import { UnreadableError, type OtherVoice, type Reading } from './reading';

/** How a pair is getting on. */
export type PairStep =
  | 'ready'
  /** The audiobook isn't written down, or not all of it. */
  | 'text'
  /** Bard is looking for the sentences. */
  | 'finding'
  /** The audiobook says something else than the ebook. */
  | 'other'
  | 'offline'
  | 'failed';

export interface PairState {
  audioId: string;
  step: PairStep;
}

export interface Pairing {
  /** By ebook: those the listener has put together, if both are in the library. */
  pairs: Readable<Record<string, PairState>>;
  /** What the listener said, as it is stored. */
  store: PairStore;
  load(): Promise<void>;
  sync(): Promise<void>;
  /** Resolves once it is stored. The rest shows in `pairs`. */
  pair(ebookId: string, audioId: string): Promise<void>;
  /** The two are two books again, each with the place where the book was last. */
  part(ebookId: string): Promise<void>;
  /** For `Reading`. */
  voiceOf(ebookId: string): OtherVoice | null;
  /** The ebook that an audiobook is the voice of, or shall be. */
  ebookFor(audioId: string): string | null;
  /** A place is being carried from one to the other: nothing was read or heard. */
  isCarrying(bookId: string): boolean;
  /** Looks for what can go on. */
  soon(): void;
  stop(): void;
}

export interface PairingDeps {
  store: PairStore;
  books: ShownBooks;
  library: Readable<Library>;
  progress: Readable<Record<string, ProgressRecord>>;
  spoken: Pick<Spoken, 'wholeOf' | 'books' | 'sync'>;
  reading: () => Reading;
  sync: Pick<SyncEngine, 'save' | 'setFinished' | 'loadBookmarks' | 'saveBookmarks'>;
  /** The audiobook's files as they are measured. */
  entryOf(book: Book): Promise<IndexEntry>;
  hasDrive(): boolean;
  /** The book in the player, and whether it plays. */
  current(): { bookId: string; playing: boolean } | null;
  /** Pauses, and resolves once its place is stored. */
  rest(): Promise<void>;
  /** The paused book in the player goes there. */
  goTo(place: FilePlace): Promise<unknown>;
  /** In place of the one in the player. */
  open(book: Book): Promise<unknown>;
  /** They are one book now. */
  onPaired?(ebook: Book, audiobook: Book): void;
}

/** What changes comes in groups. */
const SOON_MS = 1_000;

export function createPairing(deps: PairingDeps): Pairing {
  const { store, books, library, progress, spoken, sync } = deps;
  const pairs = writable<Record<string, PairState>>({});
  let all: AllPairs = NO_PAIRS;
  let stopped = false;
  const carrying = new Set<string>();
  /** What hinders a pair on this device just now. */
  const steps = new Map<string, PairStep>();
  /** The ebook that is being looked at: it counts as paired for `Reading`. */
  let trying: { ebookId: string; audioId: string } | null = null;

  const wanted = (ebookId: string): string | null => wantedPair(all, books.rawLibrary(), ebookId);
  function stepOf(ebookId: string, audioId: string): PairStep {
    if (books.voiceOf(ebookId) === audioId) return 'ready';
    const { done } = all.books[ebookId]!;
    if (done?.is === 'other' && done.key === books.soundKey(audioId)) return 'other';
    return steps.get(ebookId) ?? 'finding';
  }
  const show = (): void =>
    pairs.set(
      Object.fromEntries(
        Object.keys(all.books).flatMap((id) => {
          const audioId = wanted(id);
          return audioId === null ? [] : [[id, { audioId, step: stepOf(id, audioId) }] as const];
        }),
      ),
    );

  function voiceOf(ebookId: string): OtherVoice | null {
    const audioId = trying?.ebookId === ebookId ? trying.audioId : books.voiceOf(ebookId);
    const book = audioId === undefined ? undefined : books.rawBook(audioId);
    if (!book) return null;
    return {
      key: tableKeyOf(books.soundKey(book.id)),
      parts: () => books.rawEntry(book.id)?.parts ?? [],
      async sounds() {
        const offline = (): never => {
          throw new UnreadableError('offline');
        };
        let text = (await spoken.wholeOf(book.id).catch(offline))?.text;
        if (!text) {
          // New on this device: it doesn't know yet what Drive has.
          if (!deps.hasDrive()) return offline();
          await spoken.sync();
          text = (await spoken.wholeOf(book.id).catch(offline))?.text;
        }
        if (!text) throw new UnreadableError('silent');
        const entry = await deps.entryOf(book).catch(offline);
        const lengths = new Map(entry.parts.map((p) => [p.fileId, p.durationMs]));
        return book.parts.map(({ fileId, size, ext }) => {
          const part = text.parts.find((p) => p.fileId === fileId)!;
          return { fileId, size, ext, durationMs: lengths.get(fileId) ?? part.toMs, lines: part.lines };
        });
      },
    };
  }

  // ---- from one to the other

  const fileOf = (n: Narration, fileId: string): number => n.table.audio.findIndex((a) => a.fileId === fileId);
  /** A place of the audiobook, in the ebook. */
  function inEbook(n: Narration, entry: IndexEntry, p: { partFileId?: string; partOffsetMs?: number; bookPositionMs: number }): FilePlace | null {
    const { parts } = partsOfEntry(entry);
    const { partIndex, offsetMs } = findPlace(p, parts);
    const file = fileOf(n, parts[partIndex]?.fileId ?? '');
    return file < 0 ? null : n.placeAt(file, offsetMs);
  }
  /** And back. */
  function inAudiobook(n: Narration, entry: IndexEntry, p: FilePlace): FilePlace | null {
    const heard = n.toAudio(p);
    const file = n.parts.parts.findIndex((part) => part.fileId === heard.partFileId);
    const { parts } = partsOfEntry(entry);
    const index = parts.findIndex((part) => part.fileId === n.table.audio[file]?.fileId);
    if (index < 0) return null;
    const partOffsetMs = heard.partOffsetMs ?? 0;
    return { partFileId: parts[index]!.fileId, partOffsetMs, bookPositionMs: bookMsAt(index, partOffsetMs, parts) };
  }

  /** What was heard or read later than the other, and is no reset. */
  function laterThan(one: string, other: string): ProgressRecord | null {
    const [a, b] = [get(progress)[one], get(progress)[other]];
    if (!a || isReset(a) || (a.bookPositionMs <= 0 && !a.finished)) return null;
    return !b || timeOf(listenedAtOf(a)) > timeOf(listenedAtOf(b)) ? a : null;
  }
  async function put(bookId: string, { speed, finished, ...was }: ProgressRecord, place: FilePlace): Promise<void> {
    carrying.add(bookId);
    try {
      await sync.save({ bookId, partFileId: place.partFileId, partOffsetMs: place.partOffsetMs, bookPositionMs: place.bookPositionMs, speed, finished, listenedAt: listenedAtOf({ ...was, speed, finished }) });
    } finally {
      carrying.delete(bookId);
    }
  }
  async function takeAlong(ebookId: string, audioId: string, n: Narration): Promise<void> {
    const entry = books.rawEntry(audioId);
    const was = laterThan(audioId, ebookId);
    const place = entry && was && inEbook(n, entry, was);
    if (!place) return;
    await put(ebookId, was, place);
    // Or the player would go on from where it stands, and store that over it.
    if (deps.current()?.bookId === ebookId) await deps.goTo(place);
  }
  /** What was heard is at a file of the audiobook: that is known without the ebook, too. */
  function whereHeard(entry: IndexEntry, p: ProgressRecord): FilePlace | null {
    const { parts } = partsOfEntry(entry);
    const index = parts.findIndex((part) => p.partFileId !== undefined && p.partFileId.includes(`!${pathStart(part.fileId)}`));
    const partOffsetMs = p.partOffsetMs ?? 0;
    return index < 0 ? null : { partFileId: parts[index]!.fileId, partOffsetMs, bookPositionMs: bookMsAt(index, partOffsetMs, parts) };
  }
  /** `n` null: the ebook isn't at hand. `isGone`: for good, and what was only marked there counts for nothing any more. */
  async function giveBack(ebookId: string, audioId: string, n: Narration | null, isGone = false): Promise<void> {
    const entry = books.rawEntry(audioId);
    const [now, mine] = [get(progress)[ebookId], get(progress)[audioId]];
    if (!entry || !now) return;
    const isLater = !mine || timeOf(listenedAtOf(now)) > timeOf(listenedAtOf(mine));
    if (isReset(now)) {
      if (mine && isLater) await put(audioId, now, { partFileId: '', partOffsetMs: 0, bookPositionMs: 0 });
      return;
    }
    const was = laterThan(ebookId, audioId);
    // A page after the last spoken word is nowhere in the audiobook.
    const place = was && (was.finished || !n?.parts.over?.(was)) ? (n ? inAudiobook(n, entry, was as FilePlace) : whereHeard(entry, was)) : null;
    if (place) return put(audioId, was!, place);
    // It was only marked, and nothing heard or read since.
    if (!isGone && now.finished !== (mine?.finished ?? false)) {
      carrying.add(audioId);
      await sync.setFinished(audioId, now.finished, entry.parts[0]?.fileId).finally(() => carrying.delete(audioId));
    }
  }
  async function copyMarks(from: string, to: string, moved: (b: Bookmark) => FilePlace | null): Promise<void> {
    const marks = (await sync.loadBookmarks(from)).filter((b) => !b.deleted);
    const there = new Set(marks.length ? (await sync.loadBookmarks(to)).map((b) => b.id) : []);
    const news = marks.flatMap((b) => {
      const place = there.has(b.id) ? null : moved(b);
      return place ? [{ ...b, partFileId: place.partFileId, partOffsetMs: place.partOffsetMs, bookPositionMs: place.bookPositionMs }] : [];
    });
    if (news.length) await sync.saveBookmarks(to, news);
  }

  // ---- one pair after another

  async function settle(ebookId: string, audioId: string, key: string, is: 'ready' | 'other'): Promise<void> {
    await store.settle(ebookId, audioId, { key, is });
    void store.sync();
  }

  async function look(ebookId: string, audioId: string): Promise<void> {
    const key = books.soundKey(audioId);
    const isNew = books.voiceOf(ebookId) !== audioId;
    if (isNew) {
      if (stepOf(ebookId, audioId) === 'other' || steps.get(ebookId) === 'failed') return;
      // Before the text of the whole ebook is read.
      const text = await spoken.wholeOf(audioId).catch(() => undefined);
      if (!text) return void steps.set(ebookId, text === null ? 'text' : 'offline');
    } else if (!laterThan(audioId, ebookId) || deps.reading().isOpen(ebookId)) return;
    // It goes on where it is: the place comes along once it stops.
    const inPlayer = deps.current();
    const isHere = inPlayer?.bookId === audioId;
    if (isHere && inPlayer.playing) return void steps.set(ebookId, 'finding');
    if (inPlayer?.bookId === ebookId && inPlayer.playing) return;
    steps.set(ebookId, 'finding');
    show();
    trying = { ebookId, audioId };
    try {
      const n = await deps.reading().narrationOf(ebookId);
      if (wanted(ebookId) !== audioId || books.soundKey(audioId) !== key) return; // another word of the listener's
      if (deps.current()?.bookId === audioId) {
        if (deps.current()!.playing) return;
        await deps.rest();
      }
      if (deps.current()?.bookId === ebookId && deps.current()!.playing) return;
      await takeAlong(ebookId, audioId, n);
      if (isNew) {
        // `Reading` may have known it from when the two were one book before, and then it says nothing.
        books.setNarration(ebookId, { parts: n.parts.parts, chapters: n.chapters });
        const entry = books.rawEntry(audioId)!;
        await copyMarks(audioId, ebookId, (b) => inEbook(n, entry, b));
        await settle(ebookId, audioId, key, 'ready');
      }
    } catch (err) {
      const why = err instanceof UnreadableError ? err.why : 'failed';
      if (why === 'other') await settle(ebookId, audioId, key, 'other');
      else steps.set(ebookId, why === 'offline' ? 'offline' : why === 'silent' ? 'text' : 'failed');
      if (why === 'failed') console.warn('bard: could not put two books together:', err);
      return;
    } finally {
      trying = null;
    }
    steps.delete(ebookId);
    const [ebook, audiobook] = [get(library).books[ebookId], get(library).books[audioId]];
    if (!ebook || !audiobook || books.voiceOf(ebookId) !== audioId) return;
    if (isNew) deps.onPaired?.(ebook, audiobook);
    if (isHere && deps.current()?.bookId === audioId) await deps.open(ebook);
  }

  /** The ebook is gone, and the audiobook is a book of its own again: what was heard of the two counts for it. */
  async function left(ebookId: string): Promise<void> {
    const pair = all.books[ebookId]!;
    const raw = books.rawLibrary();
    const audiobook = raw?.books[pair.to ?? ''];
    if (pair.done?.is === 'ready' && audiobook && !isEbook(audiobook) && !raw!.books[ebookId]) await giveBack(ebookId, audiobook.id, null, true);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | null = null;
  let again = false;
  function soon(): void {
    if (stopped || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, SOON_MS);
  }
  /** One at a time. Never rejects. */
  function run(): Promise<void> {
    again = true;
    running ??= (async () => {
      while (again && !stopped) {
        again = false;
        for (const ebookId of Object.keys(all.books)) {
          const audioId = wanted(ebookId);
          if (audioId === null) await inTurn(() => left(ebookId)).catch((err: unknown) => console.warn('bard: could not give a place back:', err));
          else if (!stopped) await inTurn(() => look(ebookId, audioId)).catch((err: unknown) => console.warn('bard: could not look at a pair:', err));
        }
        show();
      }
    })().finally(() => (running = null));
    return running;
  }
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = turn.then(work);
    turn = mine.catch(() => {});
    return mine;
  };

  const stops = [
    store.watch((now) => {
      all = now;
      books.pairsChanged();
      show();
      soon();
    }),
    library.subscribe(() => {
      show();
      soon();
    }),
    spoken.books.subscribe(soon),
  ];

  async function apart(ebookId: string): Promise<void> {
    await store.change(ebookId, null);
    books.setNarration(ebookId, null);
    steps.delete(ebookId);
    void store.sync();
  }

  return {
    pairs: readonly(pairs),
    store,
    load: () => store.load(),
    async sync() {
      await store.sync();
      soon();
    },
    async pair(ebookId, audioId) {
      steps.delete(ebookId);
      // Each has one other.
      for (const [id, { to }] of Object.entries(all.books)) if (to === audioId && id !== ebookId) await this.part(id);
      if (wanted(ebookId) !== null) await this.part(ebookId);
      await store.change(ebookId, audioId);
      void store.sync();
      void run();
    },
    async part(ebookId) {
      // Nothing came of it yet, and what is being looked for can go on for a while.
      if (books.voiceOf(ebookId) === undefined) return apart(ebookId);
      await inTurn(async () => {
        const audioId = books.voiceOf(ebookId);
        if (audioId === undefined) return apart(ebookId);
        const isHere = deps.current()?.bookId === ebookId;
        if (isHere) await deps.rest();
        // Without the two at hand, only what was heard is known in the audiobook, and not what was read.
        const n = await deps.reading().narrationOf(ebookId).catch(() => null);
        const entry = books.rawEntry(audioId);
        await giveBack(ebookId, audioId, n);
        if (n && entry) {
          await copyMarks(ebookId, audioId, (b) => (isHeard(b) ? inAudiobook(n, entry, b as FilePlace) : null));
        }
        await apart(ebookId);
        const audiobook = get(library).books[audioId];
        if (isHere && audiobook) await deps.open(audiobook).catch(() => {});
      });
    },
    voiceOf,
    ebookFor: (audioId) => Object.keys(all.books).find((id) => wanted(id) === audioId) ?? null,
    isCarrying: (bookId) => carrying.has(bookId),
    soon,
    stop() {
      stopped = true;
      clearTimeout(timer);
      stops.forEach((stop) => stop());
    },
  };
}
