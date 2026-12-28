/**
 * The entries of a ZIP, read by range (plan 4.1 Task 1): an EPUB's package
 * file and cover come out without loading the book.
 *
 * The file is untrusted. Every number in it is checked against the file's size
 * before it is used, so a bad one ends in BadZipError. Errors of the reader
 * pass through unchanged: a dropped connection is no damaged book.
 */
import type { RangeReader } from '../media/rangeReader';

export class BadZipError extends Error {
  override name = 'BadZipError';
}

/** Where an entry's bytes are in the file, for reading them without this. */
export interface Located {
  at: number;
  packed: number;
  size: number;
  /** 0: as they are. 8: packed with deflate. */
  method: 0 | 8;
  /** The size of the whole file. Absent in what an earlier Bard kept. */
  of?: number;
}

export interface ZipFile {
  names(): string[];
  has(name: string): boolean; // exact, else percent-decoded
  size(name: string): number; // unpacked, as the file says; 0 without the entry
  read(name: string, most?: number): Promise<Uint8Array>; // most: 32 MiB unpacked
  locate(name: string): Promise<Located>;
}

interface Entry {
  flags: number;
  method: number;
  packed: number;
  size: number;
  /** Where the entry's own header starts. */
  header: number;
  /** How long its name is, in bytes. */
  name: number;
}

const DEFAULT_MOST = 32 * 1024 * 1024;
/** A directory beyond this is no book, and would be held in memory whole. */
const MOST_DIRECTORY = 16 * 1024 * 1024;
/** The end record and the longest comment after it. */
const TAIL = 22 + 0xffff;
const CHUNK = 64 * 1024;
/**
 * What the decompressor gets at a time. Chromium unpacks a whole input chunk
 * whatever the reader takes, and 1 KiB of deflate gives about 1 MB at most.
 */
const SLICE = 1024;

const END = 0x06054b50;
const END64 = 0x06064b50;
const LOCATOR64 = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
/** A 32-bit field that says: the number is in the ZIP64 data. */
const IN_ZIP64 = 0xffffffff;

const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);

function u64(v: DataView, at: number): number {
  const n = Number(v.getBigUint64(at, true));
  if (!Number.isSafeInteger(n)) throw new BadZipError('number too large');
  return n;
}

/** Exactly these bytes, or the file is not what its own numbers say. */
async function exact(reader: RangeReader, offset: number, length: number): Promise<Uint8Array> {
  if (offset < 0 || length < 0 || offset + length > reader.size) throw new BadZipError('points outside the file');
  const data = await reader.read(offset, length);
  if (data.length !== length) throw new BadZipError('cut short');
  return data;
}

async function findDirectory(reader: RangeReader): Promise<{ offset: number; length: number }> {
  const from = Math.max(0, reader.size - TAIL);
  const tail = await exact(reader, from, reader.size - from);
  const v = view(tail);
  let at = tail.length - 22;
  // The last record whose comment fits; stray bytes may follow it.
  while (at >= 0 && !(v.getUint32(at, true) === END && at + 22 + v.getUint16(at + 20, true) <= tail.length)) at--;
  if (at < 0) throw new BadZipError('no end record');
  let length = v.getUint32(at + 12, true);
  let offset = v.getUint32(at + 16, true);
  let before = from + at; // the directory ends before this

  if (before >= 20) {
    const locator = view(await exact(reader, before - 20, 20));
    if (locator.getUint32(0, true) === LOCATOR64) {
      before = u64(locator, 8);
      const record = view(await exact(reader, before, 56));
      if (record.getUint32(0, true) !== END64) throw new BadZipError('no ZIP64 end record');
      length = u64(record, 40);
      offset = u64(record, 48);
    }
  }
  if (length > MOST_DIRECTORY || offset + length > before) throw new BadZipError('bad directory');
  return { offset, length };
}

/** The ZIP64 extra field holds, in this order, only the numbers that did not fit. */
function widen(entry: Entry, extra: Uint8Array): void {
  const wide = (['size', 'packed', 'header'] as const).filter((key) => entry[key] === IN_ZIP64);
  if (wide.length === 0) return;
  const v = view(extra);
  for (let at = 0; at + 4 <= extra.length; at += 4 + v.getUint16(at + 2, true)) {
    if (v.getUint16(at, true) !== 1) continue;
    const length = v.getUint16(at + 2, true);
    if (length < wide.length * 8 || at + 4 + length > extra.length) break;
    wide.forEach((key, i) => (entry[key] = u64(v, at + 4 + i * 8)));
    return;
  }
  throw new BadZipError('no ZIP64 sizes');
}

