/**
 * Where a listener is in a book: an audio file and a time within it. The time
 * in the whole book (`bookPositionMs`) moves when a file's length or the
 * folder changes, so it only serves the screens, older versions of Bard, and
 * a place whose file is gone. Pure; the Android code (plan 3) follows the same
 * rules, see `tests/fixtures/latest-position.json`.
 */
import type { IndexEntry } from '../library';
import { placeAt } from '../media/uneven';

/** Positions this close (inclusive) are the same place (spec §9). */
export const SAME_PLACE_MS = 30_000;

export interface Place {
  /** Of an ebook always the time in its text, also when the place is one in its sound (plan 4.3). */
  bookPositionMs: number;
  /**
   * Absent when only the time in the book is known (bookmarks of older
   * versions). '' with time 0 is the start of the book: it was only marked.
   */
  partFileId?: string;
  partOffsetMs?: number;
}

/** A place as a progress record holds it. */
export type FilePlace = Required<Place>;

type Parts = IndexEntry['parts'];

/** The files of a book on this device. `read` is false when any length is a guess. */
export interface BookParts {
  parts: Parts;
  read: boolean;
  /** Plan 4.3, of an ebook: a place in its other form, as one in these files. Unchanged when it is one, or can't be told. */
  translate?(p: Place): Place;
  /** With `translate`: as a record holds a place in these files. */
  stored?(p: FilePlace): FilePlace;
  /** Where the sentence starts that is spoken then in one of these files, or that was spoken last. 0 before the first one. */
  sentenceStart?(fileId: string, offsetMs: number): number;
  /** Where the next one starts in the same file; null after the last. */
  nextSentence?(fileId: string, offsetMs: number): number | null;
  /**
   * Where a skip to this moment of a file should land, so that no sentence is heard from its middle. Unchanged when
   * none starts near. `after`: it goes forward, and must come later than this in the file; null when it goes back.
   */
  skipTo?(fileId: string, toMs: number, after: number | null): number;
  /** False when much of the book comes after the end of these files, so that hearing it all doesn't finish it. */
  whole?: boolean;
  /** Whether nothing in these files comes after this place of the other form. */
  over?(p: Place): boolean;
  /** The files that places of two forms are compared in. Absent: these. */
  finer?: BookParts;
}

export function partsOfEntry(e: Pick<IndexEntry, 'parts' | 'unread' | 'durationEstimated'>): BookParts {
  return { parts: e.parts, read: !e.unread && !e.durationEstimated };
}

/** More than this much past the length that was measured, a place can't be meant so. */
const PAST_MEASURED = 1.02;

/**
 * The time in the file. In an uneven MP3 what was saved before it was measured is one of the player's guessed times: a
 * share of the file's bytes, which is where such a place always led to.
 */
function offsetIn(p: Place, part: Parts[number] | undefined): number {
  const offsetMs = Math.max(0, p.partOffsetMs ?? 0);
  if (!part?.uneven) return offsetMs;
  const { listenedAt, updatedAt, createdAt } = p as { listenedAt?: string; updatedAt?: string; createdAt?: string };
  const savedMs = Date.parse(listenedAt ?? updatedAt ?? createdAt ?? '');
  const isGuessed = offsetMs > part.durationMs * PAST_MEASURED || savedMs < Date.parse(part.since ?? '');
  return isGuessed ? Math.round(placeAt(part.uneven, offsetMs / part.uneven.guessMs)) : offsetMs;
}

function startOf(parts: Parts, index: number): number {
  let start = 0;
  for (let i = 0; i < index; i++) start += parts[i]!.durationMs;
  return start;
}

const isStart = (p: Place): boolean => p.partFileId === '' && p.bookPositionMs <= 0;

/** Whether it says which file and where in it. */
const isWhole = (p: Place): boolean => isStart(p) || (!!p.partFileId && p.partOffsetMs !== undefined);

/** The file's index in the book, or -1. If it is there twice, the one nearest to the time in the book. */
function indexOf(p: Place, parts: Parts): number {
  if (isStart(p) && parts.length > 0) return 0;
  let best = -1;
  let distance = Infinity;
  parts.forEach((part, i) => {
    if (!p.partFileId || part.fileId !== p.partFileId) return;
    const d = Math.abs(startOf(parts, i) + (p.partOffsetMs ?? 0) - p.bookPositionMs);
    if (d < distance) [best, distance] = [i, d];
  });
  return best;
}

export interface FoundPlace {
  partIndex: number;
  /** May be past the stored length, which can be a guess: the audio decides. */
  offsetMs: number;
  /** The file isn't in the book, or not known: this is the time in the book instead. */
  gone: boolean;
}

