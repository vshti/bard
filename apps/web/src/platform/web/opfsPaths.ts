/**
 * OPFS layout shared by the downloader (page + worker) and the service
 * worker's `local/` route (plan 1.1 Task 5, finding #5): every downloaded
 * part lives at `books/<bookId>/<fileId>`, next to `books/<bookId>/manifest.json`.
 * Both sides resolve paths through these helpers so they cannot drift apart.
 *
 * The handle types are the minimal structural subset of the File System
 * Access API this app uses, so tests can pass an in-memory fake.
 */

export const BOOKS_DIR = 'books';
export const MANIFEST_NAME = 'manifest.json';

export interface OpfsSyncHandle {
  getSize(): number;
  read(buf: Uint8Array, opts?: { at?: number }): number;
  write(buf: Uint8Array, opts?: { at?: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
}

export interface OpfsFile {
  readonly kind: 'file';
  getFile(): Promise<Blob>;
  /** Worker-only in browsers. */
  createSyncAccessHandle(): Promise<OpfsSyncHandle>;
}

export interface OpfsDir {
  readonly kind: 'directory';
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<OpfsDir>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<OpfsFile>;
  removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void>;
  entries(): AsyncIterableIterator<[string, OpfsDir | OpfsFile]>;
}

/** The browser's OPFS root, typed as the subset above. */
export async function opfsRoot(): Promise<OpfsDir> {
  return (await navigator.storage.getDirectory()) as unknown as OpfsDir;
}

export function splitPath(path: string): string[] {
  return path.split('/').filter((s) => s.length > 0);
}

/** The directory at `segments` under `root`; throws `NotFoundError` when absent and `create` is false. */
export async function dirAt(root: OpfsDir, segments: string[], create: boolean): Promise<OpfsDir> {
  let dir = root;
  for (const seg of segments) dir = await dir.getDirectoryHandle(seg, { create });
  return dir;
}

/** The file at a slash path under `root`. */
export async function fileAt(root: OpfsDir, path: string, create: boolean): Promise<OpfsFile> {
  const segments = splitPath(path);
  const name = segments.pop();
  if (!name) throw new Error(`not a file path: ${path}`);
  const dir = await dirAt(root, segments, create);
  return dir.getFileHandle(name, { create });
}

/** `books/<bookId>`. */
export function bookDir(root: OpfsDir, bookId: string, create: boolean): Promise<OpfsDir> {
  return dirAt(root, [BOOKS_DIR, bookId], create);
}

/** `books/<bookId>/<fileId>`. */
export async function partFile(root: OpfsDir, bookId: string, fileId: string, create: boolean): Promise<OpfsFile> {
  return (await bookDir(root, bookId, create)).getFileHandle(fileId, { create });
}

/** The service worker's read: the part's bytes, or null when not downloaded. */
export async function openLocalBlob(root: OpfsDir, bookId: string, fileId: string): Promise<Blob | null> {
  if (fileId === MANIFEST_NAME) return null; // bookkeeping, never audio
  try {
    return await (await partFile(root, bookId, fileId, false)).getFile();
  } catch {
    return null;
  }
}
