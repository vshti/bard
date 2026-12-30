/**
 * Plan 8: asks Google's Gemini with the reader's own key. The key is in a header and nowhere else: no address, log or
 * error text has it. Limits as people saw them on the free tier in December 2026; Google publishes none.
 */
import { inTime } from '../drive/timeLimit';

export const GEMINI = 'https://generativelanguage.googleapis.com';
export const FLASH = 'gemini-3.8-flash';
export const FLASH_LITE = 'gemini-3.5-flash-lite';
export type Model = typeof FLASH | typeof FLASH_LITE;

/** `key`: Google doesn't take it. `used-up`: for today. `blocked`: Google gives no such answer. `place`: not where the reader is. */
export type GeminiWhy = 'key' | 'used-up' | 'blocked' | 'busy' | 'offline' | 'place' | 'odd';
export class GeminiError extends Error {
  constructor(readonly why: GeminiWhy) {
    super(`Gemini gave no answer: ${why}`);
    this.name = 'GeminiError';
  }
}

export interface Said {
  role: 'user' | 'model';
  text: string;
}
export interface Question<T> {
  /** In this order: the next one when one is used up or gives nothing. */
  models: readonly Model[];
  system: string;
  said: Said[];
  /** Of the JSON it answers with, in Google's own form. */
  schema: object;
  /** Null: this is no answer. */
  read(json: unknown): T | null;
  /** So long it waits when Google wants that, once per model. */
  patienceMs?: number;
}

/** Until when a model is used up. Outlives the page. */
export interface UsedUp {
  get(): Promise<Partial<Record<Model, number>>>;
  set(until: Partial<Record<Model, number>>): Promise<void>;
}

export interface Gemini {
  ask<T>(question: Question<T>, onWait?: (waits: boolean) => void): Promise<{ answer: T; model: Model }>;
  /** Whether Google takes this key: it costs none of the day's requests. Rejects with `GeminiError`. */
  check(key: string): Promise<void>;
}

const ANSWER_MS = 90_000;
const CHECK_MS = 20_000;
const PATIENCE_MS = 30_000;
const BUSY_MS = 2_000;
/** What it waits when Google doesn't say for how long. */
const UNSAID_MS = 20_000;
const PLAINLY = 'Write in your own words only. Quote nothing.';

/** Google's words for "not this text". Anything else that ends an answer early may pass. */
const REFUSED = ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'];

type Fate<T> = { is: 'answer'; answer: T } | { is: 'day' | 'blocked' | 'odd' } | { is: 'wait'; ms: number };
type Json = Record<string, unknown>;
const list = (x: unknown): Json[] => (Array.isArray(x) ? x.filter((i): i is Json => typeof i === 'object' && i !== null) : []);
const dict = (x: unknown): Json => (typeof x === 'object' && x !== null ? (x as Json) : {});

/** The day of the limits ends at midnight in California. */
export function endOfDay(now: number): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(now);
  const of = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return now + (24 * 3600 - of('hour') * 3600 - of('minute') * 60 - of('second')) * 1000;
}

export function createGemini({ fetchFn, key, usedUp, now, sleep = (ms) => new Promise((done) => setTimeout(done, ms)) }: {
  fetchFn: typeof fetch;
  /** Null: there is none. */
  key(): Promise<string | null>;
  usedUp: UsedUp;
  now(): number;
  sleep?(ms: number): Promise<void>;
}): Gemini {
  async function send(path: string, withKey: string, body: object | null, limitMs: number): Promise<{ status: number; json: Json }> {
    try {
      return await inTime(async (signal) => {
        const response = await fetchFn(`${GEMINI}/v1beta/${path}`, {
          method: body ? 'POST' : 'GET',
          headers: { 'x-goog-api-key': withKey, ...(body ? { 'content-type': 'application/json' } : {}) },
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
        return { status: response.status, json: dict(json) };
      }, limitMs);
    } catch {
      throw new GeminiError('offline');
    }
  }

  /** What no other model would change. */
  function refuse(status: number, json: Json): void {
    const error = dict(json.error);
    const reasons = list(error.details).map((d) => d.reason);
    if (status === 401 || status === 403 || reasons.includes('API_KEY_INVALID')) throw new GeminiError('key');
    if (status === 400 && error.status === 'FAILED_PRECONDITION') throw new GeminiError('place');
  }

  function fateOf<T>(status: number, json: Json, read: (json: unknown) => T | null): Fate<T> {
    refuse(status, json);
    if (status === 429) {
      const details = list(dict(json.error).details);
      if (details.some((d) => list(d.violations).some((v) => /PerDay/i.test(String(v.quotaId))))) return { is: 'day' };
      const delay = details.map((d) => /^([\d.]+)s$/.exec(String(d.retryDelay))?.[1]).find(Boolean);
      return { is: 'wait', ms: delay ? Math.ceil(Number(delay) * 1000) : UNSAID_MS };
    }
    if (status >= 500) return { is: 'wait', ms: BUSY_MS };
    if (status !== 200) return { is: 'odd' };
    const [candidate] = list(json.candidates);
    if ([dict(json.promptFeedback).blockReason, candidate?.finishReason].some((r) => REFUSED.includes(String(r)))) return { is: 'blocked' };
    const text = list(dict(candidate?.content).parts).map((p) => (p.thought ? '' : String(p.text ?? ''))).join('');
    try {
      const answer = read(JSON.parse(text.replace(/^\s*```(?:json)?|```\s*$/g, '')));
      return answer === null ? { is: 'odd' } : { is: 'answer', answer };
    } catch {
      return { is: 'odd' };
    }
  }

  return {
    async ask({ models, system, said, schema, read, patienceMs = PATIENCE_MS }, onWait) {
      const mine = await key();
      if (!mine) throw new GeminiError('key');
      const used = { ...(await usedUp.get()) };
      let why: GeminiWhy = 'used-up';
      let isPlain = false;
      for (const model of models) {
        if ((used[model] ?? 0) > now()) continue;
        for (let tries = 0; ; tries++) {
          const { status, json } = await send(
            `models/${model}:generateContent`,
            mine,
            {
              systemInstruction: { parts: [{ text: isPlain ? `${system}\n${PLAINLY}` : system }] },
              contents: said.map(({ role, text }) => ({ role, parts: [{ text }] })),
              generationConfig: { responseMimeType: 'application/json', responseSchema: schema, thinkingConfig: { thinkingLevel: 'MEDIUM' } },
            },
            ANSWER_MS,
          );
          const fate = fateOf(status, json, read);
          if (fate.is === 'answer') return { answer: fate.answer, model };
          if (fate.is === 'day') {
            used[model] = endOfDay(now());
            await usedUp.set(used).catch(() => {});
            why = 'used-up';
          } else if (fate.is === 'wait') {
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
      throw new GeminiError(why);
    },

    async check(mine) {
      const { status, json } = await send(`models/${FLASH_LITE}`, mine, null, CHECK_MS);
      refuse(status, json);
      if (status !== 200) throw new GeminiError(status >= 500 || status === 429 ? 'busy' : 'odd');
    },
  };
}
