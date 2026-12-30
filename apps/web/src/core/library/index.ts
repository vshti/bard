/**
 * Shared library index (plan Task 9 + Addenda A6/A8).
 *
 * One entry per book — probed durations, chapters and layered metadata —
 * synced as `library-index.json` in appDataFolder so other devices reuse
 * it instead of re-probing. An entry is (re)built only when it is missing
 * or the book's `partsKey` (per-part `fileId:md5||modifiedTime`) changed.
 */
import { mp3Length } from '../media/mp3';
import { probe } from '../media/probe';
import { driveRangeReader } from '../media/rangeReader';
import type { Uneven } from '../media/uneven';
import { readPackage, type EpubPackage } from '../epub/package';
import { BadZipError, openZip } from '../epub/zip';
import { buildChapters } from '../timeline';
import { CoverCache, imageMime } from './covers';
import {
  mergeBookMeta,
  parseMetadataJson,
  parseOpf,
  type OpfMeta,
  type RawMeta,
} from './sidecars';
import { DriveApiError, RangeNotHonouredError, type DriveClient } from '../drive/driveClient';
import type { AppDataStore } from '../sync/syncEngine';
import type { KeyValueStore } from '../../platform/types';
import type { Book, BookChapter, BookMeta, EpubFile } from '../types';

export interface IndexEntry {
  bookId: string;
  partsKey: string;
  meta: BookMeta;
  /** `since`: when Bard first went by what it measured. A place saved earlier is one of the player's guessed times. */
  parts: Array<{ fileId: string; durationMs: number; uneven?: Uneven; since?: string }>;
  chapters: BookChapter[];
  coverFileId?: string;
  embeddedCover?: boolean;
  /** A6: at least one duration was estimated from file size, not probed. */
  durationEstimated?: boolean;
  /** Its MP3s were asked whether they say how long they are (`mp3.ts`). An older Bard believed their first bit rate. */
  measured?: true;
  /** What was measured, for the next opening: where the book plays now, places still go by the player's guess. */
  next?: IndexEntry;
  /** A8: embedded cover art uploaded to appDataFolder, as `covers/<id>.<ext>`. */
  coverAppDataName?: string;
  /**
   * Plan 1.6 Task 3: Drive couldn't be reached, so durations are guessed and
   * chapters and tags unknown. Plan 1.6.1: such a guess stays on this device,
   * and `ensureRead` replaces it. `false`: a length is estimated, but the files
   * did answer, so reading them again gives nothing new.
   */
  unread?: boolean;
  /** With `unread`, on an ebook: the book itself was read, and only its cover or a file beside it wasn't. */
  namesRead?: true;
  /**
   * An ebook read from a file that isn't the one the library lists. It stays on
   * this device under the listing's key, until the library lists the file as it is.
   */
  unlisted?: true;
  /** Plan 4.1: set on an ebook, whose `parts` and `chapters` are empty. `locked`: why it can't be opened. */
  ebook?: {
    narrated: boolean;
    narrationMs?: number;
    locked?: 'protected' | 'damaged';
    /** Plan 4.2: the length of its text, 60 ms for each character. Known once a device has opened the book. */
    textMs?: number;
  };
}

interface IndexFile {
  schemaVersion: 1;
  entries: Record<string, IndexEntry>;
  /** On this device only: the books read here that Drive's index doesn't have yet. */
  unsent?: string[];
}

/** A guess, or an estimate from before guesses were marked: worth reading the files (again). */
export function needsReading(e: IndexEntry): boolean {
  return e.unread ?? !!e.durationEstimated;
}

/** An MP3 in it may be of another length than it says. */
export function needsMeasuring(e: IndexEntry, book: Book): boolean {
  return !e.measured && !e.ebook && book.parts.some((p) => p.ext === 'mp3');
}

/** Its names are the ones in the book, not a guess from the file's name. */
export function hasOwnNames(e: IndexEntry): boolean {
  return !needsReading(e) || !!e.namesRead;
}

/** Global Constraints: the index syncs as `library-index.json`. */
export const INDEX_FILE = 'library-index.json';
const LOCAL_KEY = 'library-index';
/** Two ways to work out the same length differ by less. */
const SAME_LENGTH_MS = 1_000;
/** While books are being read, they go to Drive at most this often. */
const SEND_EVERY_MS = 45_000;

