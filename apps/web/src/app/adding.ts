/**
 * Adds the listener's own files to their library's folder in Drive. It makes new files and folders, and never changes
 * one that was there. A piece at a time, so a lost connection costs a few seconds and not the book.
 */
import { get, writable, type Readable } from 'svelte/store';
import { typeOf, type Incoming, type NewBook } from '../core/library/adding';
import { AuthExpiredError, DriveApiError, RateLimitError, type DriveClient } from '../core/drive/driveClient';
import type { DriveNode, Library } from '../core/types';
import type { ScreenLock } from '../platform/types';

/** A multiple of 256 KiB, as Drive wants it. */
export const PIECE_BYTES = 4 * 1024 * 1024;
/** So often in a row nothing may come through. With the waits between, that is about two minutes. */
const TRIES = 7;
/** Drive's list of changes can be behind what it has just taken. */
const LOOKS_MS = [0, 4_000, 15_000, 60_000];

export type AddTrouble = 'offline' | 'signin' | 'full' | 'refused' | 'unreadable' | 'failed';
export interface AddJob {
  id: number;
  title: string;
  bytesDone: number;
  bytesTotal: number;
  /** `there`: Drive had it already. */
  state: 'waiting' | 'adding' | 'done' | 'there' | 'error';
  trouble?: AddTrouble;
}

/** The file on this device is gone, or may no longer be read. */
class UnreadableError extends Error {}

interface Work {
  book: NewBook;
  rootId: string;
  stop: AbortController;
  /** Folders of this book in Drive, by their path in it; '' is its own. */
  folders: Map<string, string>;
  /** What was made for it, for when it is called off. */
  madeFolder: string | null;
  sent: Map<Incoming, string>;
  /** Files of an earlier try that was cut short. */
  had: Set<string>;
}

export interface Adding {
  readonly jobs: Readable<AddJob[]>;
  add(books: NewBook[], rootId: string): void;
  /** Ends it. What came of it so far goes to Drive's trash. */
  cancel(id: number): void;
  retry(id: number): void;
  /** Takes those that are over off the list. */
  clear(): void;
  stop(): void;
}

function troubleOf(e: unknown): AddTrouble {
  if (e instanceof UnreadableError) return 'unreadable';
  if (e instanceof AuthExpiredError) return 'signin';
  if (e instanceof DriveApiError) {
    if (e.reason === 'storageQuotaExceeded') return 'full';
    return e.status === 403 || e.status === 404 ? 'refused' : 'failed';
  }
  return e instanceof TypeError ? 'offline' : 'failed';
}

async function pieceOf(file: Incoming, at: number): Promise<Blob> {
  const length = Math.min(PIECE_BYTES, file.size - at);
  const bytes = await file.piece(at, length).catch(() => null);
  if (bytes?.size !== length) throw new UnreadableError();
  return bytes;
}

const keyOf = (folders: string[]): string => folders.join('/');
const sizeOf = (n: DriveNode): number => Number(n.size ?? -1);

