/** Adding books from this device: whether its sheet is open, which files were brought, and how far they are. */
import { derived, get, writable, type Readable, type Writable } from 'svelte/store';
import type { AddJob, Adding, AddTrouble } from '../app/adding';
import type { Incoming, NewBook } from '../core/library/adding';
import type { Share } from '../platform/types';
import { ADDING_KEY } from '../platform/web/storageKeys';
import { authState, deleteOf, getAppContext, type AppContext } from './stores/app';

export const addOpen: Writable<boolean> = writable(false);
/** The listener was at Google's page for the permission. */
export const cameBack: Writable<boolean> = writable(false);
/** The files to choose from, before they are added. */
export const brought: Writable<Incoming[]> = writable([]);
const jobs: Writable<AddJob[]> = writable([]);
/** What is added, as it shows. */
export const addJobs: Readable<AddJob[]> = jobs;
export const isUnderWay = (j: AddJob): boolean => j.state === 'waiting' || j.state === 'adding';
/** Of what is under way, in percent; null when nothing is. */
export const addShare: Readable<number | null> = derived(jobs, (all) => {
  if (!all.some(isUnderWay)) return null;
  const counted = all.filter((j) => isUnderWay(j) || j.state === 'done');
  const sum = (of: (j: AddJob) => number): number => counted.reduce((n, j) => n + of(j), 0);
  return Math.floor((100 * sum((j) => j.bytesDone)) / Math.max(1, sum((j) => j.bytesTotal)));
});

export const TROUBLES: Record<AddTrouble, string> = {
  offline: 'No connection. What was sent so far is kept.',
  signin: 'Your Google session expired. Sign in again, then try again.',
  full: 'Your Google Drive is full.',
  refused: "Google didn't let Bard put it there.",
  unreadable: "Bard can't read the file any more. Choose it again.",
  failed: "It didn't get to Drive.",
};

export function fromFile(file: File, folders: string[] = []): Incoming {
  return { name: file.name, folders, size: file.size, piece: async (at, length) => {
    const piece = file.slice(at, at + length);
    await piece.slice(0, 1).arrayBuffer(); // rejects when the file has changed or gone, which `fetch` would call a lost connection
    return piece;
  } };
}

/** What was dropped, with everything in its folders. Ask for it before the event is over. */
export async function fromDrop(data: DataTransfer): Promise<Incoming[]> {
  const entries = [...data.items].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry?.() ?? i.getAsFile());
  const out: Incoming[] = [];
  const take = async (entry: FileSystemEntry | File | null, folders: string[]): Promise<void> => {
    if (!entry) return;
    if (entry instanceof File) return void out.push(fromFile(entry, folders));
    if (entry.isFile) {
      const file = await new Promise<File>((yes, no) => (entry as FileSystemFileEntry).file(yes, no));
      return void out.push(fromFile(file, folders));
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      // It gives a hundred at a time.
      const some = await new Promise<FileSystemEntry[]>((yes, no) => reader.readEntries(yes, no));
      if (some.length === 0) break;
      for (const inner of some) await take(inner, [...folders, entry.name]);
    }
  };
  for (const entry of entries) await take(entry, []).catch(() => {});
  return out;
}

/** Through Google's page, and back to this sheet, or to the one about `deleting` a book: the page starts anew on the way. */
export async function allowAdding(ctx: AppContext, deleting = ''): Promise<void> {
  sessionStorage.setItem(ADDING_KEY, deleting);
  try {
    await ctx.auth.signIn({ add: true });
  } catch (e) {
    sessionStorage.removeItem(ADDING_KEY);
    throw e;
  }
}

/** What another app shared, while its files wait to be chosen; and those that are being added. */
let share: Share | null = null;
const inUse = new Set<Share>();

/** What was brought goes to Drive. */
export function addBrought(adding: Adding, books: NewBook[], rootId: string): void {
  if (share) inUse.add(share);
  share = null;
  brought.set([]);
  adding.add(books, rootId);
}

/** What was brought isn't wanted. */
export function leaveBrought(): void {
  share?.drop();
  share = null;
  brought.set([]);
}

/** More files, beside those that are there. */
export function bring(files: Incoming[]): void {
  const keyOf = (f: Incoming): string => [...f.folders, f.name, f.size].join('/');
  brought.update((all) => [...new Map([...all, ...files].map((f) => [keyOf(f), f])).values()]);
}

/** Until the way back is called. */
export function installAdding(): () => void {
  const ctx = getAppContext();
  if (!ctx?.adding) return () => {};
  const stops = [
    ctx.adding.jobs.subscribe((all) => {
      jobs.set(all);
      if (inUse.size === 0 || all.some((j) => isUnderWay(j) || j.state === 'error')) return;
      inUse.forEach((s) => s.drop());
      inUse.clear();
    }),
  ];
  const left = sessionStorage.getItem(ADDING_KEY);
  if (left !== null) {
    sessionStorage.removeItem(ADDING_KEY);
    if (get(authState) === 'signed-in') {
      cameBack.set(true);
      if (left) deleteOf.set(left);
      else addOpen.set(true);
    }
  }

  const look = async (): Promise<void> => {
    if (get(authState) === 'signed-out') return; // signing in starts the page anew
    const now = await ctx.sharedFiles?.now().catch(() => null);
    if (!now) return;
    leaveBrought();
    share = now;
    brought.set(now.files);
    addOpen.set(true);
  };
  if (ctx.sharedFiles) {
    stops.push(ctx.sharedFiles.onNew(() => void look()));
    void look();
  }
  return () => stops.forEach((stop) => stop());
}
