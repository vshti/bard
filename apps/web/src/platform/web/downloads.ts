/**
 * WebDownloads (plan Task 14): book downloads into OPFS.
 *
 * - Files are written in 8 MiB chunks via `DriveClient.readRange` to
 *   `books/<bookId>/<fileId>` (paths from `opfsPaths.ts`, shared with the
 *   service worker). Each chunk is written at its offset and flushed by the
 *   download worker before the next is fetched, so an interrupted download
 *   resumes from the last full chunk.
 * - A book counts as downloaded only when every part reaches its full size.
 *   The expected part sizes are persisted as `books/<bookId>/manifest.json`
 *   so `isDownloaded` (and `hydrate`) still work after a page reload; the
 *   manifest is skipped by usage accounting and is never requested by the
 *   service worker's `local/` route.
 * - `navigator.storage.persist()` is called once, on the first download.
 *
 * The filesystem is injected as a `FileSinkFactory`: the default is OPFS
 * (Step 3 of the plan), tests use an in-memory fake.
 */
import type { DriveClient } from '../../core/drive/driveClient';
import { isEbook, type Book } from '../../core/types';
import type { DownloadStatus, Downloads, FileSink, FileSinkFactory } from '../types';
import type { OpfsRequest, OpfsResult } from './downloadWorker';
import { BOOKS_DIR, MANIFEST_NAME } from './opfsPaths';

export type { FileSink, FileSinkFactory } from '../types';

/** Global chunk size for range reads (plan Task 14: 8 MiB). */
export const CHUNK_BYTES = 8 * 1024 * 1024;


interface Manifest {
  schemaVersion: 1;
  /** Plan 1.2 Task 7 (m7): Drive's checksum and modifiedTime of each part when it was fetched. */
  parts: Array<{ fileId: string; size: number; md5Checksum?: string; modifiedTime?: string }>;
}

function parseManifest(raw: Uint8Array): Manifest | null {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(raw));
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as Manifest).schemaVersion === 1 &&
      Array.isArray((parsed as Manifest).parts)
    ) {
      return parsed as Manifest;
    }
    return null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ OPFS

/** Sends one operation to the OPFS worker (or, in tests, straight to `handleOpfsRequest`). */
export type OpfsCall = (req: OpfsRequest) => Promise<OpfsResult>;

/** A `FileSinkFactory` whose every operation is an `OpfsRequest` (plan 1.1 Task 5). */
export function workerFileSinkFactory(call: OpfsCall): FileSinkFactory {
  return {
    async open(path: string): Promise<FileSink> {
      return {
        size: async () => (await call({ op: 'size', path })) as number,
        read: async () => (await call({ op: 'read', path })) as Uint8Array,
        write: async (data: Uint8Array, at: number) => {
          await call({ op: 'write', path, data, at });
        },
        truncate: async (size: number) => {
          await call({ op: 'truncate', path, size });
        },
        delete: async () => {
          await call({ op: 'remove', path });
        },
      };
    },
    async remove(path: string): Promise<void> {
      await call({ op: 'remove', path });
    },
    async list(dir: string): Promise<string[]> {
      return (await call({ op: 'list', dir })) as string[];
    },
  };
}

/**
 * The production `FileSinkFactory`: OPFS through the dedicated download
 * worker (sync access handles are worker-only). The worker starts on first use.
 */
export function opfsFileSinkFactory(): FileSinkFactory {
  let worker: Worker | null = null;
  let nextId = 0;
  const pending = new Map<number, { resolve: (v: OpfsResult) => void; reject: (e: Error) => void }>();

  const start = (): Worker => {
    const w = new Worker(new URL('./downloadWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<{ id: number; ok: boolean; value?: OpfsResult; name?: string; message?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) {
        p.resolve(e.data.value ?? null);
      } else {
        const err = new Error(e.data.message ?? 'OPFS error');
        err.name = e.data.name ?? 'Error';
        p.reject(err);
      }
    };
    w.onerror = () => {
      // Plan 1.2 Task 14 (m10): after an update the old worker URL is gone.
      for (const p of pending.values()) p.reject(new Error("The download worker didn't load. Reload to finish updating."));
      pending.clear();
      worker = null;
    };
    return w;
  };

  return workerFileSinkFactory((req) => {
    worker ??= start();
    const id = ++nextId;
    const w = worker;
    return new Promise<OpfsResult>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      // Copied, not transferred: the caller still reads `data.length` afterwards.
      w.postMessage({ id, req });
    });
  });
}

// ---------------------------------------------------------- WebDownloads

export class WebDownloads implements Downloads {
  readonly available = true;
  readonly narration = false;

  private readonly drive: DriveClient;
  private readonly fs: FileSinkFactory;

