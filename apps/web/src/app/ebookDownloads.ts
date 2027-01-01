/**
 * Plan 4.5 Task 6: ebooks kept on the device. The page keeps the texts, fonts and pictures, on every platform; the
 * narration is the whole EPUB, which only the native part can load. Audiobooks go to `base` as they are.
 */
import { get, type Readable } from 'svelte/store';
import { partsKeyOf } from '../core/library/index';
import { dropEbook, EBOOK_PIN_PREFIX, isPin, keptKeyOf, NoRoomError, type EbookPin } from '../core/reading/ebookFiles';
import { soundBytesOf } from '../core/pairing/pairs';
import { isEbook, type Book } from '../core/types';
import type { DownloadStatus, Downloads, KeyValueStore } from '../platform/types';
import { library } from '../ui/stores/app';
import { UnreadableError, type Reading } from './reading';

/** Without a connection the texts are asked for again at the next sign of one, or this much later. */
const AGAIN_MS = 60_000;
const NONE: DownloadStatus = { state: 'none' };

type Text = { state: 'going'; done: number; total: number; waits?: true } | { state: 'failed'; full: boolean };

export class EbookDownloads implements Downloads {
  readonly available: boolean;
  readonly narration: boolean;
  private readonly pins = new Map<string, EbookPin>();
  private readonly texts = new Map<string, Text>();
  private readonly runs = new Map<string, AbortController>();
  /** The last run of each, also one that was stopped: it ends a moment later. */
  private readonly work = new Map<string, Promise<void>>();
  /** The native part was asked for these, and hasn't said anything of them yet. */
  private readonly asked = new Set<string>();
  private readonly subscribers = new Set<(bookId: string, s: DownloadStatus) => void>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly stops: Array<() => void>;

  constructor(
    private readonly base: Downloads,
    private readonly deps: {
      local: KeyValueStore;
      reading(): Reading;
      /** By ebook: the audiobook that is its voice. What that one keeps is the ebook's sound then, on every platform. */
      paired?: Readable<ReadonlyMap<string, string>>;
      /** The listener asked for this book, or took it away or cancelled it. */
      byHand?(bookId: string, what: 'asked' | 'left'): void;
    },
  ) {
    this.available = base.available;
    this.narration = base.narration;
    this.stops = [
      base.subscribe((bookId, s) => {
        this.asked.delete(bookId);
        if (this.pins.has(bookId)) this.tell(bookId);
        else for (const fn of [...this.subscribers]) fn(bookId, s);
        const ebook = this.ebookOf(bookId);
        if (ebook === undefined) return;
        this.asked.delete(ebook);
        if (s.state === 'done') this.adopt(ebook);
        if (this.pins.has(ebook)) this.tell(ebook);
      }),
      library.subscribe(() => this.renew()),
      deps.paired?.subscribe(() => {
        this.pins.forEach((_, id) => this.tell(id));
        this.adoptAll();
      }) ?? (() => {}),
    ];
  }

  private isReady = false;
  private adoptAll(): void {
    for (const ebook of this.deps.paired ? get(this.deps.paired).keys() : []) this.adopt(ebook);
  }
  /** Its audiobook is here, or on its way, from before they were one book: the ebook is kept with it, or nothing would lead to it without a connection. */
  private adopt(id: string): void {
    const pin = this.pins.get(id);
    if (!this.isReady || pin?.narration || !['done', 'downloading'].includes(this.stateOf(id).state)) return;
    this.pins.set(id, { ...(pin ?? { v: 1 }), narration: true });
    void this.save(id).catch(() => {});
    if (pin?.key === undefined && !this.runs.has(id)) void this.keepText(id);
    this.tell(id);
  }

  private voiceOf(ebookId: string): string | undefined {
    return this.deps.paired && get(this.deps.paired).get(ebookId);
  }
  private ebookOf(audioId: string): string | undefined {
    return this.deps.paired && [...get(this.deps.paired)].find(([, audio]) => audio === audioId)?.[0];
  }
  /** Whether the sound of this ebook can be kept. */
  private hasSound(id: string): boolean {
    return this.voiceOf(id) === undefined ? this.narration : this.available;
  }
  /** What `base` knows its sound by. */
  private soundOf(id: string): string {
    return this.voiceOf(id) ?? id;
  }
  /** How its sound is getting on. After a start the web has no status, but knows what is here. */
  private stateOf(id: string): DownloadStatus {
    const sound = this.soundOf(id);
    const status = this.base.status(sound);
    return status.state === 'none' && this.base.isDownloaded(sound) ? { state: 'done', bytes: this.soundBytes(id) } : status;
  }
  private soundBytes(bookId: string): number {
    const book = get(library).books[bookId];
    return book ? soundBytesOf(book, get(library), this.deps.paired ? get(this.deps.paired) : new Map()) : 0;
  }

