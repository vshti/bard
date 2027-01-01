/**
 * The files inside an opened EPUB: from this device when they are here, else
 * from Drive, piece by piece (plan 4.2 Task 2). What was read is kept, so a
 * book that was opened once can be read without a connection.
 */
import type { KeyValueStore } from '../../platform/types';
import { DriveApiError } from '../drive/driveClient';
import { BadZipError, openZip, type Located, type ZipFile } from '../epub/zip';
import type { NarrationTable } from './narration';
import type { RangeReader } from '../media/rangeReader';
import type { Chapter } from './units';

/** It isn't kept here, and Drive can't be reached. */
export class NotOnDeviceError extends Error {
  override name = 'NotOnDeviceError';
}

/** The device has no room for all of it. */
export class NoRoomError extends Error {
  override name = 'NoRoomError';
}

export const EBOOK_KEY_PREFIX = 'ebook/';
/** Plan 4.5: the books that the listener wants to keep here, by their ids. */
export const EBOOK_PIN_PREFIX = 'ebook-pin/';
export interface EbookPin {
  v: 1;
  /** With its sound: all of the EPUB. */
  narration: boolean;
  /** The version whose texts, fonts and pictures are all here, and their size; none until they are. */
  key?: string;
  bytes?: number;
}
export const isPin = (pin: EbookPin | undefined): pin is EbookPin => pin?.v === 1;
const pinnedIn = async (local: KeyValueStore): Promise<Set<string>> => new Set((await local.keys(EBOOK_PIN_PREFIX)).map((k) => k.slice(EBOOK_PIN_PREFIX.length)));

/** So many books stay on the device, those opened last. */
const MOST_BOOKS = 10;
/** So much of one book. Texts come first, so it is pictures that are left out. */
const MOST_KEPT = 50 * 1024 * 1024;

interface List {
  schemaVersion: 1;
  /** Which version of the EPUB this is. */
  key: string;
  files: Array<[path: string, size: number]>;
  /** Their lengths, once counted. */
  chapters?: Chapter[];
  usedAt: number;
}

export interface EbookFiles {
  /** What is kept is of an older version, and the new one can't be had now. */
  readonly isOld: boolean;
  has(path: string): boolean;
  size(path: string): number;
  text(path: string): Promise<string>;
  blob(path: string, type?: string): Promise<Blob>;
  /**
   * Keeps the rest on the device: texts, styles, fonts, then pictures. Stops with the signal, and quietly when the device is
   * full. Without a connection it rejects with NotOnDeviceError, to be tried again.
   */
  keep(signal: AbortSignal): Promise<void>;
  /**
   * Keeps all of that, however much it is, and resolves with its size. Rejects with NoRoomError when it doesn't fit, with
   * NotOnDeviceError without a connection, and with the signal's reason.
   */
  keepAll(signal: AbortSignal, onProgress?: (done: number, total: number) => void): Promise<number>;
  /** The chapters' lengths, from an earlier time. */
  readonly chapters: Chapter[] | undefined;
  rememberChapters(chapters: Chapter[]): Promise<void>;
  /** Where a file's bytes are in the EPUB, for its sound. Needs a connection. */
  locate(path: string): Promise<Located>;
  /** The table of the narration, from an earlier time. */
  narration(): Promise<NarrationTable | undefined>;
  rememberNarration(table: NarrationTable): Promise<void>;
}

const extensionOf = (path: string): string => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';
/** What is kept, in this order. Sound and film are far too large. */
const KINDS: string[][] = [
  ['xml', 'opf', 'ncx', 'xhtml', 'html', 'htm', 'css'],
  ['otf', 'ttf', 'woff', 'woff2'],
  ['svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp'],
];

const isKept = (path: string): boolean => KINDS.some((k) => k.includes(extensionOf(path)));
const sizeOfKept = (files: Iterable<[path: string, size: number]>): number => [...files].reduce((sum, [path, size]) => sum + (isKept(path) ? size : 0), 0);