  private readonly statuses = new Map<string, DownloadStatus>();
  private readonly subs = new Set<(bookId: string, s: DownloadStatus) => void>();
  /** Books whose in-flight download should stop after the current chunk. */
  private readonly cancelled = new Set<string>();
  /** In-flight download promises, keyed by book id (dedupe). */
  private readonly active = new Map<string, Promise<void>>();
  /** bookId → expected parts, from the last download or `hydrate`. */
  private readonly known = new Map<string, Array<{ fileId: string; size: number }>>();
  /** bookId → fileId → bytes stored, tracked as chunks commit. */
  private readonly written = new Map<string, Map<string, number>>();
  private persisted = false;

  constructor(drive: DriveClient, fs: FileSinkFactory = opfsFileSinkFactory()) {
    this.drive = drive;
    this.fs = fs;
  }

  async download(book: Book): Promise<void> {
    if (isEbook(book)) throw new Error('An ebook is not downloaded');
    if (this.isDownloaded(book.id)) return;
    const active = this.active.get(book.id);
    if (active) return active;
    const promise = this.runDownload(book);
    this.active.set(book.id, promise);
    try {
      await promise;
    } finally {
      this.active.delete(book.id);
    }
  }

  /**
   * Requests a stop; the in-flight chunk (if any) still commits, then the
   * download ends with status `none`. Partial bytes stay on disk so a later
   * `download` resumes from them. Cancelling an idle book is a no-op; the
   * flag is cleared when that book is downloaded again.
   */
  cancel(bookId: string): void {
    this.cancelled.add(bookId);
  }

  async remove(bookId: string): Promise<void> {
    this.cancelled.add(bookId);
    const active = this.active.get(bookId);
    if (active) {
      try {
        await active; // let the in-flight chunk commit and the loop unwind
      } catch {
        // A concurrent error is not remove's to rethrow.
      }
    }
    this.cancelled.delete(bookId);
    await this.fs.remove(`${BOOKS_DIR}/${bookId}`);
    this.known.delete(bookId);
    this.written.delete(bookId);
    this.setStatus(bookId, { state: 'none' });
  }

  status(bookId: string): DownloadStatus {
    return this.statuses.get(bookId) ?? { state: 'none' };
  }

  subscribe(fn: (bookId: string, s: DownloadStatus) => void): () => void {
    this.subs.add(fn);
    return () => {
      this.subs.delete(fn);
    };
  }

  async usage(): Promise<{ perBook: Record<string, number>; totalBytes: number; quotaBytes: number | null }> {
    const perBook: Record<string, number> = {};
    let totalBytes = 0;
    let files: string[] = [];
    try {
      files = await this.fs.list(BOOKS_DIR);
    } catch {
      files = [];
    }
    for (const rel of files) {
      const base = rel.slice(rel.lastIndexOf('/') + 1);
      if (base === MANIFEST_NAME) continue; // bookkeeping, not audio
      const bookId = rel.split('/')[0] as string;
      let bytes = 0;
      try {
        const fileSink = await this.fs.open(`${BOOKS_DIR}/${rel}`);
        bytes = await fileSink.size();
      } catch {
        bytes = 0;
      }
      perBook[bookId] = (perBook[bookId] ?? 0) + bytes;
      totalBytes += bytes;
    }
    let quotaBytes: number | null = null;
    try {
      quotaBytes = (await navigator.storage?.estimate?.())?.quota ?? null;
    } catch {
      quotaBytes = null;
    }
    return { perBook, totalBytes, quotaBytes };
  }

  hasPart(bookId: string, fileId: string): boolean {
    const size = this.known.get(bookId)?.find((p) => p.fileId === fileId)?.size;
    return size !== undefined && (this.written.get(bookId)?.get(fileId) ?? 0) >= size;
  }

  isDownloaded(bookId: string): boolean {
    const parts = this.known.get(bookId);
    const bytes = this.written.get(bookId);
    if (!parts || !bytes) return false;
    return parts.every((p) => (bytes.get(p.fileId) ?? 0) >= p.size);
  }

  /**
   * Repopulates the in-memory part sizes from the persisted manifests. Startup
   * calls this so `isDownloaded` is correct immediately after a page reload
   * (the sync `boolean` signature cannot probe OPFS on demand).
   */
  async hydrate(): Promise<void> {
    let files: string[] = [];
    try {
      files = await this.fs.list(BOOKS_DIR);
    } catch {
      return;
    }
    const bookIds = new Set(files.map((f) => f.split('/')[0] as string));
    for (const bookId of bookIds) {
      try {
        const raw = (await this.fs.open(`${BOOKS_DIR}/${bookId}/${MANIFEST_NAME}`)).read();
        const manifest = parseManifest(await raw);
        if (!manifest) continue;
        const bytes = new Map<string, number>();
        for (const part of manifest.parts) {
          let size = 0;
          try {
            const partSink = await this.fs.open(`${BOOKS_DIR}/${bookId}/${part.fileId}`);
            size = await partSink.size();
          } catch {
            size = 0;
          }
          bytes.set(part.fileId, size);
        }
        this.known.set(bookId, manifest.parts);
        this.written.set(bookId, bytes);
      } catch {
        // Book dir without a readable manifest — skip it.
      }
    }
  }

