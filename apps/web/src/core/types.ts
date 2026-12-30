export type AudioExt = 'mp3' | 'm4b' | 'm4a' | 'aac' | 'ogg' | 'opus' | 'flac';

const AUDIO_EXTS: ReadonlySet<string> = new Set<AudioExt>(['mp3', 'm4b', 'm4a', 'aac', 'ogg', 'opus', 'flac']);

/** Audio detection is by extension only (Global Constraints; Drive MIME types are unreliable). */
export function audioExt(name: string): AudioExt | null {
  const i = name.lastIndexOf('.');
  if (i < 0) return null;
  const ext = name.slice(i + 1).toLowerCase();
  return AUDIO_EXTS.has(ext) ? (ext as AudioExt) : null;
}

export function isEpubName(name: string): boolean {
  return /\.epub$/i.test(name);
}

/** Plan 6.4: what of a book's folder can be looked at. */
export function extraKind({ name, mimeType }: Pick<DriveNode, 'name' | 'mimeType'>): Extra['kind'] | null {
  if (/\.pdf$/i.test(name) || mimeType === 'application/pdf') return 'pdf';
  return /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(name) ? 'picture' : null;
}

export interface DriveNode {
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  /** Drive returns sizes as strings (A2). */
  size?: string;
  md5?: string;
  modifiedTime: string;
  /** When it came to Drive; of a shortcut, when that did. Not known of what was listed before Bard asked for it. */
  createdTime?: string;
  parentId: string | null;
  /** A4: a change with file.trashed === true counts as a removal. */
  trashed?: boolean;
  /** Set when it is someone else's. Not known of a shortcut, nor of what was kept before Bard 4.1. */
  ownedByMe?: false;
  /**
   * Plan 1.2 Task 7: set when this node is a Drive shortcut. `id`, `mimeType`
   * and `isFolder` are the target's; this is the shortcut file's own id.
   */
  shortcutId?: string;
  children?: DriveNode[];
}

export interface Part {
  fileId: string;
  name: string;
  ext: AudioExt;
  size: number;
  /** Drive hasn't said it yet (a shortcut whose target didn't answer); `size` is 0 then. */
  sizeUnknown?: true;
  durationMs?: number;
  /**
   * Task 9: content identity for the library index's `partsKey`. Copied
   * from the DriveNode at classification time; optional because the plan's
   * Part type predates the index.
   */
  md5?: string;
  modifiedTime?: string;
  createdTime?: string;
}

export interface EpubFile {
  fileId: string;
  name: string;
  size: number;
  md5?: string;
  modifiedTime?: string;
  createdTime?: string;
}

/** Plan 6.4: a map, a picture or a booklet that lies beside a book's sound in Drive. */
export interface Extra {
  fileId: string;
  name: string;
  kind: 'picture' | 'pdf';
  /** Bytes; null when Drive hasn't said it. */
  size: number | null;
  /** Changes with the file. */
  version: string;
}

export interface Book {
  id: string;
  kind: 'file' | 'folder';
  title: string;
  parts: Part[];
  seriesId: string | null;
  seriesIndex: number | null;
  /** Drive file IDs of sidecar files. */
  sidecars: { metadataJson?: string; opf?: string; cover?: string };
  /** Set on an ebook: `parts` is empty, `kind` is 'file' and `id` is this file's id. */
  epub?: EpubFile;
  /** Plan 6.4: only of an audiobook, and only where there are any. */
  extras?: Extra[];
}

export function isEbook(book: Pick<Book, 'epub'>): boolean {
  return book.epub !== undefined;
}

export interface Series {
  id: string;
  title: string;
  parentSeriesId: string | null;
  bookIds: string[];
  childSeriesIds: string[];
}

/** A chosen library folder, as far as it was ever read. */
export interface LibraryRoot {
  id: string;
  name: string;
  /** Null: it is My Drive itself. */
  location: 'My Drive' | 'Shared with me' | null;
  /** Every book in it, also one that another chosen folder has too. */
  bookIds: string[];
  /** Set when it is inside another chosen folder: the id of that one. */
  inside?: string;
}

export interface Library {
  /** The first chosen folder. */
  rootId: string;
  /** Plan 1.2 Task 10 (M7): its name, for the empty-library card. */
  rootName?: string;
  /** Plan 4.1: all chosen folders, in their order. */
  roots?: LibraryRoot[];
  books: Record<string, Book>;
  series: Record<string, Series>;
  top: Array<{ type: 'book' | 'series'; id: string }>;
}

export interface Overrides {
  schemaVersion: 1;
  split: string[];
  merge: string[];
}

export interface BookChapter {
  title: string;
  startMs: number;
}

export interface BookMeta {
  title: string;
  author?: string;
  narrator?: string;
  series?: string;
  seriesIndex?: number;
  description?: string;
  durationMs?: number;
  /** Only as edited: the files' own aren't read. An empty one says that there is none. */
  genres?: string[];
  moods?: string[];
  year?: number | null;
}