export function createAdding(deps: {
  drive: DriveClient;
  library: Readable<Library>;
  refresh: () => Promise<unknown>;
  screenLock?: (opts: { onRefused: () => void }) => ScreenLock;
  sleep?: (ms: number) => Promise<void>;
}): Adding {
  const { drive } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const jobs = writable<AddJob[]>([]);
  const works = new Map<number, Work>();
  let last = 0;
  let running = false;
  let stopped = false;
  let lock: ScreenLock | null = null;

  const change = (id: number, to: Partial<AddJob>): void => jobs.update((all) => all.map((j) => (j.id === id ? { ...j, ...to } : j)));

  // The browser asks before the page goes. The apps end without a page to ask.
  const warn = (e: BeforeUnloadEvent): void => e.preventDefault();
  const setBusy = (on: boolean): void => {
    globalThis.window?.[on ? 'addEventListener' : 'removeEventListener']('beforeunload', warn);
    if (on) lock ??= deps.screenLock?.({ onRefused: () => {} }) ?? null;
    lock?.set(on);
  };

  async function send(file: Incoming, parentId: string, { signal }: AbortController, done: (bytes: number) => void): Promise<string> {
    const { name, size } = file;
    const where = await drive.startUpload({ name, parentId, size, mimeType: typeOf(name) });
    let at = 0;
    /** It isn't known what came of the last piece. */
    let lost = false;
    for (let misses = 0; ; ) {
      signal.throwIfAborted();
      let sent;
      try {
        sent = await drive.sendPiece(where, size, lost ? null : { at, bytes: await pieceOf(file, at) }, signal);
        lost = false;
      } catch (e) {
        signal.throwIfAborted();
        const passes = e instanceof TypeError || (e instanceof DriveApiError && (e.status >= 500 || e.status === 429 || /rateLimit/i.test(e.reason ?? '')));
        if (!passes || ++misses >= TRIES) throw e;
        lost = true;
        await sleep(Math.min(32_000, 1_000 * 2 ** misses));
        continue;
      }
      if ('file' in sent) {
        done(size);
        return sent.file.id;
      }
      if (sent.at > at) misses = 0;
      else if (++misses >= 2 * TRIES) throw new DriveApiError(503, 'Drive keeps nothing of the file');
      at = sent.at;
      done(at);
    }
  }

  /** Everything in a folder, by its path there. Null: something in it isn't this book's, so it is another one. */
  async function ownPart(work: Work, folderId: string): Promise<{ folders: Map<string, string>; files: Set<string> } | null> {
    const ours = new Map(work.book.files.map(({ file, folders }) => [keyOf([...folders, file.name]), file.size]));
    const found = { folders: new Map([['', folderId]]), files: new Set<string>() };
    const look = async (id: string, path: string[]): Promise<boolean> => {
      for (const n of await drive.listChildren(id)) {
        const key = keyOf([...path, n.name]);
        if (n.isFolder) {
          if (n.shortcutId || ![...ours.keys()].some((k) => k.startsWith(`${key}/`))) return false;
          found.folders.set(key, n.id);
          if (!(await look(n.id, [...path, n.name]))) return false;
        } else if (ours.get(key) !== sizeOf(n)) return false;
        else found.files.add(key);
      }
      return true;
    };
    return (await look(folderId, [])) ? found : null;
  }

  /** Where the book goes. True: all of it is there already. */
  async function prepare(work: Work): Promise<boolean> {
    if (work.folders.size > 0) return false; // tried before
    const { book, rootId } = work;
    const there = await drive.listChildren(rootId);
    if (!book.folder) {
      const { file } = book.files[0]!;
      work.folders.set('', rootId);
      return there.some((n) => !n.isFolder && n.name === file.name && sizeOf(n) === file.size);
    }
    const named = (name: string): DriveNode[] => there.filter((n) => n.isFolder && n.name === name);
    for (const n of named(book.title)) {
      const own = n.shortcutId ? null : await ownPart(work, n.id);
      if (!own) continue;
      work.folders = own.folders;
      work.had = own.files;
      return own.files.size === book.files.length;
    }
    let name = book.title;
    for (let i = 2; named(name).length > 0; i++) name = `${book.title} (${i})`;
    work.madeFolder = await drive.createFolder(name, rootId);
    work.folders.set('', work.madeFolder);
    return false;
  }

  async function folderOf(work: Work, path: string[]): Promise<string> {
    const known = work.folders.get(keyOf(path));
    if (known) return known;
    const id = await drive.createFolder(path.at(-1)!, await folderOf(work, path.slice(0, -1)));
    work.folders.set(keyOf(path), id);
    return id;
  }

  /** What a called off book left goes to the trash. Only what this very work has made. */
  async function tidy(work: Work): Promise<void> {
    for (const id of work.madeFolder ? [work.madeFolder] : work.sent.values()) await drive.setTrashed(id, true).catch(() => {});
  }

  async function run(id: number, work: Work): Promise<void> {
    change(id, { state: 'adding', trouble: undefined });
    try {
      if (await prepare(work)) {
        works.delete(id);
        return change(id, { state: 'there' });
      }
      let before = 0;
      for (const { file, folders } of work.book.files) {
        work.stop.signal.throwIfAborted();
        if (!work.sent.has(file) && !work.had.has(keyOf([...folders, file.name]))) {
          const sentId = await send(file, await folderOf(work, folders), work.stop, (n) => change(id, { bytesDone: before + n }));
          work.sent.set(file, sentId);
        }
        before += file.size;
        change(id, { bytesDone: before });
      }
      work.stop.signal.throwIfAborted();
      change(id, { state: 'done' });
      works.delete(id);
      void show([...work.folders.values(), ...work.sent.values()].filter((it) => it !== work.rootId));
    } catch (e) {
      if (stopped) return; // what is there is gone on with the next time
      if (work.stop.signal.aborted) await tidy(work);
      else change(id, { state: 'error', trouble: troubleOf(e) });
    }
  }

  /** Until one of these is a book, or a series. */
  async function show(ids: string[]): Promise<void> {
    for (const ms of LOOKS_MS) {
      if (ms > 0) await sleep(ms);
      if (stopped) return;
      await deps.refresh().catch(() => {});
      const { books, series } = get(deps.library);
      if (ids.some((id) => books[id] || series[id])) return;
    }
  }

  async function go(): Promise<void> {
    if (running) return;
    running = true;
    setBusy(true);
    for (;;) {
      const next = get(jobs).find((j) => j.state === 'waiting');
      if (!next || stopped) break;
      await run(next.id, works.get(next.id)!);
    }
    running = false;
    setBusy(false);
  }

  return {
    jobs,
    add(books, rootId) {
      const added = books.map((book): AddJob => {
        const id = ++last;
        works.set(id, { book, rootId, stop: new AbortController(), folders: new Map(), madeFolder: null, sent: new Map(), had: new Set() });
        return { id, title: book.title, bytesDone: 0, bytesTotal: book.files.reduce((sum, { file }) => sum + file.size, 0), state: 'waiting' };
      });
      jobs.update((all) => [...all, ...added]);
      void go();
    },
    cancel(id) {
      const work = works.get(id);
      const state = get(jobs).find((j) => j.id === id)?.state;
      jobs.update((all) => all.filter((j) => j.id !== id));
      works.delete(id);
      if (!work) return;
      work.stop.abort();
      if (state === 'error') void tidy(work);
    },
    retry(id) {
      change(id, { state: 'waiting', trouble: undefined });
      void go();
    },
    clear() {
      jobs.update((all) => all.filter((j) => j.state !== 'done' && j.state !== 'there'));
    },
    stop() {
      stopped = true;
      for (const { stop } of works.values()) stop.abort();
      setBusy(false);
      lock?.dispose();
    },
  };
}