function textFrom(bytes: Uint8Array): string {
  const [a, b] = bytes;
  let encoding = a === 0xff && b === 0xfe ? 'utf-16le' : a === 0xfe && b === 0xff ? 'utf-16be' : '';
  if (!encoding) {
    const start = new TextDecoder('latin1').decode(bytes.subarray(0, 300));
    encoding = /^\s*(?:ï»¿)?<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/i.exec(start)?.[1] ?? 'utf-8';
    // Written in bytes of one each, so it can't be this.
    if (/^utf-?16/i.test(encoding)) encoding = 'utf-8';
  }
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** Drive gave an answer, or the file itself is wrong. Anything else is the connection. */
const isAnswer = (err: unknown): boolean => err instanceof BadZipError || (err instanceof DriveApiError && err.status < 500 && err.status !== 429);

const decoded = (path: string): string => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

/**
 * Opens a book's EPUB. `key` names its version: with another one, what was kept
 * is dropped as soon as the new file can be read, and stays readable until then.
 * Rejects with NotOnDeviceError, BadZipError, or Drive's own answer.
 * `aside`: the listener isn't opening it. What is kept of it and of other books stays as it is, and an older version is none.
 */
export async function openEbookFiles(
  deps: { local: KeyValueStore; reader(): Promise<RangeReader>; now?: () => number },
  book: { id: string; key: string },
  { aside = false } = {},
): Promise<EbookFiles> {
  const { local } = deps;
  const base = `${EBOOK_KEY_PREFIX}${book.id}/`;
  const listKey = `${base}list`;
  const narrationKey = `${base}narration`;
  const fileKey = (path: string): string => `${base}f/${path}`;
  let opening: Promise<ZipFile> | null = null;
  const zip = (): Promise<ZipFile> =>
    (opening ??= deps.reader().then(openZip).catch((err: unknown) => {
      opening = null; // the connection can come back
      throw isAnswer(err) ? err : new NotOnDeviceError();
    }));

  const kept = new Set((await local.keys(`${base}f/`)).map((k) => k.slice(base.length + 2)));
  let list = await local.get<List>(listKey);
  if (list && (list.schemaVersion !== 1 || !Array.isArray(list.files))) list = undefined;
  /** Reading what is kept of an older version: nothing of the new one is mixed in. */
  let old = false;
  if (list?.key !== book.key) {
    try {
      const now = await zip();
      if (!aside) {
        for (const path of kept) await local.del(fileKey(path));
        await local.del(narrationKey);
      }
      kept.clear();
      list = { schemaVersion: 1, key: book.key, files: now.names().map((n) => [n, now.size(n)]), usedAt: 0 };
    } catch (err) {
      if (!list || aside) throw err;
      old = true;
    }
  }
  const files = new Map(list!.files);
  const nameOf = (path: string): string | undefined => (files.has(path) ? path : files.has(decoded(path)) ? decoded(path) : undefined);
  /** This device takes no more. */
  let full = aside;

  const store = async (): Promise<void> => {
    if (aside) return;
    await local.set(listKey, list).catch(() => void (full = true));
  };
  list!.usedAt = (deps.now ?? Date.now)();
  await store();
  if (!aside) await dropOldest(local, book.id);

  async function read(path: string, isText = false): Promise<Uint8Array> {
    const name = nameOf(path);
    if (name === undefined) throw new BadZipError('entry missing');
    if (kept.has(name)) {
      const bytes = await local.get<Uint8Array>(fileKey(name));
      if (bytes) return bytes;
      kept.delete(name);
    }
    if (old) throw new NotOnDeviceError();
    let bytes: Uint8Array;
    try {
      bytes = await (await zip()).read(name);
    } catch (err) {
      throw isAnswer(err) ? err : new NotOnDeviceError();
    }
    if (!full && (isText || isKept(name))) {
      await local.set(fileKey(name), bytes).then(() => kept.add(name), () => void (full = true));
    }
    return bytes;
  }

  return {
    isOld: old,
    has: (path) => nameOf(path) !== undefined,
    size: (path) => files.get(nameOf(path) ?? '') ?? 0,
    text: async (path) => textFrom(await read(path, true)),
    blob: async (path, type) => new Blob([new Uint8Array(await read(path))], { type }),
    get chapters() {
      return list!.chapters;
    },
    async rememberChapters(chapters) {
      list!.chapters = chapters;
      await store();
    },
    async locate(path) {
      const name = nameOf(path);
      if (name === undefined) throw new BadZipError('entry missing');
      if (old) throw new NotOnDeviceError();
      try {
        return await (await zip()).locate(name);
      } catch (err) {
        throw isAnswer(err) ? err : new NotOnDeviceError();
      }
    },
    async narration() {
      const table = await local.get<NarrationTable>(narrationKey).catch(() => undefined);
      return table?.v === 1 ? table : undefined;
    },
    rememberNarration: (table) => local.set(narrationKey, table).catch(() => {}),
    async keepAll(signal, onProgress) {
      if (old) throw new NotOnDeviceError();
      full = false; // there may be room again
      const total = sizeOfKept(files);
      let done = 0;
      for (const [path, size] of files) {
        if (!isKept(path)) continue;
        signal.throwIfAborted();
        if (!kept.has(path)) {
          try {
            await read(path);
          } catch (err) {
            if (!(err instanceof BadZipError)) throw err; // one bad file doesn't matter here
          }
          if (full) throw new NoRoomError();
        }
        onProgress?.((done += size), total);
      }
      await store();
      if (full) throw new NoRoomError();
      return total;
    },
    async keep(signal) {
      if (old) return;
      let sum = 0;
      for (const kind of KINDS) {
        for (const [path, size] of files) {
          if (signal.aborted || full) return;
          if (!kind.includes(extensionOf(path))) continue;
          sum += size;
          if (sum > MOST_KEPT) return;
          if (kept.has(path)) continue;
          try {
            await read(path);
          } catch (err) {
            // One bad file doesn't matter here; without a connection there is nothing more to get.
            if (err instanceof NotOnDeviceError) throw err;
          }
        }
      }
    },
  };
}

/** The version of the book that what is kept of it is of. */
export const keptKeyOf = async (local: KeyValueStore, bookId: string): Promise<string | undefined> => (await local.get<List>(`${EBOOK_KEY_PREFIX}${bookId}/list`))?.key;

/** How much the texts, fonts and pictures of a book are. Keeps nothing. */
export async function sizeOfTexts(deps: { local: KeyValueStore; reader(): Promise<RangeReader> }, book: { id: string; key: string }): Promise<number> {
  const list = await deps.local.get<List>(`${EBOOK_KEY_PREFIX}${book.id}/list`);
  if (list?.schemaVersion === 1 && list.key === book.key && Array.isArray(list.files)) return sizeOfKept(list.files);
  const zip = await openZip(await deps.reader());
  return sizeOfKept(zip.names().map((n) => [n, zip.size(n)]));
}

/** Forgets what is kept of all books but those that the listener wants to keep. */
export async function dropUnpinned(local: KeyValueStore): Promise<void> {
  const pinned = await pinnedIn(local);
  for (const key of await local.keys(EBOOK_KEY_PREFIX)) {
    if (!pinned.has(key.slice(EBOOK_KEY_PREFIX.length).split('/')[0]!)) await local.del(key);
  }
}

/** Forgets all but the books opened last, and those that the listener wants to keep. */
async function dropOldest(local: KeyValueStore, current: string): Promise<void> {
  const all = await local.keys(EBOOK_KEY_PREFIX);
  const pinned = await pinnedIn(local);
  const idOf = (key: string): string => key.slice(EBOOK_KEY_PREFIX.length, -'/list'.length);
  const lists = all.filter((k) => k.endsWith('/list') && !k.includes('/f/') && !pinned.has(idOf(k)));
  if (lists.length <= MOST_BOOKS) return;
  const used: Array<[id: string, at: number]> = [];
  for (const key of lists) {
    const id = idOf(key);
    used.push([id, id === current ? Infinity : ((await local.get<List>(key))?.usedAt ?? 0)]);
  }
  used.sort((x, y) => y[1] - x[1]);
  for (const [id] of used.slice(MOST_BOOKS)) await dropEbook(local, id);
}

/** Forgets what is kept of a book. The list goes last, so that nothing is left over without one. */
export async function dropEbook(local: KeyValueStore, bookId: string): Promise<void> {
  const base = `${EBOOK_KEY_PREFIX}${bookId}/`;
  for (const key of await local.keys(`${base}f/`)) await local.del(key);
  await local.del(`${base}narration`);
  await local.del(`${base}list`);
}