/**
 * Content identity of a book's parts: per part `fileId:md5||modifiedTime`,
 * joined. Any changed md5 or modifiedTime changes the key and re-triggers
 * probing. Missing md5 (Drive does not always return it) degrades to the
 * modifiedTime identity. An ebook's one file is its EPUB.
 */
export function partsKeyOf(book: Book): string {
  return (book.epub ? [book.epub] : book.parts)
    .map((part) => `${part.fileId}:${part.md5 ?? ''}||${part.modifiedTime ?? ''}`)
    .join(',');
}

/** Drive said no, and would again; anything else, an ignored byte range too, may go better later. */
function isAnswer(err: unknown): boolean {
  return err instanceof DriveApiError && err.status < 500;
}

/** What reading a file at the size of an older one can end in. */
function mayBeAnotherFile(err: unknown): boolean {
  return err instanceof BadZipError || err instanceof RangeNotHonouredError || (err instanceof DriveApiError && err.status === 416);
}

/** An EPUB's own cover is left out above this. */
const MOST_COVER = 10 * 1024 * 1024;

/** The index is shared and read whole, and an EPUB may say anything. */
function capped(text: string | undefined, most: number): string | undefined {
  return text?.slice(0, most).replace(/[\uD800-\uDBFF]$/, ''); // no half of a character
}

/** Its uneven files go by what was measured from now on, or since they first did. */
function sinceNow(entry: IndexEntry, before: IndexEntry | undefined): IndexEntry {
  const now = new Date().toISOString();
  const sinceOf = (fileId: string): string => before?.parts.find((p) => p.fileId === fileId)?.since ?? now;
  return entry.parts.some((p) => p.uneven) ? { ...entry, parts: entry.parts.map((p) => (p.uneven ? { ...p, since: sinceOf(p.fileId) } : p)) } : entry;
}