  async download(book: Book, { narration, byItself }: { narration?: boolean; byItself?: boolean } = {}): Promise<void> {
    if (!byItself) this.deps.byHand?.(book.id, 'asked');
    if (!isEbook(book)) return this.base.download(book, { byItself });
    const { id } = book;
    const before = this.pins.get(id);
    const whole = this.hasSound(id) && (narration ?? before?.narration ?? false);
    const voice = this.voiceOf(id);
    this.pins.set(id, { ...(before ?? { v: 1 }), narration: whole });
    if (before?.key !== partsKeyOf(book) && !this.runs.has(id)) void this.keepText(id);
    if (whole) this.asked.add(id);
    this.tell(id);
    try {
      await this.save(id);
      if (whole) await this.base.download((voice !== undefined && get(library).books[voice]) || book, { byItself });
    } catch (err) {
      this.asked.delete(id);
      this.tell(id);
      throw err;
    }
  }

  /** Texts that were here before stay, unless the ones of a newer version have taken their place already. */
  cancel(bookId: string): void {
    this.deps.byHand?.(bookId, 'left');
    this.base.cancel(this.soundOf(bookId));
    const pin = this.pins.get(bookId);
    if (!pin) return;
    this.asked.delete(bookId);
    this.stop(bookId);
    if (pin.key !== undefined) {
      this.pins.set(bookId, { ...pin, narration: false });
      this.texts.delete(bookId);
      void this.save(bookId).then(() => this.dropLost(bookId)).catch(() => {});
    } else {
      void this.unpin(bookId).catch(() => {});
    }
    this.tell(bookId);
  }

  private async dropLost(bookId: string): Promise<void> {
    await this.work.get(bookId);
    const pin = this.pins.get(bookId);
    if (!pin || this.runs.has(bookId) || (await keptKeyOf(this.deps.local, bookId)) === pin.key) return;
    if (this.pins.get(bookId) !== pin || this.runs.has(bookId)) return; // asked for again meanwhile
    await this.unpin(bookId);
    this.tell(bookId);
  }

  async remove(bookId: string): Promise<void> {
    this.deps.byHand?.(bookId, 'left');
    if (!this.pins.has(bookId)) return this.base.remove(bookId);
    if (this.hasSound(bookId)) await this.base.remove(this.soundOf(bookId)); // first: if that fails all goes on as it was
    this.stop(bookId);
    this.asked.delete(bookId);
    await this.unpin(bookId);
    // On the page just now: it goes with the books that weren't opened for long.
    if (!this.deps.reading().isOpen(bookId)) await dropEbook(this.deps.local, bookId);
    this.tell(bookId);
  }

  status(bookId: string): DownloadStatus {
    const pin = this.pins.get(bookId);
    if (!pin) return this.base.status(bookId);
    const text = this.texts.get(bookId);
    const sound = pin.narration ? this.stateOf(bookId) : NONE;
    if (sound.state === 'error') return sound;
    if (text?.state === 'failed') return { state: 'error', message: 'The text could not be kept', ...(text.full ? { why: 'full' } : {}) };
    const size = pin.narration ? this.soundBytes(bookId) : 0;
    if (text || sound.state === 'downloading' || this.asked.has(bookId)) {
      const [done, total] = text ? [text.done, text.total] : [pin.bytes ?? 0, pin.bytes ?? 0];
      const ofSound = sound.state === 'downloading' ? sound : { bytesDone: sound.state === 'done' ? sound.bytes : 0, bytesTotal: size, waits: undefined };
      const waits = text && !text.waits ? undefined : (ofSound.waits ?? (text ? 'connection' : undefined));
      return { state: 'downloading', bytesDone: done + ofSound.bytesDone, bytesTotal: total + (ofSound.bytesTotal || size), ...(waits ? { waits } : {}) };
    }
    const bytes = pin.bytes ?? 0;
    return sound.state === 'done' ? { state: 'done', bytes: bytes + sound.bytes } : { state: 'done', bytes, textOnly: true };
  }

