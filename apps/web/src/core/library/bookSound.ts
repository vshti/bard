/**
 * What a book sounds like, where the listener chose that for this book: skip silence, the boost, calmer loud scenes, and for a narrated
 * ebook one speed for listening and one for reading along. One file for all books, `sound.json`. Not in the book's
 * place: an older Bard would drop a field it doesn't know, and Android's part writes places too. Pure functions.
 */
import { timeOf } from '../sync/records';

export interface OwnSound {
  /** Absent, as the next: what Settings says. */
  skipSilence?: boolean;
  volumeBoost?: boolean;
  /** Not in Settings: absent is off. */
  calmLoud?: boolean;
  /** Both speeds are absent until one is chosen while reading along: until then a book has one speed, that of its place. */
  listen?: number;
  along?: number;
}

type Field = keyof OwnSound;
type Stamped = { at: string; to: boolean | number };

export interface BookSounds {
  schemaVersion: 1;
  /** By book id. Each choice has its own time, so two devices can change different ones. */
  books: Record<string, Partial<Record<Field, Stamped>>>;
}

export const NO_SOUNDS: BookSounds = { schemaVersion: 1, books: {} };

const FIELDS: readonly Field[] = ['skipSilence', 'volumeBoost', 'calmLoud', 'listen', 'along'];
/** As in `hidden.ts`. */
const LAST_MS = 8e15;

/** As the player has it. */
export const speedStep = (rate: number): number => Math.round(Math.min(Math.max(rate, 0.5), 3) * 10) / 10;

const isValue = (field: Field, v: unknown): v is boolean | number =>
  field === 'listen' || field === 'along' ? typeof v === 'number' && v >= 0.5 && v <= 3 : typeof v === 'boolean';

/** In one order, so that equal ones are equal text. */
function made(books: Iterable<[string, Partial<Record<Field, Stamped>>]>): BookSounds {
  const sorted = [...books].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const inOrder = sorted.map(([id, own]) => [id, Object.fromEntries(FIELDS.flatMap((f) => (own[f] ? [[f, { at: own[f].at, to: own[f].to }]] : [])))] as const);
  return { schemaVersion: 1, books: Object.fromEntries(inOrder.filter(([, own]) => Object.keys(own).length > 0)) };
}

/** Null: unreadable. `'newer'`: a newer Bard wrote it, never overwrite it. What is malformed in it is dropped. */
export function parseSounds(text: string): BookSounds | 'newer' | null {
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
    Object.entries(books as Record<string, Partial<Record<Field, { at?: unknown; to?: unknown } | null>> | null>).map(([id, raw]) => {
      const own: Partial<Record<Field, Stamped>> = {};
      for (const f of FIELDS) {
        const { at, to } = raw?.[f] ?? {};
        const ms = typeof at === 'string' ? Date.parse(at) : NaN;
        if (ms <= LAST_MS && isValue(f, to)) own[f] = { at: new Date(ms).toISOString(), to };
      }
      return [id, own];
    }),
  );
}

/** `current` with these choices for a book, made at `now`, or just after what that replaces: a slow clock must not lose them. */
export function changeSound(current: BookSounds, bookId: string, choices: OwnSound, now: Date): BookSounds {
  const own = { ...current.books[bookId] };
  for (const f of FIELDS) {
    const to = choices[f];
    const old = own[f];
    if (to === undefined || old?.to === to) continue;
    const ms = Math.min(old ? Math.max(now.getTime(), timeOf(old.at) + 1) : now.getTime(), LAST_MS);
    own[f] = { at: new Date(ms).toISOString(), to };
  }
  return made(Object.entries({ ...current.books, [bookId]: own }));
}

/** Of each choice the later one; at the same time the greater, so that every device picks the same. */
export function mergeSounds(a: BookSounds, b: BookSounds): BookSounds {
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

export const soundsOf = (all: BookSounds): Record<string, OwnSound> =>
  Object.fromEntries(Object.entries(all.books).map(([id, own]) => [id, Object.fromEntries(Object.entries(own).map(([f, { to }]) => [f, to])) as OwnSound]));

export interface Effects {
  skipSilence: boolean;
  volumeBoost: boolean;
  calmLoud: boolean;
}

/** What a book plays with: its own choice, else that of Settings. */
export const effectsOf = (own: OwnSound | undefined, usual: Omit<Effects, 'calmLoud'>): Effects => ({
  skipSilence: own?.skipSilence ?? usual.skipSilence,
  volumeBoost: own?.volumeBoost ?? usual.volumeBoost,
  calmLoud: own?.calmLoud ?? false,
});
