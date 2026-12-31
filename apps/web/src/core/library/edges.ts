/**
 * The opening of a book and its credits, which the player leaves out: how long they are, said once for all audiobooks
 * of a series, or for a book that is in none. One file for all of them, `edges.json`. Pure functions.
 */
import { timeOf } from '../sync/records';
import type { BookParts } from '../sync/place';
import { isEbook, type Library } from '../types';

export interface Edges {
  /** 0: played. */
  openingMs: number;
  creditsMs: number;
}

type Stamped = { at: string; to: number };

export interface AllEdges {
  schemaVersion: 1;
  /** By the id of the series, else of the book. Each length has its own time, so two devices can change different ones. */
  books: Record<string, Partial<Record<keyof Edges, Stamped>>>;
}

export const NO_EDGES: AllEdges = { schemaVersion: 1, books: {} };
export const PLAYS_ALL: Edges = { openingMs: 0, creditsMs: 0 };

/** Longer than this it is a part of the story. */
export const LONGEST_EDGE_MS = 15 * 60_000;

const FIELDS = ['openingMs', 'creditsMs'] as const;
/** As in `hidden.ts`. */
const LAST_MS = 8e15;

/** In one order, so that equal ones are equal text. */
function made(books: Iterable<[string, AllEdges['books'][string]]>): AllEdges {
  const sorted = [...books].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const inOrder = sorted.map(([id, own]) => [id, Object.fromEntries(FIELDS.flatMap((f) => (own[f] ? [[f, { at: own[f].at, to: own[f].to }]] : [])))] as const);
  return { schemaVersion: 1, books: Object.fromEntries(inOrder.filter(([, own]) => Object.keys(own).length > 0)) };
}

/** Null: unreadable. `'newer'`: a newer Bard wrote it, never overwrite it. What is malformed in it is dropped. */
export function parseEdges(text: string): AllEdges | 'newer' | null {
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
  return made(
    Object.entries(books as Record<string, Partial<Record<keyof Edges, { at?: unknown; to?: unknown } | null>> | null>).map(([id, raw]) => {
      const own: AllEdges['books'][string] = {};
      for (const f of FIELDS) {
        const { at, to } = raw?.[f] ?? {};
        const ms = typeof at === 'string' ? Date.parse(at) : NaN;
        if (ms <= LAST_MS && typeof to === 'number' && to >= 0 && to <= LONGEST_EDGE_MS) own[f] = { at: new Date(ms).toISOString(), to };
      }
      return [id, own];
    }),
  );
}

/** `current` with these lengths, set at `now`, or just after what that replaces: a slow clock must not lose them. */
export function changeEdges(current: AllEdges, id: string, to: Partial<Edges>, now: Date): AllEdges {
  const own = { ...current.books[id] };
  for (const f of FIELDS) {
    const old = own[f];
    if (to[f] === undefined) continue;
    const next = Math.round(Math.min(Math.max(to[f], 0), LONGEST_EDGE_MS));
    if ((old?.to ?? 0) === next) continue;
    const ms = Math.min(old ? Math.max(now.getTime(), timeOf(old.at) + 1) : now.getTime(), LAST_MS);
    own[f] = { at: new Date(ms).toISOString(), to: next };
  }
  return made(Object.entries({ ...current.books, [id]: own }));
}

/** Of each length the later one; at the same time the greater, so that every device picks the same. */
export function mergeEdges(a: AllEdges, b: AllEdges): AllEdges {
  const all = new Map(Object.entries(a.books));
  for (const [id, theirs] of Object.entries(b.books)) {
    const own = { ...all.get(id) };
    for (const f of FIELDS) {
      const [mine, other] = [own[f], theirs[f]];
      if (!other) continue;
      const later = mine ? timeOf(other.at) - timeOf(mine.at) : 1;
      if (later > 0 || (later === 0 && other.to > mine!.to)) own[f] = other;
    }
    all.set(id, own);
  }
  return made(all);
}

/** Whose lengths count for this book: its series', else its own. Null: an ebook's voice has none. */
export function edgesIdOf(library: Library, bookId: string): string | null {
  const book = library.books[bookId];
  return !book || isEbook(book) ? null : (book.seriesId ?? bookId);
}

export function edgesOf(all: AllEdges, library: Library, bookId: string): Edges {
  const own = all.books[edgesIdOf(library, bookId) ?? ''];
  return { openingMs: own?.openingMs?.to ?? 0, creditsMs: own?.creditsMs?.to ?? 0 };
}

/** From where to where a book plays, in its own time. Null: from its start, and to its end. */
export interface PlayedPart {
  fromMs: number | null;
  toMs: number | null;
}

/** With guessed lengths nobody knows where the end is, nor what comes after the first file. A short book is no opening. */
export function playedPart({ openingMs, creditsMs }: Edges, { parts, read }: Pick<BookParts, 'parts' | 'read'>): PlayedPart {
  const totalMs = parts.reduce((sum, p) => sum + p.durationMs, 0);
  const fits = (ms: number): boolean => ms > 0 && ms < totalMs / 3;
  return {
    fromMs: fits(openingMs) && (read || parts.length === 1 || openingMs < (parts[0]?.durationMs ?? 0)) ? openingMs : null,
    toMs: fits(creditsMs) && read ? totalMs - creditsMs : null,
  };
}
