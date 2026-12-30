/**
 * Plan 8: what Bard keeps of a book's explanations: `explain/<bookId>.json` in Drive. Notes belong to a piece of the
 * text (`from-to`), and talks to a sentence.
 */
import type { Provider } from './asking';
import type { ClaudeModel } from './claude';
import type { GeminiModel } from './gemini';
import type { TextPlace } from '../reading/units';

export type Model = GeminiModel | ClaudeModel;

export interface Note {
  full: string;
  brief: string;
  /** Somebody wouldn't have this part. */
  isBlocked?: true;
  /** Who; nobody said: Gemini. */
  by?: Provider | 'both';
}
export interface Answer {
  text: string;
  how?: Array<{ where: string; text: string }>;
  matters?: string;
  /** Of a recap: who they have to know again. */
  people?: Array<{ name: string; text: string }>;
  open?: string;
}
export interface Turn {
  /** Null: the sentence itself, not a question about it. */
  question: string | null;
  /** Null: asked, and not answered yet. */
  answer: Answer | null;
  model?: Model;
  /** Made without notes on all of the story. */
  isThin?: true;
  /** When it was asked, which also tells turns apart. */
  at: string;
}
export interface Talk {
  /** '': a recap up to `place`, not a sentence. */
  sentence: string;
  place: TextPlace;
  turns: Turn[];
  changedAt: string;
}
export interface Explained {
  schemaVersion: 1;
  bookId: string;
  notes: Record<string, Note>;
  talks: Record<string, Talk>;
}

export const nothingExplained = (bookId: string): Explained => ({ schemaVersion: 1, bookId, notes: {}, talks: {} });

const isDict = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isAnswer = (x: unknown): x is Answer =>
  isDict(x) &&
  typeof x.text === 'string' &&
  (x.how === undefined || (Array.isArray(x.how) && x.how.every((h) => isDict(h) && typeof h.where === 'string' && typeof h.text === 'string'))) &&
  (x.people === undefined || (Array.isArray(x.people) && x.people.every((p) => isDict(p) && typeof p.name === 'string' && typeof p.text === 'string'))) &&
  [x.matters, x.open].every((t) => t === undefined || typeof t === 'string');
const isTurn = (x: unknown): x is Turn => isDict(x) && (x.question === null || typeof x.question === 'string') && (x.answer === null || isAnswer(x.answer)) && typeof x.at === 'string';
const isTalk = (x: unknown): x is Talk =>
  isDict(x) &&
  typeof x.sentence === 'string' &&
  typeof x.changedAt === 'string' &&
  isDict(x.place) &&
  typeof x.place.chapter === 'number' &&
  typeof x.place.unit === 'number' &&
  Array.isArray(x.turns) &&
  x.turns.every(isTurn);
const isNote = (x: unknown): x is Note => isDict(x) && typeof x.full === 'string' && typeof x.brief === 'string';

const only = <T>(x: unknown, is: (v: unknown) => v is T): Record<string, T> => Object.fromEntries(Object.entries(isDict(x) ? x : {}).filter((e): e is [string, T] => is(e[1])));

/** Null: nothing that can be read. */
export function parseExplained(text: string, bookId: string): Explained | 'newer' | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isDict(raw) || typeof raw.schemaVersion !== 'number') return null;
  if (raw.schemaVersion > 1) return 'newer';
  if (raw.bookId !== bookId) return null;
  return { schemaVersion: 1, bookId, notes: only(raw.notes, isNote), talks: only(raw.talks, isTalk) };
}

function mergeTalks(a: Talk, b: Talk): Talk {
  const [older, newer] = a.changedAt < b.changedAt || (a.changedAt === b.changedAt && JSON.stringify(a) < JSON.stringify(b)) ? [a, b] : [b, a];
  const turns = new Map<string, Turn>();
  for (const turn of [...older.turns, ...newer.turns]) {
    const key = `${turn.at} ${turn.question}`;
    if (turn.answer || !turns.get(key)?.answer) turns.set(key, turn);
  }
  // The sentence itself was explained on two devices: once is enough.
  const all = [...turns.values()].sort((x, y) => (x.question === null ? 0 : 1) - (y.question === null ? 0 : 1) || (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
  const firsts = all.filter((t) => t.question === null);
  const first = firsts.find((t) => t.answer) ?? firsts[0];
  return { ...newer, turns: [...(first ? [first] : []), ...all.filter((t) => t.question !== null)] };
}

/** Who wouldn't have this part. */
export const refusedBy = (note: Note): Provider | 'both' | null => (note.isBlocked ? (note.by ?? 'gemini') : null);
export const refusal = (by: Provider | 'both'): Note => ({ full: '', brief: '', isBlocked: true, by });

function mergeNotes(p: Note, q: Note): Note {
  const [a, b] = [refusedBy(p), refusedBy(q)];
  if (a && b) return a === b ? (JSON.stringify(p) > JSON.stringify(q) ? p : q) : refusal('both');
  return JSON.stringify(p) > JSON.stringify(q) ? p : q;
}

/** Whoever does it, it comes out the same. */
export function mergeExplained(a: Explained, b: Explained): Explained {
  const join = <T>(x: Record<string, T>, y: Record<string, T>, both: (p: T, q: T) => T): Record<string, T> =>
    Object.fromEntries([...new Set([...Object.keys(x), ...Object.keys(y)])].sort().map((k) => [k, x[k] && y[k] ? both(x[k], y[k]) : (x[k] ?? y[k])!]));
  return {
    schemaVersion: 1,
    bookId: a.bookId,
    notes: join(a.notes, b.notes, mergeNotes),
    talks: join(a.talks, b.talks, mergeTalks),
  };
}
