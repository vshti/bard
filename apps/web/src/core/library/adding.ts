/**
 * Books that the listener adds to Drive: which of the files are of use, and which make a book together. It follows
 * what `classify.ts` makes of them once they are there.
 */
import { audioExt, extraKind, isEpubName } from '../types';
import { isBookFile } from './classify';
import { naturalCompare } from './naturalSort';

/** A file on this device. */
export interface Incoming {
  name: string;
  /** The folders it was dropped in, the outermost first. */
  folders: string[];
  size: number;
  piece(at: number, length: number): Promise<Blob>;
}

/** What goes to Drive in one go. */
export interface NewBook {
  title: string;
  /** Whether a folder of the name `title` is made for it. */
  folder: boolean;
  /** `folders`: inside of that folder. */
  files: Array<{ file: Incoming; folders: string[] }>;
}

export interface Sorted {
  books: NewBook[];
  /** Files that are no part of a book. */
  skipped: number;
  /** Several loose files that can be one book or many: only the listener knows. */
  isGuess: boolean;
}

const isBook = (name: string): boolean => audioExt(name) !== null || isEpubName(name);
const isUseful = ({ name, size }: Incoming): boolean => size > 0 && (isBookFile(name) || extraKind({ name, mimeType: '' }) !== null);
const plainName = (name: string): string => name.replace(/\.[^.]*$/, '') || name;
/** Bard takes each of these for a book, wherever it lies. */
const isWhole = (name: string): boolean => ['m4b', 'm4a'].includes(audioExt(name) ?? '') || isEpubName(name);

/** What the names begin with alike, without a number or a word that was cut off: "Dune - 01", "Dune - 02" is "Dune". */
export function commonTitle(names: string[]): string {
  let same = plainName(names[0] ?? '');
  for (const name of names) while (!name.startsWith(same)) same = same.slice(0, -1);
  const title = same.replace(/\d+$/, '').replace(/[\s_.,\-–()[\]#]+$/u, '').replace(/[\s_.\-–(]*\b(part|chapter|track|disc|disk|cd|teil|kapitel)$/iu, '').trim();
  return title.length > 1 ? title : 'New audiobook';
}

/** `apart`: loose files of sound are a book each. */
export function sortIncoming(files: Incoming[], { apart = false }: { apart?: boolean } = {}): Sorted {
  const useful = files.filter(isUseful).sort((a, b) => naturalCompare(a.name, b.name));
  const books: NewBook[] = [];
  let kept = 0;
  const add = (book: NewBook): void => {
    books.push(book);
    kept += book.files.length;
  };

  const dropped = new Map<string, Incoming[]>();
  for (const f of useful) if (f.folders.length > 0) dropped.set(f.folders[0]!, [...(dropped.get(f.folders[0]!) ?? []), f]);
  for (const [title, inside] of dropped) {
    if (inside.some((f) => isBook(f.name))) add({ title, folder: true, files: inside.map((file) => ({ file, folders: file.folders.slice(1) })) });
  }

  const loose = useful.filter((f) => f.folders.length === 0);
  const parts = loose.filter((f) => audioExt(f.name) !== null && !isWhole(f.name));
  const asOne = parts.length > 1 && !apart;
  const own = loose.filter((f) => isBook(f.name) && !(asOne && parts.includes(f)));
  const beside = loose.filter((f) => !isBook(f.name));
  const flat = (all: Incoming[]): NewBook['files'] => all.map((file) => ({ file, folders: [] }));
  // A cover or a map says nothing of whose it is, unless there is one book only.
  const isOnly = (asOne ? 1 : 0) + own.length === 1 && beside.length > 0;
  if (asOne) add({ title: commonTitle(parts.map((f) => f.name)), folder: true, files: flat(isOnly ? [...parts, ...beside] : parts) });
  for (const file of own) add({ title: plainName(file.name), folder: isOnly, files: flat(isOnly ? [file, ...beside] : [file]) });
  return { books, skipped: files.length - kept, isGuess: parts.length > 1 };
}

const TYPES: Record<string, string> = {
  mp3: 'audio/mpeg', m4b: 'audio/mp4', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  epub: 'application/epub+zip', pdf: 'application/pdf', json: 'application/json', opf: 'application/oebps-package+xml',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif',
};
export const typeOf = (name: string): string => TYPES[/\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''] ?? 'application/octet-stream';
