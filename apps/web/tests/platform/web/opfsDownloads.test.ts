/**
 * Plan 1.1 Task 5 (findings #5, #15, #16, #21): downloads written through the
 * OPFS worker's operations (sync access handles) into a fake OPFS, removed
 * recursively, and played back through the service worker's `local/` route
 * using the same path helper.
 */
import { describe, expect, it } from 'vitest';
import { DriveClient } from '../../../src/core/drive/driveClient';
import type { Book } from '../../../src/core/types';
import { WebDownloads, workerFileSinkFactory } from '../../../src/platform/web/downloads';
import { handleOpfsRequest } from '../../../src/platform/web/downloadWorker';
import { openLocalBlob, type OpfsDir } from '../../../src/platform/web/opfsPaths';
import { handleStream } from '../../../src/sw/streamProxy';
import { FakeDir, FakeFile } from '../../fakes/fakeOpfs';

const MIB = 1024 * 1024;

class RangeDrive extends DriveClient {
  files = new Map<string, Uint8Array>();
  failAtCall: number | null = null;
  private callNo = 0;
  constructor() {
    super({ getToken: async () => 'test-token' });
  }
  override async readRange(id: string, offset: number, length: number): Promise<Uint8Array> {
    this.callNo += 1;
    if (this.failAtCall === this.callNo) throw new Error('network down');
    return (this.files.get(id) ?? new Uint8Array(0)).slice(offset, offset + length);
  }
}

function book(parts: Array<{ fileId: string; size: number }>): Book {
  return {
    id: 'book-1',
    kind: 'folder',
    title: 'Test Book',
    parts: parts.map((p, i) => ({ fileId: p.fileId, name: `part-${i + 1}.mp3`, ext: 'mp3' as const, size: p.size })),
    seriesId: null,
    seriesIndex: null,
    sidecars: {},
  };
}

function setup(): { root: FakeDir; drive: RangeDrive; make: () => WebDownloads } {
  const root = new FakeDir();
  const drive = new RangeDrive();
  const fs = workerFileSinkFactory((req) => handleOpfsRequest(root as unknown as OpfsDir, req));
  return { root, drive, make: () => new WebDownloads(drive, fs) };
}

function pattern(size: number): Uint8Array {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (i * 7 + 3) & 0xff;
  return out;
}

/** Byte equality without vitest's deep diff (too heavy for 20 MiB). */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

describe('OPFS downloads through the worker operations', () => {
  it('manifest is valid JSON after interrupt + resume', async () => {
    const { root, drive, make } = setup();
    drive.files.set('p1', pattern(20 * MIB));
    drive.failAtCall = 2;
    await expect(make().download(book([{ fileId: 'p1', size: 20 * MIB }]))).rejects.toThrow('network down');
    drive.failAtCall = null;
    await make().download(book([{ fileId: 'p1', size: 20 * MIB }]));

    const manifest = root.at('books/book-1/manifest.json') as FakeFile;
    expect(JSON.parse(new TextDecoder().decode(manifest.bytes))).toEqual({
      schemaVersion: 1,
      parts: [{ fileId: 'p1', size: 20 * MIB }],
    });
    const part = root.at('books/book-1/p1') as FakeFile;
    expect(sameBytes(part.bytes, pattern(20 * MIB))).toBe(true); // offset writes, no gaps or repeats
    const reloaded = make();
    await reloaded.hydrate();
    expect(reloaded.isDownloaded('book-1')).toBe(true);
  });

  it('remove deletes a non-empty book directory', async () => {
    const { root, drive, make } = setup();
    drive.files.set('p1', pattern(MIB));
    const dl = make();
    await dl.download(book([{ fileId: 'p1', size: MIB }]));
    expect(root.at('books/book-1/p1')).toBeDefined();

    await dl.remove('book-1');
    expect(root.at('books/book-1')).toBeUndefined();
    expect((await dl.usage()).totalBytes).toBe(0);
  });

  it('downloaded book plays via /local/ route from the SW handler', async () => {
    const { root, drive, make } = setup();
    const data = pattern(3 * MIB);
    drive.files.set('p1', data);
    await make().download(book([{ fileId: 'p1', size: 3 * MIB }]));

    const res = await handleStream(
      new Request('https://app.test/bard/local/book-1/p1?ext=mp3', { headers: { Range: 'bytes=100-199' } }),
      {
        getToken: async () => 'unused',
        fetch: async () => new Response(null, { status: 500 }),
        openLocal: (bookId, fileId) => openLocalBlob(root as unknown as OpfsDir, bookId, fileId),
      },
    );
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(sameBytes(new Uint8Array(await res.arrayBuffer()), data.slice(100, 200))).toBe(true);
  });

  it('the local route 404s for a book that was never downloaded', async () => {
    const root = new FakeDir();
    expect(await openLocalBlob(root as unknown as OpfsDir, 'nope', 'p1')).toBeNull();
  });
});
