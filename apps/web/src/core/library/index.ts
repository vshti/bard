/**
 * Shared library index (plan Task 9 + Addenda A6/A8).
 *
 * One entry per book — probed durations, chapters and layered metadata —
 * synced as `library-index.json` in appDataFolder so other devices reuse
 * it instead of re-probing. An entry is (re)built only when it is missing
 * or the book's `partsKey` (per-part `fileId:md5||modifiedTime`) changed.
 */
import { probe } from '../media/probe';
import { driveRangeReader } from '../media/rangeReader';
import { buildChapters } from '../timeline';
import { CoverCache } from './covers';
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
import type { Book, BookChapter, BookMeta } from '../types';

export interface IndexEntry {
  bookId: string;
  partsKey: string;
  meta: BookMeta;
  parts: Array<{ fileId: string; durationMs: number }>;
  chapters: BookChapter[];
  coverFileId?: string;
  embeddedCover?: boolean;
  /** A6: at least one duration was estimated from file size, not probed. */
  durationEstimated?: boolean;
  /** A8: embedded cover art uploaded to appDataFolder, as `covers/<id>.<ext>`. */
  coverAppDataName?: string;
  /**
   * Plan 1.6 Task 3: Drive couldn't be reached, so durations are guessed and
   * chapters and tags unknown. Stored and used like any entry, as positions
   * are saved on its timeline; only `reread` reads the files again. Entries
   * from before the mark count as read.
   */
  unread?: true;
}

interface IndexFile {
  schemaVersion: 1;
  entries: Record<string, IndexEntry>;
}

/** Global Constraints: the index syncs as `library-index.json`. */
export const INDEX_FILE = 'library-index.json';
const LOCAL_KEY = 'library-index';

/**
 * Content identity of a book's parts: per part `fileId:md5||modifiedTime`,
 * joined. Any changed md5 or modifiedTime changes the key and re-triggers
 * probing. Missing md5 (Drive does not always return it) degrades to the
 * modifiedTime identity.
 */
export function partsKeyOf(book: Book): string {
  return book.parts
    .map((part) => `${part.fileId}:${part.md5 ?? ''}||${part.modifiedTime ?? ''}`)
    .join(',');
}

/** Drive said no, and would again; anything else is a lost connection or sign-in. */
function isAnswer(err: unknown): boolean {
  return err instanceof RangeNotHonouredError || (err instanceof DriveApiError && err.status < 500);
}

export class LibraryIndex {
  private entries: Record<string, IndexEntry> = {};
  private readonly covers: CoverCache;
  private loading: Promise<void> | null = null;
  private readonly inFlight = new Map<string, Promise<IndexEntry>>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly remote: AppDataStore,
    private readonly local: KeyValueStore,
    private readonly drive: DriveClient,
    /** Probe concurrency (plan: 3). */
    private readonly probeConcurrency = 3,
    /** Debounce for automatic saves (plan: 5 s); `save()` flushes at once. */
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
    try {
      const file = await this.remote.get(INDEX_FILE);
      if (file) {
        const parsed = parseIndexFile(file.text);
        if (parsed) {
          this.entries = parsed.entries;
          return;
        }
      }
    } catch {
      // Offline or unreadable — fall back to the local cache below.
    }
    const cached = await this.local.get<IndexFile>(LOCAL_KEY);
    if (cached && typeof cached === 'object' && cached.entries && typeof cached.entries === 'object') {
      this.entries = cached.entries;
    }
  }

  /**
   * Plan 1.2 Task 8: the local cache only, for the first paint. Never
   * replaces entries a network load already brought in.
   */
  async loadLocal(): Promise<void> {
    if (Object.keys(this.entries).length > 0) return;
    const cached = await this.local.get<IndexFile>(LOCAL_KEY);
    if (cached && typeof cached === 'object' && cached.entries && typeof cached.entries === 'object') {
      this.entries = cached.entries;
    }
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
    if (inFlight) return inFlight;
    const run = this.buildEntry(book, partsKey).finally(() => {
      this.inFlight.delete(book.id);
    });
    this.inFlight.set(book.id, run);
    return run;
  }

  /** Write the index to remote and local cache now (cancels the debounce). */
  async save(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const file: IndexFile = { schemaVersion: 1, entries: this.entries };
    const text = JSON.stringify(file);
    try {
      await this.remote.put(INDEX_FILE, text);
    } catch (e) {
      // The index is a cache: worst case another device re-probes. Keep the
      // local copy so this device stays fast.
      console.warn('library index: remote save failed, kept local copy', e);
    }
    await this.local.set(LOCAL_KEY, file);
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, this.saveDelayMs);
  }

  private async buildEntry(book: Book, partsKey: string): Promise<IndexEntry> {
    const entry = await this.readEntry(book, partsKey);
    this.entries[book.id] = entry;
    this.scheduleSave();
    return entry;
  }

  /**
   * Reads a book with an `unread` entry again; null when it still can't be
   * read. Changes no entry: that is `replaceUnread`, and the caller decides,
   * because a book with a position must keep the timeline that position is on.
   */
  async reread(book: Book): Promise<IndexEntry | null> {
    const entry = await this.readEntry(book, partsKeyOf(book));
    return entry.unread ? null : entry;
  }

  /** Puts what `reread` gave in place of the guess. An entry that was read, or is of other files, stays. */
  replaceUnread(read: IndexEntry): void {
    const now = this.entries[read.bookId];
    if (now && !(now.unread && now.partsKey === read.partsKey)) return;
    this.entries[read.bookId] = read;
    this.scheduleSave();
  }

  private async readEntry(book: Book, partsKey: string): Promise<IndexEntry> {
    const { json, opf } = await this.readSidecars(book);
    let unread = false;
    const probes = await this.pool(book.parts, this.probeConcurrency, async (part) => {
      const { size, read } = driveRangeReader(this.drive, { id: part.fileId, size: part.size });
      // `probe` never throws, so a failed read is noted on its way there.
      const noted: typeof read = (offset, length) =>
        read(offset, length).catch((err: unknown) => {
          if (!isAnswer(err)) unread = true;
          throw err;
        });
      return probe({ size, read: noted }, part.ext);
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
      return { fileId: book.parts[i].fileId, durationMs };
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
    if (estimated) entry.durationEstimated = true;
    if (unread) entry.unread = true;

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

  /** Sidecar contents; parse functions never throw, fetch errors drop the source. */
  private async readSidecars(book: Book): Promise<{ json?: RawMeta; opf?: OpfMeta }> {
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
          .catch(() => {
            // A broken or missing sidecar simply does not contribute.
          }),
      );
    }
    if (book.sidecars.opf) {
      jobs.push(
        this.drive
          .readText(book.sidecars.opf)
          .then((text) => {
            opf = parseOpf(text);
          })
          .catch(() => {}),
      );
    }
    await Promise.all(jobs);
    return { json, opf };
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