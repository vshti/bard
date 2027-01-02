/**
 * Which audiobook is the voice of which ebook, as the listener said it. One file for all of them, `pairs.json`. Once a
 * device has found the ebook's sentences in the audiobook, the two are one book everywhere: that of the ebook, which is
 * then as one with a voice inside. Pure functions.
 */
import { timeOf } from '../sync/records';
import { isEbook, type Book, type Library } from '../types';

/** What came of it. `other`: the audiobook says something else than the ebook. */
export interface Outcome {
  /** See `soundKeyOf`: another recording has to be looked at anew. */
  key: string;
  is: 'ready' | 'other';
}

export interface Pair {
  at: string;
  /** The audiobook. Null: none any more. */
  to: string | null;
  done?: Outcome;
}

export interface AllPairs {
  schemaVersion: 1;
  /** By the id of the ebook. */
  books: Record<string, Pair>;
}

export const NO_PAIRS: AllPairs = { schemaVersion: 1, books: {} };

/** As in `hidden.ts`. */
const LAST_MS = 8e15;

/** In one order, so that equal ones are equal text. */
function made(books: Iterable<[string, Pair]>): AllPairs {
  const sorted = [...books].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { schemaVersion: 1, books: Object.fromEntries(sorted.map(([id, { at, to, done }]) => [id, { at, to, ...(done && to !== null ? { done: { key: done.key, is: done.is } } : {}) }])) };
}

/** Null: unreadable. `'newer'`: a newer Bard wrote it, never overwrite it. What is malformed in it is dropped. */
export function parsePairs(text: string): AllPairs | 'newer' | null {
  let d: unknown;
  try {
    d = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof d !== 'object' || d === null) return null;
  const { schemaVersion, books } = d as { schemaVersion?: unknown; books?: unknown };
  if (typeof schemaVersion === 'number' && schemaVersion > 1) return 'newer';
  if (schemaVersion !== 1 || typeof books !== 'object' || books === null) return null;
  const good: Array<[string, Pair]> = [];
  for (const [id, raw] of Object.entries(books as Record<string, { at?: unknown; to?: unknown; done?: { key?: unknown; is?: unknown } | null } | null>)) {
    const ms = typeof raw?.at === 'string' ? Date.parse(raw.at) : NaN;
    if (!(ms <= LAST_MS) || (raw!.to !== null && typeof raw!.to !== 'string')) continue;
    const { key, is } = raw!.done ?? {};
    const done = typeof key === 'string' && (is === 'ready' || is === 'other') ? { done: { key, is } as Outcome } : {};
    good.push([id, { at: new Date(ms).toISOString(), to: raw!.to, ...done }]);
  }
  return made(good);
}

/** `current` with this audiobook for the ebook, or none, at `now`, or just after what that replaces: a slow clock must not lose it. */
export function changePair(current: AllPairs, ebookId: string, to: string | null, now: Date): AllPairs {
  const old = current.books[ebookId];
  if (!old && to === null) return current;
  const ms = Math.min(old ? Math.max(now.getTime(), timeOf(old.at) + 1) : now.getTime(), LAST_MS);
  return made(Object.entries({ ...current.books, [ebookId]: { at: new Date(ms).toISOString(), to } }));
}

/** What came of it, if the pair is still that one. It is only a moment later than the listener's word: whatever they say next counts. */
export function settlePair(current: AllPairs, ebookId: string, to: string, done: Outcome): AllPairs {
  const old = current.books[ebookId];
  if (old?.to !== to || (old.done?.key === done.key && old.done.is === done.is)) return current;
  return made(Object.entries({ ...current.books, [ebookId]: { at: new Date(Math.min(timeOf(old.at) + 1, LAST_MS)).toISOString(), to, done } }));
}

const weightOf = (p: Pair): string => `${p.done ? 1 : 0}${JSON.stringify(p)}`;

/** Of each the later one; at the same time one that is settled, and else the same one on every device. */
export function mergePairs(a: AllPairs, b: AllPairs): AllPairs {
  const all = new Map(Object.entries(a.books));
  for (const [id, theirs] of Object.entries(b.books)) {
    const mine = all.get(id);
    const later = mine ? timeOf(theirs.at) - timeOf(mine.at) : 1;
    if (later > 0 || (later === 0 && weightOf(theirs) > weightOf(mine!))) all.set(id, theirs);
  }
  return made(all);
}

/** The audiobook that this ebook shall have, if both are in the library. */
export function wantedPair(all: AllPairs, library: Library | null, ebookId: string): string | null {
  const to = Object.hasOwn(all.books, ebookId) ? all.books[ebookId]!.to : null;
  const [ebook, audio] = [library?.books[ebookId], library?.books[to ?? '']];
  return ebook && audio && isEbook(ebook) && !isEbook(audio) ? to : null;
}

/** The pairs that are one book now, by ebook. An audiobook is the voice of one of them: of the last one it was given to. */
export function readyPairs(all: AllPairs, library: Library | null, keyOf: (audiobookId: string) => string): Map<string, string> {
  const last = new Map<string, string>();
  const inTime = Object.entries(all.books).sort(([, a], [, b]) => timeOf(a.at) - timeOf(b.at));
  for (const [id, { done }] of inTime) {
    const to = wantedPair(all, library, id);
    if (to !== null && done?.is === 'ready' && done.key === keyOf(to)) last.set(to, id);
  }
  return new Map([...last].map(([audio, ebook]) => [ebook, audio]));
}

/** The ebooks stand where their audiobooks do, too. The audiobooks are still there; lists leave them out. */
export function joinPairs(library: Library, pairs: ReadonlyMap<string, string>): Library {
  if (pairs.size === 0) return library;
  const books = { ...library.books };
  const series = { ...library.series };
  let { top } = library;
  for (const [ebookId, audioId] of pairs) {
    const [ebook, audio] = [books[ebookId], books[audioId]];
    if (!ebook || !audio) continue;
    const place = audio.seriesId === null || !series[audio.seriesId] ? {} : { seriesId: audio.seriesId, seriesIndex: audio.seriesIndex ?? ebook.seriesIndex };
    books[ebookId] = { ...ebook, ...(audio.extras ? { extras: audio.extras } : {}), ...place };
    if (!place.seriesId || place.seriesId === ebook.seriesId) continue;
    const its = series[place.seriesId]!;
    if (!its.bookIds.includes(ebookId)) series[its.id] = { ...its, bookIds: its.bookIds.flatMap((id) => (id === audioId ? [id, ebookId] : [id])) };
    top = top.filter((t) => t.type !== 'book' || t.id !== ebookId);
  }
  return { ...library, books, series, top };
}

/** Short, and another one for other files. */
export function soundKeyOf(partsKey: string): string {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (let i = 0; i < partsKey.length; i++) {
    const c = partsKey.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** How large the sound of an ebook is: its whole file, or its audiobook. */
export function soundBytesOf(book: Book, library: Library, pairs: ReadonlyMap<string, string>): number {
  const voice = library.books[pairs.get(book.id) ?? ''];
  return voice ? voice.parts.reduce((sum, p) => sum + p.size, 0) : (book.epub?.size ?? 0);
}
