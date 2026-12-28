/** Plan 4.1 Task 1: the ZIP reader, against small archives and hostile ones. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BadZipError, openZip } from '../../../src/core/epub/zip';
import { readPackage } from '../../../src/core/epub/package';
import type { RangeReader } from '../../../src/core/media/rangeReader';
import { makeEpub, makeZip } from '../../../src/dev/makeEpub';

const text = (s: string): Uint8Array => new TextEncoder().encode(s);

/** A reader over bytes that counts what was asked of it. */
function memReader(data: Uint8Array): RangeReader & { bytesRead: number } {
  const reader = {
    size: data.length,
    bytesRead: 0,
    async read(offset: number, length: number): Promise<Uint8Array> {
      const out = data.slice(offset, offset + length);
      reader.bytesRead += out.length;
      return out;
    },
  };
  return reader;
}

/** Offset of the last occurrence of a ZIP signature. */
function lastSignature(data: Uint8Array, signature: number): number {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = data.length - 4; i >= 0; i--) if (view.getUint32(i, true) === signature) return i;
  throw new Error('signature not found');
}

const END = 0x06054b50;
const CENTRAL = 0x02014b50;

/** A copy with one little-endian number changed. */
function patched(data: Uint8Array, at: number, value: number, bytes: 2 | 4): Uint8Array {
  const out = data.slice();
  const view = new DataView(out.buffer);
  if (bytes === 2) view.setUint16(at, value, true);
  else view.setUint32(at, value, true);
  return out;
}

const big = new Uint8Array(100_000).map((_, i) => (i * 7) % 253);
const files = { 'a.txt': 'hello', 'dir/b.bin': big, 'café 1.txt': 'x' };

async function expectFiles(data: Uint8Array): Promise<void> {
  const zip = await openZip(memReader(data));
  expect(zip.names()).toEqual(['a.txt', 'dir/b.bin', 'café 1.txt']);
  expect(await zip.read('a.txt')).toEqual(text('hello'));
  expect(await zip.read('dir/b.bin')).toEqual(big);
}

const bad = async (data: Uint8Array, name = 'a.txt'): Promise<void> => {
  await expect((async () => (await openZip(memReader(data))).read(name))()).rejects.toBeInstanceOf(BadZipError);
};

afterEach(() => vi.unstubAllGlobals());

