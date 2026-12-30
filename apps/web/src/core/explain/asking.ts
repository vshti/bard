/** Plan 8: what all who explain have in common: how they are asked, and why they may give no answer. */
import { inTime } from '../drive/timeLimit';

export type Provider = 'gemini' | 'claude';

/**
 * `key`: it isn't taken. `used-up`: for today. `credit`: there is no money left for it, or a limit is reached.
 * `blocked`: no answer to such a text. `place`: not where the reader is.
 */
export type AskWhy = 'key' | 'used-up' | 'credit' | 'blocked' | 'busy' | 'offline' | 'place' | 'odd';
/** Says nothing of the key or the question. */
export class AskError extends Error {
  constructor(readonly why: AskWhy) {
    super(`No answer: ${why}`);
    this.name = 'AskError';
  }
}

export interface Said {
  role: 'user' | 'model';
  text: string;
}
export interface Question<T> {
  /** Notes are many and simple: the small model makes them. */
  isNotes: boolean;
  system: string;
  said: Said[];
  /** Of the JSON it answers with: JSON Schema, every object closed and all of it required. */
  schema: object;
  /** Null: this is no answer. */
  read(json: unknown): T | null;
  /** So long it waits when it is told to, once per model. */
  patienceMs?: number;
}

export interface Asker<M extends string = string> {
  ask<T>(question: Question<T>, onWait?: (waits: boolean) => void): Promise<{ answer: T; model: M }>;
  /** Whether this key is taken. Costs nothing. Rejects with `AskError`. */
  check(key: string): Promise<void>;
}

export type Fate<T> = { is: 'answer'; answer: T } | { is: 'used-up' | 'credit' | 'blocked' | 'odd' } | { is: 'wait'; ms: number };
export type Json = Record<string, unknown>;
export const list = (x: unknown): Json[] => (Array.isArray(x) ? x.filter((i): i is Json => typeof i === 'object' && i !== null) : []);
export const dict = (x: unknown): Json => (typeof x === 'object' && x !== null ? (x as Json) : {});

export const CHECK_MS = 20_000;
/** Overloaded: that long until it is asked again. */
export const BUSY_MS = 2_000;
/** What it waits when nobody says for how long. */
export const UNSAID_MS = 20_000;
const PATIENCE_MS = 30_000;
const PLAINLY = 'Write in your own words only. Quote nothing.';

export const sleepFor = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** The key belongs in `headers` and nowhere else. */
export async function send(fetchFn: typeof fetch, url: string, headers: Record<string, string>, body: object | null, limitMs: number): Promise<{ status: number; json: Json; headers: Headers }> {
  try {
    return await inTime(async (signal) => {
      const response = await fetchFn(url, {
        method: body ? 'POST' : 'GET',
        headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal,
      });
      const text = await response.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = null; // a page of some proxy
      }
      return { status: response.status, json: dict(json), headers: response.headers };
    }, limitMs);
  } catch {
    throw new AskError('offline');
  }
}

export function answerIn<T>(text: string, read: (json: unknown) => T | null): Fate<T> {
  try {
    const answer = read(JSON.parse(text.replace(/^\s*```(?:json)?|```\s*$/g, '')));
    return answer === null ? { is: 'odd' } : { is: 'answer', answer };
  } catch {
    return { is: 'odd' };
  }
}

/** One model after another, until one answers. `once` rejects when no other would help. */
export async function askEach<T, M extends string>(
  models: readonly M[],
  { system, patienceMs = PATIENCE_MS }: Question<T>,
  once: (model: M, system: string) => Promise<Fate<T>>,
  sleep: (ms: number) => Promise<void>,
  onWait?: (waits: boolean) => void,
): Promise<{ answer: T; model: M }> {
  let why: AskWhy = 'used-up';
  let isPlain = false;
  for (const model of models) {
    for (let tries = 0; ; tries++) {
      const fate = await once(model, isPlain ? `${system}\n${PLAINLY}` : system);
      if (fate.is === 'answer') return { answer: fate.answer, model };
      if (fate.is === 'wait') {
        if (tries === 0 && fate.ms <= patienceMs) {
          onWait?.(true);
          await sleep(fate.ms);
          onWait?.(false);
          continue;
        }
        why = 'busy';
      } else {
        why = fate.is;
        if (fate.is === 'blocked') isPlain = true;
      }
      break;
    }
  }
  throw new AskError(why);
}
