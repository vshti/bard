/**
 * RangeReader + Drive-backed implementation (plan Task 6).
 *
 * `RangeReader` is the byte-window abstraction the media probe reads through;
 * `driveRangeReader` adapts it to `DriveClient.readRange` (HTTP Range
 * requests), caching whole blocks in a 64-entry LRU so that seeking around a
 * large file (e.g. the moov atom at the end of an M4B) costs few round trips.
 *
 * Global constraint honoured: reads go through `DriveClient`, so the access
 * token only ever rides in the Authorization header, never in a URL.
 */
import { RangeNotHonouredError, type DriveClient } from '../drive/driveClient';

export interface RangeReader {
  /** Total size of the underlying file in bytes. */
  readonly size: number;
  /**
   * Reads up to `length` bytes starting at `offset`. Near EOF fewer bytes are
   * returned; at or past EOF an empty array.
   */
  read(offset: number, length: number): Promise<Uint8Array>;
  /** The same for a small piece far from any other: just that is fetched, and not kept. */
  readOnly?(offset: number, length: number): Promise<Uint8Array>;
}

/** Default block size: 256 KiB (plan Task 6 interface). */
export const DEFAULT_BLOCK_SIZE = 256 * 1024;

/** LRU capacity in blocks (plan Task 6 interface). */
const LRU_CAPACITY = 64;

/**
 * A RangeReader over one Drive file. Blocks are fetched whole
 * (`blockSize` bytes, shorter only for the final block) and cached in a Map
 * whose insertion order doubles as the LRU order.
 */
export function driveRangeReader(
  drive: Pick<DriveClient, 'readRange'>,
  file: { id: string; size: number },
  blockSize: number = DEFAULT_BLOCK_SIZE,
): RangeReader {
  if (!Number.isInteger(blockSize) || blockSize <= 0) {
    throw new RangeError('blockSize must be a positive integer');
  }
  const blocks = new Map<number, Uint8Array>();

  async function block(index: number): Promise<Uint8Array> {
    const cached = blocks.get(index);
    if (cached) {
      // Re-insert so the Map order stays least-recently-first.
      blocks.delete(index);
      blocks.set(index, cached);
      return cached;
    }
    const offset = index * blockSize;
    const length = Math.min(blockSize, file.size - offset);
    const data = await drive.readRange(file.id, offset, length);
    blocks.set(index, data);
    while (blocks.size > LRU_CAPACITY) {
      const oldest = blocks.keys().next().value as number;
      blocks.delete(oldest);
    }
    return data;
  }

  return {
    size: file.size,
    async read(offset: number, length: number): Promise<Uint8Array> {
      if (offset >= file.size || length <= 0) return new Uint8Array(0);
      const end = Math.min(offset + length, file.size);
      const out = new Uint8Array(end - offset);
      let pos = offset;
      while (pos < end) {
        const index = Math.floor(pos / blockSize);
        const data = await block(index);
        const from = pos - index * blockSize;
        const take = Math.min(data.length - from, end - pos);
        // The file in Drive is shorter than `size`: it changed since it was listed.
        if (take <= 0) throw new RangeNotHonouredError('Drive returned less than the byte range');
        out.set(data.subarray(from, from + take), pos - offset);
        pos += take;
      }
      return out;
    },
    async readOnly(offset: number, length: number): Promise<Uint8Array> {
      const wanted = Math.min(length, file.size - offset);
      if (wanted <= 0) return new Uint8Array(0);
      const data = await drive.readRange(file.id, offset, wanted);
      if (data.length < wanted) throw new RangeNotHonouredError('Drive returned less than the byte range');
      return data;
    },
  };
}