export class LibraryIndex {
  private entries: Record<string, IndexEntry> = {};
  private readonly covers: CoverCache;
  private loading: Promise<void> | null = null;
  private readonly inFlight = new Map<string, { partsKey: string; run: Promise<IndexEntry> }>();
  private readonly rereading = new Map<string, Promise<IndexEntry>>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** A book was read since the entries were last kept on this device. */
  private hasNews = false;
  /** When they last went to Drive, or were to. */
  private sentAtMs = -Infinity;
  /** Books this device has read, and Drive's index doesn't have yet. */
  private readonly unsent = new Set<string>();
  /** One save at a time: each builds on what the one before put in Drive. */
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private readonly remote: AppDataStore,
    private readonly local: KeyValueStore,
    private readonly drive: DriveClient,
    /** Probe concurrency (plan: 3). */
    private readonly probeConcurrency = 3,
    /** Automatic saves on this device come this long after a book was read; `save()` flushes at once. */
    private readonly saveDelayMs = 5000,
  ) {
    this.covers = new CoverCache(drive, remote, local);
  }

  /** Load the index from the remote; fall back to the local cache when offline. */
  async load(): Promise<void> {
    if (!this.loading) {
      this.loading = this.loadInner().finally(() => {
        this.loading = null;
      });
    }
    return this.loading;
  }

  private async loadInner(): Promise<void> {
    let theirs: Record<string, IndexEntry> | undefined;
    try {
      const file = await this.remote.get(INDEX_FILE);
      theirs = file ? parseIndexFile(file.text)?.entries : {};
    } catch {
      // Offline or unreadable: what this device has.
    }
    const cached = await this.cached();
    const ours = { ...cached.entries, ...this.entries };
    this.entries = ours;
    this.restoreUnsent(cached);
    if (!theirs) return;
    // Drive's count, except where it has nothing or a guess, or this device has read the book since.
    this.entries = { ...theirs };
    for (const [id, entry] of Object.entries(ours)) {
      const their = theirs[id];
      // A book Drive doesn't have at all may be another account's: sent only if it was still to be.
      const better = !needsReading(entry) && !entry.unlisted && !!their && needsReading(their);
      // An older Bard read it anew, and knows nothing of what was measured.
      const measuredHere = !!their && their.partsKey === entry.partsKey && !their.measured && entry.parts.some((p) => p.since);
      if (better || measuredHere) this.unsent.add(id);
      const readHere = entry.unlisted && hasOwnNames(entry);
      if (!their || better || readHere || this.unsent.has(id)) this.entries[id] = entry;
    }
    // For the next start, which shows what is here before Drive answers.
    await this.store().catch((e: unknown) => console.warn('library index: not kept on this device', e));
    if (this.unsent.size > 0) this.scheduleSave();
  }

  private async cached(): Promise<IndexFile> {
    const file = await this.local.get<IndexFile>(LOCAL_KEY);
    return file?.entries && typeof file.entries === 'object' ? file : { schemaVersion: 1, entries: {} };
  }

  private async store(): Promise<void> {
    this.hasNews = false;
    try {
      await this.local.set(LOCAL_KEY, { schemaVersion: 1, entries: this.entries, unsent: [...this.unsent] } satisfies IndexFile);
    } catch (e) {
      this.hasNews = true;
      throw e;
    }
  }

  /**
   * Plan 1.2 Task 8: the local cache only, for the first paint. Never
   * replaces entries a network load already brought in.
   */
  async loadLocal(): Promise<void> {
    if (Object.keys(this.entries).length > 0) return;
    const cached = await this.cached();
    this.entries = { ...cached.entries, ...this.entries };
    this.restoreUnsent(cached);
  }

  private restoreUnsent({ unsent = [] }: IndexFile): void {
    for (const id of unsent) if (this.entries[id] && !needsReading(this.entries[id])) this.unsent.add(id);
  }

  /** Every loaded entry, by book id. */
  all(): Record<string, IndexEntry> {
    return { ...this.entries };
  }

  /** The loaded entry for a book, or undefined when not loaded / not indexed. */
  entry(book: Book): IndexEntry | undefined {
    return this.entries[book.id];
  }

  /**
   * Return the entry for a book, probing its parts only when the entry is
   * missing or the `partsKey` changed. Concurrent calls for the same book
   * share one probe run.
   */
  async ensure(book: Book): Promise<IndexEntry> {
    const partsKey = partsKeyOf(book);
    const existing = this.entries[book.id];
    if (existing && existing.partsKey === partsKey) return existing;
    const inFlight = this.inFlight.get(book.id);
    if (inFlight?.partsKey === partsKey) return inFlight.run;
    if (inFlight) {
      // That one reads the files as they were before a change.
      await inFlight.run.catch(() => {});
      return this.ensure(book);
    }
    const run = this.buildEntry(book, partsKey).finally(() => {
      this.inFlight.delete(book.id);
    });
    this.inFlight.set(book.id, { partsKey, run });
    return run;
  }

  /**
   * Plan 1.6.1: `ensure`, and a guess is read again. While the files still
   * can't be read the guess stays, or gives way to the names of an ebook. One that `ensure` makes now isn't tried twice.
   */
  async ensureRead(book: Book): Promise<IndexEntry> {
    const before = this.entries[book.id];
    const entry = await this.ensure(book);
    if (entry !== before || entry.next || !(needsReading(entry) || needsMeasuring(entry, book))) return entry;
    const running = this.rereading.get(book.id);
    if (running) return running;
    const run = (needsReading(entry) ? this.reread(book, entry) : this.measure(book, entry)).finally(() => this.rereading.delete(book.id));
    this.rereading.set(book.id, run);
    return run;
  }

  private async reread(book: Book, guess: IndexEntry): Promise<IndexEntry> {
    const read = await this.readEntry(book, guess.partsKey);
    // Meanwhile Drive's index may have come, or the files may have changed.
    const now = this.entries[book.id];
    if (now && (!needsReading(now) || now.partsKey !== guess.partsKey)) return now;
    if (read.unread && !read.namesRead) return now ?? guess;
    return this.replace(guess, read);
  }

  /** Asks the MP3s of a book for their length. All of the book is read only if one of them is of another. */
  private async measure(book: Book, entry: IndexEntry): Promise<IndexEntry> {
    const lengths = await this.pool(
      book.parts.filter((p) => p.ext === 'mp3'),
      this.probeConcurrency,
      async ({ fileId, size }) => {
        const { readOnly } = driveRangeReader(this.drive, { id: fileId, size });
        return { fileId, length: await mp3Length({ size, read: readOnly! }) };
      },
    );
    const isOther = lengths.some(({ fileId, length }) => {
      if (!length || length === 'told') return false;
      const known = entry.parts.find((p) => p.fileId === fileId)?.durationMs ?? 0;
      return !!length.uneven || Math.abs(length.durationMs - known) > SAME_LENGTH_MS;
    });
    const read: IndexEntry = isOther ? await this.readEntry(book, entry.partsKey) : { ...entry, measured: true };
    const now = this.entries[book.id];
    if (now !== entry || read.unread) return now ?? entry;
    return this.replace(entry, read);
  }

  private replace(entry: IndexEntry, read: IndexEntry): IndexEntry {
    const isNews = read.parts.some((p) => p.uneven && !entry.parts.some((q) => q.fileId === p.fileId && q.uneven));
    const now = isNews ? { ...entry, measured: true as const, next: read } : read;
    this.put(now);
    return now;
  }

  /** The entry to open a book with: from here on places go by what was measured. */
  opening(entry: IndexEntry): IndexEntry {
    if (!entry.next || this.entries[entry.bookId] !== entry) return entry;
    this.put(sinceNow(entry.next, entry));
    return this.entries[entry.bookId]!;
  }

  /** Plan 4.2: how long an ebook's text is, for the share that was read. Counted when it is opened. Whether that was news. */
  setTextLength(book: Book, textMs: number): boolean {
    const entry = this.entries[book.id];
    if (!entry?.ebook || entry.ebook.textMs === textMs || entry.partsKey !== partsKeyOf(book)) return false;
    this.put({ ...entry, ebook: { ...entry.ebook, textMs } });
    return true;
  }

  /** Write the index to remote and local cache now (cancels the debounce). */
  async save(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    // First, and not in line: a request to Drive may hang.
    await this.store();
    await (this.saving = this.saving.catch(() => {}).then(() => this.send()));
  }

  private async send(): Promise<void> {
    const sent = new Map<string, IndexEntry>();
    for (const id of this.unsent) if (this.entries[id]) sent.set(id, this.entries[id]!);
    if (sent.size === 0) return;
    this.sentAtMs = Date.now();
    try {
      // Only what was read here is new; the rest of Drive's index stays as it is there.
      const file = await this.remote.get(INDEX_FILE);
      const theirs = file ? (parseIndexFile(file.text)?.entries ?? {}) : {};
      const merged: IndexFile = { schemaVersion: 1, entries: { ...theirs, ...Object.fromEntries(sent) } };
      await this.remote.put(INDEX_FILE, JSON.stringify(merged));
      for (const [id, entry] of sent) if (this.entries[id] === entry) this.unsent.delete(id);
    } catch (e) {
      // The index is a cache: worst case another device re-probes. Keep the
      // local copy so this device stays fast.
      console.warn('library index: remote save failed, kept local copy', e);
      return;
    }
    await this.store();
  }

  /** The first book of a group starts the time: with one that starts anew at each, a long first read would not be kept before its end. */
  private scheduleSave(): void {
    this.saveTimer ??= setTimeout(() => {
      this.saveTimer = null;
      void this.saveSome().catch((e: unknown) => console.warn('library index: not kept on this device', e));
    }, this.saveDelayMs);
  }

  /** Keeps on this device what was read since the last time. To Drive goes the whole file, so that more seldom, and at the end. */
  private async saveSome(): Promise<void> {
    const isOver = !this.hasNews && this.inFlight.size === 0 && this.rereading.size === 0;
    const isDue = isOver || Date.now() - this.sentAtMs >= SEND_EVERY_MS;
    if (!isDue) this.scheduleSave();
    if (isDue) await this.save();
    else if (this.hasNews) await this.store();
  }

  private async buildEntry(book: Book, partsKey: string): Promise<IndexEntry> {
    const entry = sinceNow(await this.readEntry(book, partsKey), this.entries[book.id]);
    // Drive's index may have come meanwhile: no guess over what it has.
    const now = this.entries[book.id];
    if (entry.unread && now?.partsKey === partsKey && !needsReading(now)) return now;
    this.put(entry);
    return entry;
  }

  private put(entry: IndexEntry): void {
    this.entries[entry.bookId] = entry;
    if (entry.unread || entry.unlisted) this.unsent.delete(entry.bookId);
    else this.unsent.add(entry.bookId);
    this.hasNews = true;
    this.scheduleSave();
  }

  private async readEntry(book: Book, partsKey: string): Promise<IndexEntry> {
    if (book.epub) return this.readEbook(book, book.epub, partsKey);
    const { json, opf } = await this.readSidecars(book);
    let unread = false;
    const probes = await this.pool(book.parts, this.probeConcurrency, async (part) => {
      if (part.sizeUnknown) unread = true;
      const { size, read, readOnly } = driveRangeReader(this.drive, { id: part.fileId, size: part.size });
      // `probe` never throws, so a failed read is noted on its way there.
      const noted =
        (reads: typeof read): typeof read =>
        (offset, length) =>
          reads(offset, length).catch((err: unknown) => {
            if (!isAnswer(err)) unread = true;
            throw err;
          });
      return probe({ size, read: noted(read), readOnly: noted(readOnly!) }, part.ext);
    });

    // A6: a part whose duration could not be probed falls back to a
    // size-based estimate at an assumed 64 kbps — never 0.
    let estimated = false;
    const parts = probes.map((result, i) => {
      let durationMs = result.durationMs;
      if (durationMs === null || durationMs === undefined) {
        durationMs = Math.round(((book.parts[i].size * 8) / 64000) * 1000);
        estimated = true;
      }
      return { fileId: book.parts[i].fileId, durationMs, ...(result.uneven ? { uneven: result.uneven } : {}) };
    });
    const totalMs = parts.reduce((sum, part) => sum + part.durationMs, 0);

    // Metadata layering (Task 9): sidecar JSON → OPF → embedded tags →
    // book.title. mergeBookMeta supplies author/narrator/series/description
    // (A3 pickAuthor rules); its title ranking differs, so the title is set
    // here with this task's chain.
    const meta: BookMeta = mergeBookMeta({
      fileName: book.title,
      opf,
      json,
      probe: { durationMs: totalMs },
    });
    const tagTitle = probes.find((result) => result.tags.title)?.tags.title;
    meta.title = json?.title ?? opf?.title ?? tagTitle ?? book.title;

    const entry: IndexEntry = {
      bookId: book.id,
      partsKey,
      meta,
      parts,
      chapters: buildChapters(
        probes.map((result, i) => ({ durationMs: parts[i].durationMs, chapters: result.chapters })),
        meta.title,
      ),
    };
    if (estimated) {
      entry.durationEstimated = true;
      entry.unread = unread;
    } else if (unread) entry.unread = true;
    if (!unread && book.parts.some((p) => p.ext === 'mp3')) entry.measured = true;

    // A8: a sidecar cover wins; otherwise probe-found art is uploaded once
    // to appDataFolder so other devices skip probing.
    if (book.sidecars.cover) {
      entry.coverFileId = book.sidecars.cover;
    } else {
      const cover = probes.find((result) => result.cover)?.cover;
      if (cover) {
        entry.embeddedCover = true;
        entry.coverAppDataName = await this.covers.storeEmbedded(book.id, cover.mime, cover.data);
      }
    }

    return entry;
  }

  /** An EPUB's package and, if wanted, its cover. `lost`: the connection failed the cover. */
  private async openEpub(
    file: { id: string; size: number },
    wantsCover: boolean,
  ): Promise<{ own: EpubPackage; cover?: Uint8Array; lost: boolean }> {
    const zip = await openZip(driveRangeReader(this.drive, file));
    const own = await readPackage(zip);
    if (!wantsCover || !own.coverPath) return { own, lost: false };
    try {
      return { own, cover: await zip.read(own.coverPath, MOST_COVER), lost: false };
    } catch (err) {
      return { own, lost: !(err instanceof BadZipError) };
    }
  }

  /**
   * Plan 4.1 Task 4: names, cover and state of an ebook. Damaged is only what
   * the file itself shows, and only when it was read at its real size: the
   * library may list an older file, or none of its size.
   */
  private async readEbook(book: Book, epub: EpubFile, partsKey: string): Promise<IndexEntry> {
    const { json, opf, lost } = await this.readSidecars(book);
    const ebook: NonNullable<IndexEntry['ebook']> = { narrated: false };
    const wantsCover = !book.sidecars.cover;
    let found: Awaited<ReturnType<LibraryIndex['openEpub']>> | undefined;
    let unlisted = false;
    let unread = lost;
    /** Reads the file as Drive has it now; null when that is how it is listed. */
    const openNow = async () => {
      const now = await this.drive.getFile(epub.fileId);
      const size = Number(now.size ?? 0);
      if (size === epub.size && now.md5 === epub.md5) return null;
      unlisted = true;
      return this.openEpub({ id: epub.fileId, size }, wantsCover);
    };
    const openListed = () => this.openEpub({ id: epub.fileId, size: epub.size }, wantsCover);
    try {
      if (epub.size === 0) {
        found = (await openNow()) ?? (await openListed());
      } else {
        found = await openListed().catch(async (err: unknown) => {
          const now = mayBeAnotherFile(err) ? await openNow() : null;
          if (now) return now;
          throw err;
        });
      }
    } catch (err) {
      if (err instanceof BadZipError) ebook.locked = 'damaged';
      else unread = true;
    }
    const own = found?.own;
    if (found?.lost) unread = true;
    if (own) {
      ebook.narrated = own.narrated;
      if (own.narrationMs !== undefined) ebook.narrationMs = own.narrationMs;
      if (own.protected) ebook.locked = 'protected';
    }

    const entry: IndexEntry = {
      bookId: book.id,
      partsKey,
      // Layered here: with two sources, `mergeBookMeta` would drop authors that differ.
      meta: mergeBookMeta({
        fileName: book.title,
        json: {
          title: json?.title ?? opf?.title ?? capped(own?.title, 500),
          author: json?.author ?? opf?.author ?? capped(own?.author, 500),
          narrator: json?.narrator,
          description: json?.description ?? opf?.description ?? capped(own?.description, 5000),
          // A number counts in its own series only.
          ...(json?.series
            ? { series: json.series, seriesIndex: json.seriesIndex }
            : { series: capped(own?.series, 500), seriesIndex: own?.seriesIndex }),
        },
      }),
      parts: [],
      chapters: [],
      ebook,
    };
    const cover = found?.cover;
    const mime = cover && imageMime(cover);
    if (book.sidecars.cover) {
      entry.coverFileId = book.sidecars.cover;
    } else if (cover && mime) {
      try {
        entry.coverAppDataName = await this.covers.storeEmbedded(book.id, mime, cover);
        entry.embeddedCover = true;
      } catch (err) {
        // Drive refused it, for a full storage say: not tried again until the file changes.
        if (!isAnswer(err)) unread = true;
      }
    }
    if (unread) entry.unread = true;
    if (unread && own) entry.namesRead = true;
    if (unlisted) entry.unlisted = true;
    return entry;
  }

  /**
   * Sidecar contents; parse functions never throw, fetch errors drop the source.
   * `lost`: one failed without an answer from Drive.
   */
  private async readSidecars(book: Book): Promise<{ json?: RawMeta; opf?: OpfMeta; lost: boolean }> {
    let lost = false;
    // A broken or missing sidecar simply does not contribute.
    const dropped = (err: unknown): void => {
      if (!isAnswer(err)) lost = true;
    };
    let json: RawMeta | undefined;
    let opf: OpfMeta | undefined;
    const jobs: Promise<void>[] = [];
    if (book.sidecars.metadataJson) {
      jobs.push(
        this.drive
          .readText(book.sidecars.metadataJson)
          .then((text) => {
            json = parseMetadataJson(text);
          })
          .catch(dropped),
      );
    }
    if (book.sidecars.opf) {
      jobs.push(
        this.drive
          .readText(book.sidecars.opf)
          .then((text) => {
            opf = parseOpf(text);
          })
          .catch(dropped),
      );
    }
    await Promise.all(jobs);
    return { json, opf, lost };
  }

  /** Small promise pool preserving result order (plan: probe concurrency 3). */
  private async pool<T, R>(
    items: T[],
    limit: number,
    fn: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> {
    const results = new Array<R>(items.length);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < items.length) {
        const i = cursor++;
        results[i] = await fn(items[i], i);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
  }
}

function parseIndexFile(text: string): IndexFile | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  if (d.schemaVersion !== 1) return null;
  if (typeof d.entries !== 'object' || d.entries === null) return null;
  return { schemaVersion: 1, entries: d.entries as Record<string, IndexEntry> };
}