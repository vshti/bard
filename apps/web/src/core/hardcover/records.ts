/**
 * Plan 5: one record per book with a status or a match, synced as `hardcover/<bookId>.json`. Each field carries the time
 * of its last change, and of two records the newer change of each field counts. A field this Bard doesn't know stays.
 */
import { timeOf } from '../sync/records';
import { known, listOf, numberOf, objectOf, slugOf } from './catalog';
import { readDetails, type Details } from './details';
import { dayOf, starsOf } from './readerShelf';
import { isStatus, type Edition, type Match, type Shelf, type Status } from './types';

export interface Fields {
  /** Null: the match was taken away. */
  match: Match | null;
  /** The status in Bard. */
  shelf: Shelf | null;
  /** What Hardcover had when it was last asked. Null: not there. */
  there: { status: Status | null };
  /** What it still has to be told. */
  todo: Todo | null;
  /** The question that was last asked about this book, also when the answer was no. */
  asked: Status | null;
  /** How far progress was sent: 0 to 1. */
  sent: { fraction: number } | null;
  /** False: this book's progress stays in Bard. */
  sending: boolean;
  /** What Hardcover says of the book. */
  details: Details | null;
}
type Name = keyof Fields;
/** `user`: whose shelf it is for. */
export type Todo = Shelf & { user: number };

interface Stamped {
  at: string;
  value: unknown;
}
export interface Link {
  schemaVersion: 1;
  bookId: string;
  fields: Record<string, Stamped>;
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function readEdition(v: unknown): Edition | null {
  const e = objectOf(v);
  const id = numberOf(e.id);
  if (id === undefined) return null;
  const format = e.format === 'physical' || e.format === 'audio' || e.format === 'ebook' ? e.format : null;
  return {
    ...known<Omit<Edition, 'format'>>({
      id,
      title: text(e.title),
      seconds: numberOf(e.seconds),
      pages: numberOf(e.pages),
      year: numberOf(e.year),
      publisher: text(e.publisher),
      language: text(e.language),
      imageUrl: text(e.imageUrl),
    }),
    format,
  };
}

function readMatch(v: unknown): Match | null {
  const m = objectOf(v);
  const id = numberOf(m.id);
  if (id === undefined) return null;
  return {
    ...known<Omit<Match, 'edition'>>({ id, title: text(m.title) ?? 'Untitled', author: text(m.author), slug: slugOf(m.slug), imageUrl: text(m.imageUrl) }),
    edition: readEdition(m.edition),
  };
}

function readShelf(v: unknown): Shelf | null {
  const s = objectOf(v);
  if (!isStatus(s.status)) return null;
  const guessed = (['startedOn', 'finishedOn'] as const).filter((day) => listOf(s.guessed).includes(day));
  return known<Shelf>({
    status: s.status,
    startedOn: dayOf(s.startedOn) ?? undefined,
    finishedOn: dayOf(s.finishedOn) ?? undefined,
    guessed: guessed.length > 0 ? guessed : undefined,
    rating: starsOf(s.rating),
  });
}

const READERS: { [K in Name]: (v: unknown) => Fields[K] } = {
  match: readMatch,
  shelf: readShelf,
  there: (v) => {
    const { status } = objectOf(v);
    return { status: isStatus(status) ? status : null };
  },
  todo: (v) => {
    const [shelf, user] = [readShelf(v), numberOf(objectOf(v).user)];
    return shelf && user !== undefined ? { ...shelf, user } : null;
  },
  asked: (v) => (isStatus(v) ? v : null),
  sent: (v) => {
    const { fraction } = objectOf(v);
    return typeof fraction === 'number' && fraction >= 0 && fraction <= 1 ? { fraction } : null;
  },
  sending: (v) => v !== false,
  details: readDetails,
};

/** Undefined where the field was never set. */
export function fieldOf<K extends Name>(link: Link | undefined, name: K): Fields[K] | undefined {
  const field = link && Object.hasOwn(link.fields, name) ? link.fields[name] : undefined;
  return field && READERS[name](field.value);
}
export const changedAt = (link: Link | undefined, name: Name): string | undefined => link?.fields[name]?.at;

/** Well before the last time a Date can hold: a broken clock must leave room for a later change. */
const LAST_MS = 8e15;

/** `null`: unreadable. `'newer'`: a newer Bard's, which must not be overwritten. */
export function parseLink(json: string): Link | 'newer' | null {
  let d: Record<string, unknown>;
  try {
    d = objectOf(JSON.parse(json));
  } catch {
    return null;
  }
  if (typeof d.schemaVersion === 'number' && d.schemaVersion > 1) return 'newer';
  if (d.schemaVersion !== 1 || typeof d.bookId !== 'string' || !d.bookId) return null;
  const fields = Object.entries(objectOf(d.fields)).flatMap(([name, raw]): Array<[string, Stamped]> => {
    const { at, value } = objectOf(raw);
    const ms = typeof at === 'string' ? Date.parse(at) : NaN;
    return ms <= LAST_MS && value !== undefined ? [[name, { at: new Date(ms).toISOString(), value }]] : [];
  });
  return record(d.bookId, fields);
}

/** The fields always in one order, so that equal records are equal text. */
const record = (bookId: string, fields: Array<[string, Stamped]>): Link => ({
  schemaVersion: 1,
  bookId,
  fields: Object.fromEntries(fields.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
});

/** A change counts as later than what it replaces, also with a slow clock. */
export function changeLink(link: Link | undefined, bookId: string, change: Partial<Fields>, now: Date): Link {
  const fields = new Map(Object.entries(link?.fields ?? {}));
  for (const [name, value] of Object.entries(change)) {
    if (value === undefined) continue;
    const old = fields.get(name);
    const ms = Math.min(old ? Math.max(now.getTime(), timeOf(old.at) + 1) : now.getTime(), LAST_MS);
    fields.set(name, { at: new Date(ms).toISOString(), value });
  }
  return record(bookId, [...fields]);
}

function beats(a: Stamped, b: Stamped): boolean {
  const [ta, tb] = [timeOf(a.at), timeOf(b.at)];
  return ta !== tb ? ta > tb : JSON.stringify(a.value) > JSON.stringify(b.value);
}

export function mergeLinks(a: Link, b: Link): Link {
  const fields = new Map(Object.entries(a.fields));
  for (const [name, theirs] of Object.entries(b.fields)) {
    const mine = fields.get(name);
    if (!mine || beats(theirs, mine)) fields.set(name, theirs);
  }
  return record(a.bookId, [...fields]);
}

