/**
 * WebDownloads (plan Task 14): chunked OPFS downloads with resume, cancel,
 * removal, usage accounting and an isDownloaded flag that only flips once
 * every part reaches its full size.
 *
 * The filesystem is faked with an in-memory `FileSinkFactory` (the plan's
 * "in-memory FileSink fake injected in place of OPFS"); Drive reads are faked
 * by subclassing DriveClient and overriding `readRange`.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { DriveClient } from '../../../src/core/drive/driveClient';
import type { Book } from '../../../src/core/types';
import { WebDownloads } from '../../../src/platform/web/downloads';
import { MemFs } from '../../fakes/memFs';

const MIB = 1024 * 1024;

function makeBook(id: string, parts: Array<{ fileId: string; size: number }>): Book {
  return {
    id,
    kind: 'folder',
    title: 'Test Book',
    parts: parts.map((p, i) => ({
      fileId: p.fileId,
      name: `part-${i + 1}.mp3`,
      ext: 'mp3' as const,
      size: p.size,
    })),
    seriesId: null,
    seriesIndex: null,
    sidecars: {},
  };
}

/** Drive fake: serves byte ranges from memory, with optional failure/gating. */
class FakeDrive extends DriveClient {
  files = new Map<string, Uint8Array>();
  calls: Array<{ id: string; offset: number; length: number }> = [];
  failAtCall: number | null = null;
  /** Awaited before the first readRange call; lets tests freeze mid-chunk. */
  gate: Promise<void> | null = null;
  private callNo = 0;

  constructor() {
    super({ getToken: async () => 'test-token' });
  }

  override async readRange(id: string, offset: number, length: number): Promise<Uint8Array> {
    this.callNo += 1;
    this.calls.push({ id, offset, length });
    if (this.callNo === 1 && this.gate) await this.gate;
    if (this.failAtCall !== null && this.callNo === this.failAtCall) {
      throw new Error('network down');
    }
    const data = this.files.get(id) ?? new Uint8Array(0);
    const end = Math.min(offset + length, data.length);
    return data.slice(offset, end);
  }