  subscribe(fn: (bookId: string, s: DownloadStatus) => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  isDownloaded(bookId: string): boolean {
    return this.pins.has(bookId) ? this.status(bookId).state === 'done' : this.base.isDownloaded(bookId);
  }

  hasPart(bookId: string, fileId: string): boolean {
    return this.base.hasPart(bookId, fileId);
  }

  async usage(): ReturnType<Downloads['usage']> {
    const { perBook, totalBytes, quotaBytes } = await this.base.usage();
    let texts = 0;
    for (const [id, { bytes }] of this.pins) {
      if (bytes === undefined) continue;
      perBook[id] = (perBook[id] ?? 0) + bytes;
      texts += bytes;
    }
    for (const [ebook, audio] of this.deps.paired ? get(this.deps.paired) : []) {
      // One without the ebook's text stays to be removed by itself.
      if (perBook[audio] === undefined || !this.pins.has(ebook)) continue;
      perBook[ebook] = (perBook[ebook] ?? 0) + perBook[audio];
      delete perBook[audio];
    }
    return { perBook, totalBytes: totalBytes + texts, quotaBytes };
  }

  /** Goes on with what an earlier page didn't end. */
  async hydrate(): Promise<void> {
    const { local } = this.deps;
    for (const key of await local.keys(EBOOK_PIN_PREFIX)) {
      const id = key.slice(EBOOK_PIN_PREFIX.length);
      const pin = await local.get<EbookPin>(key);
      if (isPin(pin) && !this.pins.has(id)) this.pins.set(id, pin);
    }
    this.renew();
    for (const id of this.pins.keys()) this.tell(id);
    await this.base.hydrate();
    this.isReady = true;
    this.adoptAll();
    if (!this.narration) return;
    // The phone has its sound, but the page's own store was emptied.
    for (const [id, book] of Object.entries(get(library).books)) {
      if (!isEbook(book) || this.pins.has(id) || this.base.status(id).state === 'none') continue;
      this.pins.set(id, { v: 1, narration: true });
      await this.save(id);
      void this.keepText(id);
    }
  }

  online(): void {
    this.base.online?.();
    for (const id of [...this.timers.keys()]) void this.keepText(id);
  }

  stopAll(): void {
    for (const stop of this.stops) stop();
    for (const id of this.pins.keys()) this.stop(id);
  }

  /**
   * The texts of a book of which Drive has another file by now, or that never came. The native part does the same with the EPUB.
   */
  renew(): void {
    const { books } = get(library);
    for (const [id, pin] of this.pins) {
      const book = books[id];
      if (book && isEbook(book) && pin.key !== partsKeyOf(book) && !this.runs.has(id) && !this.timers.has(id) && this.texts.get(id)?.state !== 'failed') void this.keepText(id);
    }
  }

  private keepText(id: string): Promise<void> {
    const run = this.loadText(id);
    this.work.set(id, run);
    return run;
  }

  private async loadText(id: string): Promise<void> {
    this.stop(id);
    if (this.deps.reading().showsOlder(id)) {
      // Its pages would come from two versions. The reader calls `renew` when it closes.
      if (this.pins.get(id)?.key === undefined) this.texts.set(id, { state: 'going', done: 0, total: 0, waits: true });
      else this.texts.delete(id);
      return this.tell(id);
    }
    const run = new AbortController();
    this.runs.set(id, run);
    const { signal } = run;
    const say = (text: Text): void => {
      this.texts.set(id, text);
      this.tell(id);
    };
    say({ state: 'going', done: 0, total: 0 });
    try {
      const { key, bytes } = await this.deps.reading().keep(id, {
        signal,
        narration: this.hasSound(id),
        onProgress: (done, total) => {
          if (!signal.aborted) say({ state: 'going', done, total });
        },
      });
      signal.throwIfAborted();
      this.pins.set(id, { ...this.pins.get(id)!, key, bytes });
      await this.save(id);
      if (signal.aborted) return;
      this.texts.delete(id);
      this.runs.delete(id);
      this.tell(id);
      this.renew(); // it may have changed once more
    } catch (err) {
      if (signal.aborted) return;
      this.runs.delete(id);
      if (err instanceof UnreadableError && err.why === 'offline') {
        this.timers.set(id, setTimeout(() => void this.keepText(id), AGAIN_MS));
        say({ state: 'going', done: 0, total: 0, waits: true });
      } else {
        say({ state: 'failed', full: err instanceof NoRoomError });
      }
    }
  }

  private stop(id: string): void {
    this.runs.get(id)?.abort();
    this.runs.delete(id);
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }

  private async save(id: string): Promise<void> {
    const pin = this.pins.get(id);
    if (pin) await this.deps.local.set(EBOOK_PIN_PREFIX + id, pin);
  }

  private async unpin(id: string): Promise<void> {
    this.pins.delete(id);
    this.texts.delete(id);
    await this.deps.local.del(EBOOK_PIN_PREFIX + id);
  }

  private tell(id: string): void {
    const s = this.pins.has(id) ? this.status(id) : NONE;
    for (const fn of [...this.subscribers]) fn(id, s);
  }
}