function readDirectory(directory: Uint8Array): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  const v = view(directory);
  const decoder = new TextDecoder();
  let at = 0;
  while (at < directory.length) {
    if (at + 46 > directory.length || v.getUint32(at, true) !== CENTRAL) throw new BadZipError('bad directory entry');
    const nameEnd = at + 46 + v.getUint16(at + 28, true);
    const extraEnd = nameEnd + v.getUint16(at + 30, true);
    const next = extraEnd + v.getUint16(at + 32, true);
    if (next > directory.length) throw new BadZipError('bad directory entry');
    const entry: Entry = {
      flags: v.getUint16(at + 8, true),
      method: v.getUint16(at + 10, true),
      packed: v.getUint32(at + 20, true),
      size: v.getUint32(at + 24, true),
      header: v.getUint32(at + 42, true),
      name: nameEnd - at - 46,
    };
    widen(entry, directory.subarray(nameEnd, extraEnd));
    entries.set(decoder.decode(directory.subarray(at + 46, nameEnd)), entry);
    at = next;
  }
  return entries;
}

/** Unpacks a chunk at a time and stops at the first byte too many. */
async function inflate(reader: RangeReader, start: number, packed: number, size: number, read: Uint8Array): Promise<Uint8Array> {
  let held = new Uint8Array(read); // read from the file, not yet unpacked
  let at = start + held.length;
  let readerFailed: { error: unknown } | undefined;
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      if (held.length === 0) {
        if (at >= start + packed) return controller.close();
        try {
          held = new Uint8Array(await exact(reader, at, Math.min(CHUNK, start + packed - at)));
          at += held.length;
        } catch (error) {
          readerFailed = { error };
          return controller.error(error);
        }
      }
      controller.enqueue(held.slice(0, SLICE));
      held = held.subarray(SLICE);
    },
  }, { highWaterMark: 0 }); // no slice waiting ahead of the decompressor
  const unpacked = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const out = new Uint8Array(size);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await unpacked.read();
      if (done) break;
      if (length + value.length > size) throw new BadZipError('longer than it says');
      out.set(value, length);
      length += value.length;
    }
  } catch (error) {
    unpacked.cancel().catch(() => {});
    if (readerFailed) throw readerFailed.error;
    throw error instanceof BadZipError ? error : new BadZipError('cannot be unpacked');
  }
  if (length !== size) throw new BadZipError('shorter than it says');
  return out;
}

/** More room than an entry's own header takes beside its name, in nearly every file. */
const EXTRA = 256;

/** The entry's place, and what of it came with its header: `ahead` bytes were asked for. */
async function locateEntry(reader: RangeReader, entry: Entry, ahead: number): Promise<{ start: number; read: Uint8Array }> {
  if (entry.flags & 1) throw new BadZipError('encrypted');
  if (entry.method !== 0 && entry.method !== 8) throw new BadZipError('unknown packing');
  if (entry.method === 0 && entry.packed !== entry.size) throw new BadZipError('wrong length');
  const head = await exact(reader, entry.header, Math.max(30, Math.min(30 + entry.name + EXTRA + ahead, reader.size - entry.header)));
  const local = view(head);
  if (local.getUint32(0, true) !== LOCAL) throw new BadZipError('no entry header');
  // It may be longer than the directory's line.
  const length = 30 + local.getUint16(26, true) + local.getUint16(28, true);
  const start = entry.header + length;
  if (start + entry.packed > reader.size) throw new BadZipError('points outside the file');
  return { start, read: head.subarray(length, length + entry.packed) };
}

async function readEntry(reader: RangeReader, entry: Entry, most: number): Promise<Uint8Array> {
  // Before anything is allocated or read.
  if (entry.size > most) throw new BadZipError('too large');
  // Deflate hardly grows data. Far more than that is blocks that give nothing, read for nothing.
  if (entry.packed > 2 * entry.size + 1024) throw new BadZipError('packed too large');
  const { start, read } = await locateEntry(reader, entry, entry.method === 0 ? entry.size : Math.min(entry.packed, CHUNK));
  if (entry.method === 8) return inflate(reader, start, entry.packed, entry.size, read);
  return read.length === entry.size ? read.slice() : exact(reader, start, entry.size);
}

function decoded(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export async function openZip(reader: RangeReader): Promise<ZipFile> {
  const { offset, length } = await findDirectory(reader);
  const entries = readDirectory(await exact(reader, offset, length));
  const find = (name: string): Entry | undefined => entries.get(name) ?? entries.get(decoded(name));
  return {
    names: () => [...entries.keys()],
    has: (name) => find(name) !== undefined,
    size: (name) => find(name)?.size ?? 0,
    async read(name, most = DEFAULT_MOST) {
      const entry = find(name);
      if (!entry) throw new BadZipError('entry missing');
      return readEntry(reader, entry, most);
    },
    async locate(name) {
      const entry = find(name);
      if (!entry) throw new BadZipError('entry missing');
      const { start } = await locateEntry(reader, entry, 0);
      return { at: start, packed: entry.packed, size: entry.size, method: entry.method as 0 | 8, of: reader.size };
    },
  };
}