  // ------------------------------------------------------------ internals

  private async runDownload(book: Book): Promise<void> {
    const bookId = book.id;
    if (book.parts.some((p) => p.sizeUnknown)) {
      const message = 'The size of a file is not known yet';
      this.setStatus(bookId, { state: 'error', message });
      throw new Error(message);
    }
    this.cancelled.delete(bookId);
    const parts = book.parts.map((p) => ({
      fileId: p.fileId,
      size: p.size,
      ...(p.md5 ? { md5Checksum: p.md5 } : {}),
      ...(p.modifiedTime ? { modifiedTime: p.modifiedTime } : {}),
    }));
    this.known.set(bookId, parts);
    // m7: a part replaced in Drive since the bytes on disk were fetched
    // restarts from 0; appending new content to old would corrupt it.
    let previous: Manifest | null = null;
    try {
      previous = parseManifest(await (await this.fs.open(`${BOOKS_DIR}/${bookId}/${MANIFEST_NAME}`)).read());
    } catch {
      previous = null;
    }
    for (const part of parts) {
      const before = previous?.parts.find((p) => p.fileId === part.fileId);
      if (!before) continue;
      const changed =
        (before.md5Checksum !== undefined && part.md5Checksum !== undefined && before.md5Checksum !== part.md5Checksum) ||
        (before.modifiedTime !== undefined && part.modifiedTime !== undefined && before.modifiedTime !== part.modifiedTime) ||
        before.size !== part.size;
      if (changed) await (await this.fs.open(`${BOOKS_DIR}/${bookId}/${part.fileId}`)).truncate(0);
    }
    // Seed from what is already on disk, so a resumed download still counts
    // parts that completed in an earlier run (and isDownloaded stays honest).
    const seeded = new Map<string, number>();
    for (const part of parts) {
      let onDisk = 0;
      try {
        const partSink = await this.fs.open(`${BOOKS_DIR}/${bookId}/${part.fileId}`);
        onDisk = await partSink.size();
      } catch {
        onDisk = 0;
      }
      seeded.set(part.fileId, onDisk);
    }
    this.written.set(bookId, seeded);
    const bytesTotal = parts.reduce((sum, p) => sum + p.size, 0);
    this.setStatus(bookId, { state: 'downloading', bytesDone: 0, bytesTotal });
    this.maybePersist();
    try {
      // The manifest goes first, so resume/hydrate know the expected sizes
      // even for a download that never completes.
      const manifest: Manifest = { schemaVersion: 1, parts };
      // Truncate first (#16): a resumed download rewrites it, never appends.
      const manifestSink = await this.fs.open(`${BOOKS_DIR}/${bookId}/${MANIFEST_NAME}`);
      await manifestSink.truncate(0);
      await manifestSink.write(new TextEncoder().encode(JSON.stringify(manifest)), 0);

      const written = this.written.get(bookId) as Map<string, number>;
      let done = 0;
      for (const part of parts) {
        const sink = await this.fs.open(`${BOOKS_DIR}/${bookId}/${part.fileId}`);
        let offset = await sink.size();
        done += Math.min(offset, part.size); // bytes already on disk count
        while (offset < part.size) {
          if (this.cancelled.has(bookId)) {
            // Stop after the current chunk; keep partial bytes for resume.
            this.setStatus(bookId, { state: 'none' });
            return;
          }
          const length = Math.min(CHUNK_BYTES, part.size - offset);
          const data = await this.drive.readRange(part.fileId, offset, length);
          if (data.length === 0) {
            throw new Error(`Drive returned 0 bytes for ${part.fileId} at offset ${offset}`);
          }
          await sink.write(data, offset);
          offset += data.length;
          written.set(part.fileId, offset);
          done += data.length;
          this.setStatus(bookId, { state: 'downloading', bytesDone: done, bytesTotal });
        }
      }
      this.setStatus(bookId, { state: 'done', bytes: bytesTotal });
    } catch (err) {
      this.setStatus(bookId, {
        state: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  private maybePersist(): void {
    if (this.persisted) return;
    this.persisted = true;
    void navigator.storage
      ?.persist?.()
      .catch(() => {
        // persist() can reject (private mode, quota); downloads still work.
      });
  }

  private setStatus(bookId: string, s: DownloadStatus): void {
    this.statuses.set(bookId, s);
    for (const fn of [...this.subs]) fn(bookId, s);
  }
}