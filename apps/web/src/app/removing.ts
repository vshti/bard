/**
 * Deletes a book's own files from the listener's Drive: they go to its trash, from which they can come back for 30 days.
 * Nothing is ever deleted for good.
 *
 * Google lets Bard change only the files that it added (`drive.file`). For all others the listener is shown the way to
 * the book in Drive.
 */
import { get, type Readable } from 'svelte/store';
import type { DriveClient, FoundFile } from '../core/drive/driveClient';
import { isBookFile } from '../core/library/classify';
import { audioExt, extraKind, isEpubName, type Book, type DriveNode, type Library } from '../core/types';
import { runPool } from './pool';

export interface RemovalPlan {
  /**
   * `bard`: Bard can do it. `drive`: Bard didn't add it, so only Drive can. `others`: somebody else's. `linked`: it is
   * here by a shortcut only. `gone`: it isn't in Drive any more.
   */
  way: 'bard' | 'drive' | 'others' | 'linked' | 'gone';
  /** What goes to the trash: the book's folder, or its files. */
  ids: string[];
  /** The name of the folder, when that goes. */
  folder: string | null;
  /** How many files of sound or text, and how large they are. */
  files: number;
  bytes: number;
  /** What else lies in that folder and goes with it, by name. */
  others: string[];
  /** Where it is, on Drive's own page. */
  driveUrl: string;
}

export interface Removing {
  plan(book: Book): Promise<RemovalPlan>;
  /** Rejects when not all of it went; asked again, it does the rest. */
  remove(book: Book, plan: RemovalPlan): Promise<void>;
  restore(book: Book, plan: RemovalPlan): Promise<void>;
  stop(): void;
}

/** How long after it the library is looked at again: Drive tells of a change a little later. */
const LOOKS_MS = [0, 2_000, 5_000, 10_000];
const AT_ONCE = 4;

/** What belongs to a book and nobody misses without it. Anything else in its folder keeps the folder where it is. */
const BESIDE = /\.(txt|nfo|cue|m3u8?|opf|json|xml|srt|vtt|lrc|sfv|md5|ini|db)$|^\.ds_store$/i;
const isBook = (name: string): boolean => audioExt(name) !== null || isEpubName(name);
const belongs = (f: FoundFile): boolean => isBookFile(f.name) || extraKind(f) !== null || BESIDE.test(f.name);

/** The way down to a file in the kept trees, from the library's folder on. */
function wayTo(id: string, nodes: DriveNode[]): DriveNode[] | null {
  for (const n of nodes) {
    if (n.id === id) return [n];
    const below = n.children && wayTo(id, n.children);
    if (below) return [n, ...below];
  }
  return null;
}
function holdsAnother(node: DriveNode, own: ReadonlySet<string>): boolean {
  return (node.children ?? []).some((c) => (c.isFolder ? holdsAnother(c, own) : isBook(c.name) && !own.has(c.id)));
}

export function createRemoving(deps: {
  drive: DriveClient;
  library: Readable<Library>;
  /** The library's folders, as they were read last. */
  trees: () => Promise<DriveNode[]>;
  refresh: () => Promise<unknown>;
  /** The book has gone to the trash. */
  onRemoved: (bookId: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}): Removing {
  const { drive } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  let stopped = false;

  /** Everything in a folder and beneath it. */
  async function allIn(folderId: string): Promise<FoundFile[]> {
    const found = await drive.lookInto(folderId);
    const below = await Promise.all(found.filter((f) => f.isFolder).map((f) => allIn(f.id)));
    return [...found, ...below.flat()];
  }

  async function plan(book: Book): Promise<RemovalPlan> {
    const own = new Set([...book.parts.map((p) => p.fileId), ...(book.epub ? [book.epub.fileId] : [])]);
    const trees = await deps.trees();
    const ways = [...own].map((id) => wayTo(id, trees));
    if (ways.some((way) => !way)) throw new Error('The library has changed'); // whether it is a shortcut isn't known then
    const first = ways[0];
    const above = first?.at(-2);
    const home = book.kind === 'folder' ? first?.find((n) => n.id === book.id) : above;
    const url = home ? `https://drive.google.com/drive/folders/${encodeURIComponent(home.id)}` : `https://drive.google.com/file/d/${encodeURIComponent([...own][0]!)}/view`;
    const none = { ids: [], folder: null, files: own.size, bytes: 0, others: [], driveUrl: url };
    if (ways.some((way) => way?.some((n) => n.shortcutId))) return { ...none, way: 'linked' };

    // A library folder itself never goes, nor one with another book in it.
    const isWhole = home !== undefined && !trees.some((t) => t.id === home.id) && !holdsAnother(home, own);
    const inside = isWhole || own.size > 1 ? await (home ? allIn(home.id) : []) : [];
    const byId = new Map(inside.map((f) => [f.id, f]));
    const files = (await Promise.all([...own].map((id) => byId.get(id) ?? drive.lookAt(id)))).filter((f) => f !== null);
    if (files.length === 0) return { ...none, way: 'gone' };
    const about = { files: files.length, bytes: files.reduce((sum, f) => sum + f.size, 0), driveUrl: url };

    const rest = inside.filter((f) => !own.has(f.id) && !f.isFolder);
    // Looked at anew: what came since the library was read counts too.
    const folder = isWhole && rest.every((f) => !isBook(f.name) && !f.isShortcut && belongs(f)) ? await drive.lookAt(home.id) : null;
    const asFiles = { ...about, ids: files.map((f) => f.id), folder: null, others: [] };
    if ([...files, ...(folder ? [folder] : [])].some((f) => f.isOfOthers)) return { ...asFiles, way: 'others' };
    const isOurs = files.every((f) => f.isAdded);
    // In a folder that Bard didn't make, or that holds a file which Bard didn't add, only the book's own files go.
    if (!folder || (isOurs && !(folder.isAdded && inside.every((f) => f.isAdded)))) return { ...asFiles, way: isOurs ? 'bard' : 'drive' };
    return { ...about, way: isOurs ? 'bard' : 'drive', ids: [folder.id], folder: folder.name, others: rest.map((f) => f.name) };
  }

  /** Until the library says so too. */
  async function show(isShown: (library: Library) => boolean): Promise<void> {
    for (const ms of LOOKS_MS) {
      if (ms > 0) await sleep(ms);
      if (stopped || isShown(get(deps.library))) return;
      await deps.refresh().catch(() => {});
    }
  }

  return {
    plan,
    async remove(book, { way, ids }) {
      if (way !== 'bard') throw new Error('Only Drive can delete this book');
      await runPool(ids, AT_ONCE, (id) => drive.setTrashed(id, true));
      await deps.onRemoved(book.id).catch(() => {});
      void show((l) => !l.books[book.id]);
    },
    async restore(book, { ids }) {
      await runPool(ids, AT_ONCE, (id) => drive.setTrashed(id, false));
      void show((l) => l.books[book.id] !== undefined);
    },
    stop: () => void (stopped = true),
  };
}