describe('openZip', () => {
  it.each([
    ['stored', {}],
    ['deflated', { deflate: true }],
    ['with a comment', { comment: 'made by hand '.repeat(100) }],
    ['with a longer local header than the directory says', { localExtra: 40 }],
    ['ZIP64', { zip64: true, deflate: true }],
  ])('reads entries byte for byte: %s', async (_, options) => {
    await expectFiles(await makeZip(files, options));
  });

  it('finds a name written percent-encoded, exact names first', async () => {
    const zip = await openZip(memReader(await makeZip({ 'café 1.txt': 'x', 'a%20b': 'exact', 'a b': 'decoded' })));
    expect(zip.has('caf%C3%A9%201.txt')).toBe(true);
    expect(await zip.read('caf%C3%A9%201.txt')).toEqual(text('x'));
    expect(await zip.read('a%20b')).toEqual(text('exact'));
    expect(zip.has('100%')).toBe(false);
    expect(zip.has('toString')).toBe(false);
  });

  it('says where an entry lies, and reads it in one request, unless its header is unusually long', async () => {
    for (const [localExtra, reads] of [[0, 1], [40, 1], [3000, 2]] as const) {
      const data = await makeZip(files, { localExtra });
      const reader = memReader(data);
      const zip = await openZip(reader);
      const { at, size, packed, method } = await zip.locate('dir/b.bin');
      expect([size, packed, method]).toEqual([big.length, big.length, 0]);
      expect(data.slice(at, at + size)).toEqual(big);
      const read = vi.spyOn(reader, 'read');
      expect(await zip.read('dir/b.bin')).toEqual(big);
      expect(read).toHaveBeenCalledTimes(reads);
    }
    const packed = await openZip(memReader(await makeZip(files, { deflate: true })));
    expect((await packed.locate('dir/b.bin')).method).toBe(8);
    await expect(packed.locate('nothing')).rejects.toBeInstanceOf(BadZipError);
  });

  it('gives no place outside the file', async () => {
    const data = await makeZip({ 'a.txt': 'hello' });
    const at = lastSignature(data, CENTRAL);
    for (const wrong of [patched(patched(data, at + 20, 5000, 4), at + 24, 5000, 4), patched(data, at + 42, data.length - 10, 4)]) {
      await expect((await openZip(memReader(wrong))).locate('a.txt')).rejects.toBeInstanceOf(BadZipError);
    }
  });

  it('gets the package file out of a 200 MB book with under 1 MB read', async () => {
    const small = await makeEpub({ title: 'Big', deflate: true });
    const end = lastSignature(small, END);
    const view = new DataView(small.buffer);
    const directory = view.getUint32(end + 16, true);
    const gap = 200 * 1024 * 1024;
    const tail = patched(small, end + 16, directory + gap, 4).slice(directory);
    // The book's entries, then zeros, then its directory.
    let bytesRead = 0;
    const reader: RangeReader = {
      size: small.length + gap,
      async read(offset, length) {
        const out = new Uint8Array(Math.max(0, Math.min(length, small.length + gap - offset)));
        bytesRead += out.length;
        const copy = (part: Uint8Array, at: number): void => {
          const from = Math.max(offset, at);
          const to = Math.min(offset + out.length, at + part.length);
          if (from < to) out.set(part.subarray(from - at, to - at), from - offset);
        };
        copy(small.subarray(0, directory), 0);
        copy(tail, directory + gap);
        return out;
      },
    };
    expect((await readPackage(await openZip(reader))).title).toBe('Big');
    expect(bytesRead).toBeLessThan(1024 * 1024);
  });

  /** Counts the bytes that come out of the decompressor. */
  function countUnpacked(): { bytes: number; chunk: number } {
    const count = { bytes: 0, chunk: 0 };
    const Real = DecompressionStream;
    vi.stubGlobal(
      'DecompressionStream',
      class {
        readonly writable: WritableStream;
        readonly readable: ReadableStream<Uint8Array>;
        constructor(format: CompressionFormat) {
          const real = new Real(format);
          this.writable = real.writable;
          this.readable = (real.readable as ReadableStream<Uint8Array>).pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
              transform(chunk, controller) {
                count.bytes += chunk.length;
                count.chunk = Math.max(count.chunk, chunk.length);
                controller.enqueue(chunk);
              },
            }),
          );
        }
      },
    );
    return count;
  }

  const zeros = { zeros: new Uint8Array(8 * 1024 * 1024) };

  it('refuses an entry larger than `most`', async () => {
    for (const deflate of [false, true]) {
      const zip = await openZip(memReader(await makeZip(zeros, { deflate })));
      await expect(zip.read('zeros', 1000)).rejects.toBeInstanceOf(BadZipError);
    }
  });

  it('stops unpacking when an entry is longer than the directory says', async () => {
    const data = await makeZip(zeros, { deflate: true });
    // Not so small a size that the packed data is refused for being too large.
    const lying = patched(data, lastSignature(data, CENTRAL) + 24, 100_000, 4);
    const count = countUnpacked();
    const zip = await openZip(memReader(lying));
    await expect(zip.read('zeros', 200_000)).rejects.toBeInstanceOf(BadZipError);
    expect(count.bytes).toBeGreaterThan(0);
    // One chunk past the limit, and what the counting stream holds ready.
    expect(count.bytes).toBeLessThanOrEqual(100_000 + 2 * count.chunk);
  });

  it('feeds the decompressor about 1 KiB at a time', async () => {
    // Chromium unpacks a whole input chunk whatever the reader takes, so the
    // slices bound what an entry that lies about its size can cost.
    const Real = DecompressionStream;
    const written: number[] = [];
    vi.stubGlobal(
      'DecompressionStream',
      class {
        readonly writable: WritableStream<Uint8Array>;
        readonly readable: ReadableStream<Uint8Array>;
        constructor(format: CompressionFormat) {
          const real = new Real(format);
          const spy = new TransformStream<Uint8Array, Uint8Array<ArrayBuffer>>({
            transform(chunk, controller) {
              written.push(chunk.length);
              controller.enqueue(new Uint8Array(chunk));
            },
          });
          this.writable = spy.writable;
          this.readable = spy.readable.pipeThrough(real);
        }
      },
    );
    // Noise does not compress: the packed data is several range reads long.
    let seed = 1;
    const noise = new Uint8Array(200_000).map(() => (seed = (seed * 48271) % 2147483647) % 256);
    const zip = await openZip(memReader(await makeZip({ noise }, { deflate: true })));
    expect(await zip.read('noise')).toEqual(noise);
    expect(written.length).toBeGreaterThan(100);
    expect(Math.max(...written)).toBeLessThanOrEqual(1024);
  });

  it('refuses packed data far larger than the entry can need, unread', async () => {
    // Empty stored blocks: deflate that goes on and on without a byte of output.
    const blocks = new Uint8Array(5 * 200_000);
    for (let i = 0; i < blocks.length; i += 5) blocks.set([0, 0, 0, 0xff, 0xff], i);
    blocks[blocks.length - 5] = 1;
    const data = await makeZip({ 'a.txt': blocks });
    const central = lastSignature(data, CENTRAL);
    const reader = memReader(patched(patched(data, central + 10, 8, 2), central + 24, 10, 4));
    const zip = await openZip(reader);
    const before = reader.bytesRead;
    await expect(zip.read('a.txt')).rejects.toBeInstanceOf(BadZipError);
    expect(reader.bytesRead - before).toBeLessThan(1024);
  });

  it('opens a book with a few stray bytes after its end record', async () => {
    for (const options of [{}, { comment: 'c'.repeat(100), zip64: true }]) {
      const data = await makeZip(files, options);
      const longer = new Uint8Array(data.length + 7).fill(0x0a);
      longer.set(data);
      await expectFiles(longer);
    }
  });

  it('rejects what is cut short, empty or not a ZIP', async () => {
    const data = await makeZip(files);
    await bad(data.slice(0, data.length - 10));
    await bad(data.slice(100));
    await bad(new Uint8Array(0));
    await bad(new Uint8Array(100_000));
    const mp3 = new Uint8Array(50_000).map((_, i) => (i * 31) % 256);
    mp3.set(text('ID3'));
    await bad(mp3);
  });

  it('rejects bad offsets, lengths, methods and flags', async () => {
    const data = await makeZip({ 'a.txt': 'hello' });
    const end = lastSignature(data, END);
    const central = lastSignature(data, CENTRAL);
    await bad(patched(data, end + 12, 0xfffffff0, 4)); // directory size
    await bad(patched(data, end + 16, 0xfffffff0, 4)); // directory offset
    await bad(patched(data, central + 28, 0xffff, 2)); // name length
    await bad(patched(data, central + 42, 0x7fffffff, 4)); // local header offset
    await bad(patched(data, central + 42, 1, 4)); // no local header there
    await bad(patched(data, central + 20, 0x7fffffff, 4)); // packed size
    await bad(patched(data, central + 24, 6, 4)); // wrong length
    await bad(patched(data, central + 10, 12, 2)); // bzip2
    await bad(patched(data, central + 8, 1, 2)); // encrypted
    await bad(patched(data, 26, 0xffff, 2)); // local name length
    await bad(data, 'missing.txt');
  });

  it('rejects damaged deflate data and ZIP64 numbers that make no sense', async () => {
    const packed = await makeZip({ 'a.txt': big }, { deflate: true });
    const damaged = packed.slice();
    damaged.fill(0xff, 40, 80);
    await bad(damaged);
    const central = lastSignature(packed, CENTRAL);
    const size = new DataView(packed.buffer).getUint32(central + 20, true);
    await bad(patched(packed, central + 20, size - 5, 4)); // the data ends too soon

    const data = await makeZip({ 'a.txt': 'hello' }, { zip64: true });
    const locator = lastSignature(data, 0x07064b50);
    await bad(patched(data, locator + 12, 0xffffffff, 4)); // end record far outside
    await bad(patched(data, lastSignature(data, 0x06064b50) + 44, 0xffffffff, 4)); // huge directory size
    await bad(patched(data, lastSignature(data, CENTRAL) + 46 + 5 + 2, 0, 2)); // extra field too short
  });

  it('passes the reader\'s own errors on unchanged', async () => {
    const data = await makeZip({ 'a.txt': big }, { deflate: true });
    const offline = new TypeError('offline');
    await expect(openZip({ size: 1000, read: () => Promise.reject(offline) })).rejects.toBe(offline);

    const real = memReader(data);
    let drop = false;
    const zip = await openZip({ size: real.size, read: (o, l) => (drop && l > 30 ? Promise.reject(offline) : real.read(o, l)) });
    drop = true; // the local header still comes, the data does not
    await expect(zip.read('a.txt')).rejects.toBe(offline);
  });
});
