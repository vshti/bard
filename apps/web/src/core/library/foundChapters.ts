/**
 * Chapters that Bard found in what is said in an audiobook that has none of its own (`core/spoken/headings.ts`). One file
 * for all books, `found-chapters.json`, merged book by book. They are laid over the index entry like the edits, and under
 * them: a name the listener gives to one counts. Pure functions.
 */
import type { FoundFiles } from '../spoken/headings';
import { timeOf } from '../sync/records';
import type { BookChapter } from '../types';
import { needsReading, type IndexEntry } from './index';

export const FOUND_FILE = 'found-chapters.json';

export interface FoundChapters {
  at: string;
  /** Empty: looked for, and there are none. */
  files: FoundFiles;
  /** The listener took them away. */
  isOff?: true;
}
export interface AllFound {
  schemaVersion: 1;
  /** By book id. */
  books: Record<string, FoundChapters>;
}

export const NONE_FOUND: AllFound = { schemaVersion: 1, books: {} };

/** As in `hidden.ts`. */
const LAST_MS = 8e15;

/** In one order, so that equal ones are equal text. */
const made = (books: Iterable<[string, FoundChapters]>): AllFound => ({
  schemaVersion: 1,
  books: Object.fromEntries([...books].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, { at, files, isOff }]) => [id, { at, files, ...(isOff ? { isOff } : {}) }])),
});

const isDict = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function readFiles(raw: Record<string, unknown>): FoundFiles {
  const files: FoundFiles = {};
  for (const [id, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    const good = (list as unknown[]).flatMap((c): FoundFiles[string] =>
      Array.isArray(c) && typeof c[0] === 'number' && c[0] >= 0 && c[0] <= LAST_MS && typeof c[1] === 'string' && c[1].trim() ? [[Math.round(c[0]), c[1]]] : [],
    );
    if (good.length) files[id] = good.sort((a, b) => a[0] - b[0]);
  }
  return files;
}

/** Null: unreadable. `'newer'`: a newer Bard wrote it, never overwrite it. What is malformed in it is dropped. */
export function parseFound(text: string): AllFound | 'newer' | null {
  let d: unknown;
  try {
    d = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isDict(d)) return null;
  if (typeof d.schemaVersion === 'number' && d.schemaVersion > 1) return 'newer';
  if (d.schemaVersion !== 1 || !isDict(d.books)) return null;
  const good: Array<[string, FoundChapters]> = [];
  for (const [id, raw] of Object.entries(d.books)) {
    if (!isDict(raw) || typeof raw.at !== 'string' || !isDict(raw.files)) continue;
    const ms = Date.parse(raw.at);
    if (ms <= LAST_MS) good.push([id, { at: new Date(ms).toISOString(), files: readFiles(raw.files), ...(raw.isOff === true ? { isOff: true as const } : {}) }]);
  }
  return made(good);
}

/** Of each book the later one; at the same time the greater text, so that every device picks the same. */
export function mergeFound(a: AllFound, b: AllFound): AllFound {
  const all = new Map(Object.entries(a.books));
  for (const [id, theirs] of Object.entries(b.books)) {
    const mine = all.get(id);
    const later = mine ? timeOf(theirs.at) - timeOf(mine.at) : 1;
    if (later > 0 || (later === 0 && JSON.stringify(theirs) > JSON.stringify(mine))) all.set(id, theirs);
  }
  return made(all);
}

export function setFound(all: AllFound, bookId: string, to: Omit<FoundChapters, 'at'>, now: Date): AllFound {
  const old = all.books[bookId];
  const ms = Math.min(old ? Math.max(now.getTime(), timeOf(old.at) + 1) : now.getTime(), LAST_MS);
  return made([...Object.entries(all.books).filter(([id]) => id !== bookId), [bookId, { at: new Date(ms).toISOString(), ...to }]]);
}

/** What `buildChapters` makes up: the one named after the book, or a "Part N" for each file. */
export const hasNoChapters = ({ chapters, parts, ebook }: IndexEntry): boolean =>
  !ebook && parts.length > 0 && (chapters.length <= 1 || (chapters.length === parts.length && chapters.every((c, i) => c.title === `Part ${i + 1}`)));

/** The entry with the chapters that were found. The same one where there is nothing to lay over it. */
export function withFound(entry: IndexEntry, found: FoundChapters | undefined): IndexEntry {
  // With guessed lengths nobody knows when a file begins.
  if (!found || found.isOff || needsReading(entry) || !hasNoChapters(entry)) return entry;
  const chapters: BookChapter[] = [];
  let startMs = 0;
  for (const { fileId, durationMs } of entry.parts) {
    for (const [ms, title] of Object.hasOwn(found.files, fileId) ? found.files[fileId]! : []) if (ms < durationMs) chapters.push({ title, startMs: startMs + ms });
    startMs += durationMs;
  }
  // Other files than those that were heard.
  if (chapters.length < 2) return entry;
  chapters[0]!.startMs = 0;
  return { ...entry, chapters };
}
