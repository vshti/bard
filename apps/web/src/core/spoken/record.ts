/** What is said in an audiobook, as the Windows app wrote it down: one file for each book, here and in Drive. */

/** In Drive: `<book id>.json`. */
export const SPOKEN_FOLDER = 'transcripts/';
/** In Drive, too: what another device asks the Windows app to write down. */
export const ASKS_FOLDER = 'transcript-asks/';

/** When it begins and ends in its file, and its words. */
export type Line = [beginMs: number, endMs: number, text: string];

export interface SpokenPart {
  fileId: string;
  /** Another one with the same id is another recording. */
  size: number;
  /** Heard up to here. */
  toMs: number;
  whole: boolean;
  lines: Line[];
}

export interface Transcript {
  schemaVersion: 1;
  bookId: string;
  updatedAt: string;
  /** In the order of the book, as far as they were begun. */
  parts: SpokenPart[];
  /** With the words of its ebook. */
  mended?: true;
}

const isDict = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const isLine = (x: unknown): x is Line => Array.isArray(x) && isTime(x[0]) && isTime(x[1]) && typeof x[2] === 'string';
const isPart = (x: unknown): x is SpokenPart =>
  isDict(x) && typeof x.fileId === 'string' && isTime(x.size) && isTime(x.toMs) && typeof x.whole === 'boolean' && Array.isArray(x.lines) && x.lines.every(isLine);

/** Null: not one of this book. A later Bard's is as good as none, and is made again if it is wanted. */
export function parseTranscript(raw: unknown, bookId: string): Transcript | null {
  if (!isDict(raw) || raw.schemaVersion !== 1 || raw.bookId !== bookId || !Array.isArray(raw.parts) || !raw.parts.every(isPart)) return null;
  return { schemaVersion: 1, bookId, updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '', parts: raw.parts, ...(raw.mended === true ? { mended: true as const } : {}) };
}

type File = { fileId: string; size: number };

/** Only the parts that are still the book's, in its order. */
export function fitted(t: Transcript, files: File[]): Transcript {
  const parts = files.flatMap(({ fileId, size }) => t.parts.filter((p) => p.fileId === fileId && p.size === size).slice(0, 1));
  return parts.length === t.parts.length && parts.every((p, i) => p === t.parts[i]) ? t : { ...t, parts };
}

export const isWhole = (t: Transcript | null, files: File[]): boolean => !!t && files.length > 0 && files.every(({ fileId, size }) => t.parts.some((p) => p.whole && p.fileId === fileId && p.size === size));

/** Which of two has more of the book. */
export const further = (a: Transcript, b: Transcript): Transcript => {
  const heard = (t: Transcript): number => t.parts.reduce((sum, p) => sum + p.toMs, 0);
  return heard(b) > heard(a) ? b : a;
};