export function findPlace(p: Place, parts: Parts): FoundPlace {
  const i = indexOf(p, parts);
  if (i >= 0) return { partIndex: i, offsetMs: offsetIn(p, parts[i]), gone: false };
  // As `Timeline.locate`: a border belongs to the later file, the end to the last one.
  let left = Math.max(0, p.bookPositionMs);
  for (let at = 0; at < parts.length; at++) {
    const { durationMs } = parts[at]!;
    if (left < durationMs) return { partIndex: at, offsetMs: left, gone: true };
    if (at === parts.length - 1) return { partIndex: at, offsetMs: durationMs, gone: true };
    left -= durationMs;
  }
  return { partIndex: 0, offsetMs: 0, gone: true };
}

/** `findPlace` for a place of either form. */
export function findIn(p: Place, book: BookParts): FoundPlace {
  const found = findPlace(p, book.parts);
  if (!found.gone || !book.translate) return found;
  const there = book.translate(p);
  if (there !== p) return findPlace(there, book.parts);
  // In neither form: the time is one in the text.
  const near = book.finer && findPlace(p, book.finer.parts);
  const fileId = near && book.finer!.parts[near.partIndex]?.fileId;
  if (!near || !fileId) return found;
  return { ...findPlace(book.translate({ ...p, partFileId: fileId, partOffsetMs: near.offsetMs }), book.parts), gone: true };
}

/**
 * The time in the book of a part and an offset. Past the stored length it
 * stays just inside the file, so nothing on screen runs ahead of the sound.
 */
export function bookMsAt(partIndex: number, offsetMs: number, parts: Parts): number {
  const part = parts[partIndex];
  if (!part) return 0;
  const last = partIndex === parts.length - 1;
  const inside = Math.min(offsetMs, last ? part.durationMs : Math.max(0, part.durationMs - 1));
  return startOf(parts, partIndex) + Math.max(0, inside);
}

/** A place as a time in the book on this device; the saved time while its files aren't known. */
export function bookMsOf(p: Place, parts: Parts | undefined): number {
  if (!parts?.length) return p.bookPositionMs;
  const { partIndex, offsetMs } = findPlace(p, parts);
  return bookMsAt(partIndex, offsetMs, parts);
}

/** The same for a place of either form. */
export function bookMsIn(p: Place, book: BookParts): number {
  if (book.parts.length === 0) return p.bookPositionMs;
  const { partIndex, offsetMs } = findIn(p, book);
  return bookMsAt(partIndex, offsetMs, book.parts);
}

/** How far apart two places are; null when that can't be told, so they count as different. */
export function placeDistance(a: Place, b: Place, book?: BookParts): number | null {
  if (!isWhole(a) || !isWhole(b)) return null;
  if (book?.translate && a.partFileId !== b.partFileId && (indexOf(a, book.parts) < 0 || indexOf(b, book.parts) < 0)) {
    // Not both in these files: by the text, where a page and the first spoken words are two places.
    const { finer, ...own } = book.finer ?? book;
    const to = own.translate ?? ((p: Place) => p);
    return placeDistance(to(a), to(b), { parts: own.parts, read: own.read });
  }
  const parts = book?.parts ?? [];
  const fileOf = (p: Place): string => (isStart(p) ? (parts[0]?.fileId ?? '') : p.partFileId!);
  const [fileA, fileB] = [fileOf(a), fileOf(b)];
  const [ia, ib] = [indexOf(a, parts), indexOf(b, parts)];
  const offset = (p: Place): number => offsetIn(p, parts[p === a ? ia : ib]);
  // A file that is in the book twice makes two places.
  if (fileA === fileB && ia === ib) return Math.abs(offset(a) - offset(b));

  // Two files: only their border can make them one place, and only with real lengths.
  if (!book?.read) return null;
  if (ia < 0 || ib < 0) return null;
  // A place well past the end of its file: so that length is wrong too.
  const fits = (p: Place, i: number): boolean => offset(p) <= parts[i]!.durationMs + SAME_PLACE_MS;
  if (!fits(a, ia) || !fits(b, ib)) return null;
  // Up to the end of the file: what is past it is not time in the next one.
  const at = (p: Place, i: number): number => startOf(parts, i) + Math.min(offset(p), parts[i]!.durationMs);
  return Math.abs(at(a, ia) - at(b, ib));
}

/** Whether both are the same place, 30 s or less apart. In doubt they are not: a place is never dropped. */
export function samePlace(a: Place, b: Place, book?: BookParts): boolean {
  const d = placeDistance(a, b, book);
  return d !== null && d <= SAME_PLACE_MS;
}

/** Whether both are the very same place, as saved. The time in the book counts only if a file isn't known, or for a start of the book. */
export function equalPlace(a: Place, b: Place): boolean {
  if (!a.partFileId || !b.partFileId) return a.bookPositionMs === b.bookPositionMs;
  return a.partFileId === b.partFileId && (a.partOffsetMs ?? 0) === (b.partOffsetMs ?? 0);
}

/** Only the three fields of a place. */
export function filePlaceOf(p: FilePlace): FilePlace {
  return { partFileId: p.partFileId, partOffsetMs: p.partOffsetMs, bookPositionMs: p.bookPositionMs };
}