  /** Restarts the call counter (failAtCall is relative to it). */
  resetCalls(): void {
    this.callNo = 0;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('WebDownloads', () => {
  it('refuses an ebook, also one that is an audiobook on the device: nothing is asked or stored', async () => {
    const drive = new FakeDrive();
    const fs = new MemFs();
    const dl = new WebDownloads(drive, fs);
    const seen = vi.fn();
    dl.subscribe(seen);
    const ebook: Book = { ...makeBook('p1', []), epub: { fileId: 'p1', name: 'Emma.epub', size: 100 } };
    await expect(dl.download(ebook)).rejects.toThrow('ebook');
    expect([drive.calls, [...fs.store.keys()], seen.mock.calls, dl.isDownloaded('p1')]).toEqual([[], [], [], false]);
  });

  it('downloads a 20 MiB file in three 8 MiB-chunk calls and reports downloading → done', async () => {
    const drive = new FakeDrive();
    const data = new Uint8Array(20 * MIB).fill(7);
    drive.files.set('p1', data);
    const fs = new MemFs();
    const dl = new WebDownloads(drive, fs);

    const persist = vi.fn(async () => true);
    vi.stubGlobal('navigator', { storage: { persist } });

    const seen: string[] = [];
    dl.subscribe((_bookId, s) => {
      seen.push(`${s.state}:${s.state === 'downloading' ? s.bytesDone : ''}`);
    });

    expect(dl.status('book-1')).toEqual({ state: 'none' });
    await dl.download(makeBook('book-1', [{ fileId: 'p1', size: 20 * MIB }]));

    expect(drive.calls).toHaveLength(3);
    expect(drive.calls.map((c) => c.length)).toEqual([8 * MIB, 8 * MIB, 4 * MIB]);
    expect(drive.calls.map((c) => c.offset)).toEqual([0, 8 * MIB, 16 * MIB]);
    expect(drive.calls.every((c) => c.id === 'p1')).toBe(true);
    // Length + spot checks instead of a deep compare: vitest enumerates
    // typed-array keys element-by-element, which is hopeless at 20 MiB.
    const stored = fs.store.get('books/book-1/p1');
    expect(stored?.length).toBe(20 * MIB);
    expect(stored?.[0]).toBe(7);
    expect(stored?.[8 * MIB]).toBe(7);
    expect(stored?.[16 * MIB + 3]).toBe(7);
    expect(stored?.[20 * MIB - 1]).toBe(7);
    expect(dl.status('book-1')).toEqual({ state: 'done', bytes: 20 * MIB });
    expect(dl.isDownloaded('book-1')).toBe(true);
    expect(seen.at(0)).toBe('downloading:0');
    expect(seen.at(-1)).toBe('done:');
    // The manifest is persisted so a reload can re-verify completeness.
    expect(fs.store.has('books/book-1/manifest.json')).toBe(true);
    // navigator.storage.persist() is called once, on the first download.
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('resumes at the failing chunk after a network failure, needing only 2 more calls', async () => {
    const drive = new FakeDrive();
    drive.files.set('p1', new Uint8Array(20 * MIB).fill(3));
    const fs = new MemFs();
    const dl = new WebDownloads(drive, fs);
    const book = makeBook('book-1', [{ fileId: 'p1', size: 20 * MIB }]);

    drive.failAtCall = 2;
    await expect(dl.download(book)).rejects.toThrow('network down');
    expect(dl.status('book-1')).toEqual({ state: 'error', message: 'network down' });
    expect(drive.calls).toHaveLength(2);
    expect(drive.calls[1]!.offset).toBe(8 * MIB);

    drive.failAtCall = null;
    drive.calls = [];
    await dl.download(book);
    expect(drive.calls).toHaveLength(2); // only the two remaining chunks
    expect(dl.status('book-1')).toEqual({ state: 'done', bytes: 20 * MIB });
    expect(dl.isDownloaded('book-1')).toBe(true);
    const stored = fs.store.get('books/book-1/p1');
    expect(stored?.length).toBe(20 * MIB);
    expect(stored?.[0]).toBe(3);
    expect(stored?.[8 * MIB]).toBe(3);
    expect(stored?.[16 * MIB]).toBe(3);
    expect(stored?.[20 * MIB - 1]).toBe(3);
  });

  it('a part replaced in Drive restarts on resume', async () => {
    const drive = new FakeDrive();
    drive.files.set('p1', new Uint8Array(20 * MIB).fill(3));
    const fs = new MemFs();
    const dl = new WebDownloads(drive, fs);
    const v1 = makeBook('book-1', [{ fileId: 'p1', size: 20 * MIB }]);
    v1.parts[0]!.md5 = 'md5-old';
    v1.parts[0]!.modifiedTime = '2026-01-01T00:00:00Z';
    drive.failAtCall = 2;
    await expect(dl.download(v1)).rejects.toThrow('network down');

    // The file was replaced in Drive (same id, new content) before the resume.
    drive.files.set('p1', new Uint8Array(20 * MIB).fill(7));
    const v2 = makeBook('book-1', [{ fileId: 'p1', size: 20 * MIB }]);
    v2.parts[0]!.md5 = 'md5-new';
    v2.parts[0]!.modifiedTime = '2026-02-01T00:00:00Z';
    drive.failAtCall = null;
    drive.calls = [];
    await dl.download(v2);
    expect(drive.calls[0]!.offset).toBe(0); // restarted from 0
    expect(drive.calls).toHaveLength(3);
    const stored = fs.store.get('books/book-1/p1');
    expect(stored?.[0]).toBe(7);
    expect(stored?.[20 * MIB - 1]).toBe(7);
  });

  it('cancel stops after the current chunk and leaves the book not downloaded', async () => {
    const drive = new FakeDrive();
    drive.files.set('p1', new Uint8Array(20 * MIB).fill(1));
    const fs = new MemFs();
    const dl = new WebDownloads(drive, fs);
    const book = makeBook('book-1', [{ fileId: 'p1', size: 20 * MIB }]);

    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    drive.gate = gate;

    const p = dl.download(book);
    await new Promise((resolve) => setTimeout(resolve, 0)); // park inside the gated readRange
    expect(drive.calls).toHaveLength(1);
    dl.cancel('book-1');
    releaseGate();
    await p; // a cancelled download resolves cleanly

    expect(drive.calls).toHaveLength(1); // no second chunk is fetched
    expect(dl.status('book-1')).toEqual({ state: 'none' });
    expect(dl.isDownloaded('book-1')).toBe(false);
    expect(fs.store.get('books/book-1/p1')?.length).toBe(8 * MIB); // partial bytes remain for resume
    // Cancelling a book that is not downloading is a no-op.
    dl.cancel('book-9');
  });

  it('manifest is valid JSON after interrupt + resume (#16)', async () => {
    const drive = new FakeDrive();
    drive.files.set('p1', new Uint8Array(20 * MIB).fill(3));
    const fs = new MemFs();
    const book = makeBook('book-1', [{ fileId: 'p1', size: 20 * MIB }]);
    drive.failAtCall = 2;
    await expect(new WebDownloads(drive, fs).download(book)).rejects.toThrow('network down');
    drive.failAtCall = null;
    await new WebDownloads(drive, fs).download(book);

    const raw = new TextDecoder().decode(fs.store.get('books/book-1/manifest.json'));
    expect(JSON.parse(raw)).toEqual({ schemaVersion: 1, parts: [{ fileId: 'p1', size: 20 * MIB }] });
    // A fresh instance (page reload) sees the book as downloaded.
    const reloaded = new WebDownloads(drive, fs);
    await reloaded.hydrate();
    expect(reloaded.isDownloaded('book-1')).toBe(true);
  });

  it('remove deletes the files so usage().totalBytes drops', async () => {
    const drive = new FakeDrive();
    drive.files.set('p1', new Uint8Array(10 * MIB).fill(1));
    drive.files.set('p2', new Uint8Array(5 * MIB).fill(2));
    const fs = new MemFs();
    const dl = new WebDownloads(drive, fs);

    await dl.download(makeBook('book-1', [
      { fileId: 'p1', size: 10 * MIB },
      { fileId: 'p2', size: 5 * MIB },
    ]));

    const before = await dl.usage();
    expect(before.totalBytes).toBe(15 * MIB);
    expect(before.perBook).toEqual({ 'book-1': 15 * MIB });
    expect(before.quotaBytes).toBeNull();
    expect(fs.store.has('books/book-1/manifest.json')).toBe(true);

    await dl.remove('book-1');

    const after = await dl.usage();
    expect(after.totalBytes).toBe(0);
    expect(after.perBook).toEqual({});
    expect(dl.isDownloaded('book-1')).toBe(false);
    expect(dl.status('book-1')).toEqual({ state: 'none' });
    expect([...fs.store.keys()].filter((k) => k.startsWith('books/book-1/'))).toEqual([]);
  });

  it('isDownloaded stays false until every part reaches its full size', async () => {
    const drive = new FakeDrive();
    drive.files.set('p1', new Uint8Array(10 * MIB).fill(1));
    drive.files.set('p2', new Uint8Array(7 * MIB).fill(2));
    const fs = new MemFs();
    const dl = new WebDownloads(drive, fs);
    const book = makeBook('book-1', [
      { fileId: 'p1', size: 10 * MIB },
      { fileId: 'p2', size: 7 * MIB },
    ]);

    drive.failAtCall = 3; // p1 (8+2 MiB) completes; the first p2 chunk fails
    await expect(dl.download(book)).rejects.toThrow('network down');
    expect(fs.store.get('books/book-1/p1')?.length).toBe(10 * MIB);
    expect(fs.store.get('books/book-1/p2')?.length ?? 0).toBe(0);
    expect(dl.isDownloaded('book-1')).toBe(false);

    drive.failAtCall = null;
    await dl.download(book);
    expect(dl.isDownloaded('book-1')).toBe(true);
    expect(dl.status('book-1')).toEqual({ state: 'done', bytes: 17 * MIB });
  });

  it('hydrate repopulates isDownloaded from the persisted manifest', async () => {
    const drive = new FakeDrive();
    drive.files.set('p1', new Uint8Array(4 * MIB).fill(1));
    drive.files.set('p2', new Uint8Array(4 * MIB).fill(2));
    const fs = new MemFs();
    const dl = new WebDownloads(drive, fs);
    const book = makeBook('book-1', [
      { fileId: 'p1', size: 4 * MIB },
      { fileId: 'p2', size: 4 * MIB },
    ]);
    await dl.download(book);

    // A fresh instance (e.g. after a page reload) starts with empty memory…
    const dl2 = new WebDownloads(drive, fs);
    expect(dl2.isDownloaded('book-1')).toBe(false);
    await dl2.hydrate();
    expect(dl2.isDownloaded('book-1')).toBe(true);

    // …and a partially downloaded book hydrates as not-downloaded.
    const fs3 = new MemFs();
    const dl3 = new WebDownloads(drive, fs3);
    drive.resetCalls();
    drive.failAtCall = 1;
    await expect(dl3.download(book)).rejects.toThrow('network down');
    drive.failAtCall = null;
    const dl4 = new WebDownloads(drive, fs3);
    await dl4.hydrate();
    expect(dl4.isDownloaded('book-1')).toBe(false);
  });

  it('a file of unknown size is no download: it fails, and nothing counts as there', async () => {
    const fs = new MemFs();
    const dl = new WebDownloads(new FakeDrive(), fs);
    const book = makeBook('b', [{ fileId: 'p1', size: 0 }]);
    book.parts[0]!.sizeUnknown = true;
    await expect(dl.download(book)).rejects.toThrow();
    expect([dl.status('b').state, dl.isDownloaded('b'), dl.hasPart('b', 'p1')]).toEqual(['error', false, false]);
    const later = new WebDownloads(new FakeDrive(), fs);
    await later.hydrate();
    expect(later.isDownloaded('b')).toBe(false);
  });

  it('dedupes concurrent downloads of the same book', async () => {
    const drive = new FakeDrive();
    drive.files.set('p1', new Uint8Array(20 * MIB).fill(5));
    const fs = new MemFs();
    const dl = new WebDownloads(drive, fs);
    const book = makeBook('book-1', [{ fileId: 'p1', size: 20 * MIB }]);

    await Promise.all([dl.download(book), dl.download(book)]);
    expect(drive.calls).toHaveLength(3); // fetched once, not twice
    expect(dl.status('book-1')).toEqual({ state: 'done', bytes: 20 * MIB });

    // Re-downloading a finished book is a no-op.
    drive.calls = [];
    await dl.download(book);
    await dl.download(book);
    expect(drive.calls).toHaveLength(0);
  });
});
describe('download worker failure (plan 1.2 Task 14, m10)', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('a worker that fails to load (an update replaced its URL) says to reload', async () => {
    class FailingWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      postMessage(): void {
        queueMicrotask(() => this.onerror?.());
      }
    }
    vi.stubGlobal('Worker', FailingWorker);
    const { opfsFileSinkFactory } = await import('../../../src/platform/web/downloads');
    const sinks = opfsFileSinkFactory();
    await expect(sinks.list('books')).rejects.toThrow('Reload to finish updating');
  });
});
