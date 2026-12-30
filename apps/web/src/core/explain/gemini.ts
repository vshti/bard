/**
 * Plan 8: asks Google's Gemini with the reader's own key. The key is in a header and nowhere else: no address, log or
 * error text has it. Limits as people saw them on the free tier in December 2026; Google publishes none.
 */
import { answerIn, askEach, AskError, BUSY_MS, CHECK_MS, dict, list, send, sleepFor, UNSAID_MS, type Asker, type Fate, type Json } from './asking';

export const GEMINI = 'https://generativelanguage.googleapis.com';
export const FLASH = 'gemini-3.8-flash';
export const FLASH_LITE = 'gemini-3.5-flash-lite';
export type GeminiModel = typeof FLASH | typeof FLASH_LITE;

/** Until when a model is used up. Outlives the page. */
export interface UsedUp {
  get(): Promise<Partial<Record<GeminiModel, number>>>;
  set(until: Partial<Record<GeminiModel, number>>): Promise<void>;
}

const ANSWER_MS = 90_000;

/** Google's words for "not this text". Anything else that ends an answer early may pass. */
const REFUSED = ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'];

/** The day of the limits ends at midnight in California. */
export function endOfDay(now: number): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(now);
  const of = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return now + (24 * 3600 - of('hour') * 3600 - of('minute') * 60 - of('second')) * 1000;
}

/** A schema as Google writes it: types in capitals, and the order of the answer said. */
export function inGoogleForm(schema: object): object {
  const { type, properties, items, required } = schema as { type: string; properties?: Record<string, object>; items?: object; required?: string[] };
  return {
    type: type.toUpperCase(),
    ...(properties ? { properties: Object.fromEntries(Object.entries(properties).map(([name, s]) => [name, inGoogleForm(s)])), required, propertyOrdering: Object.keys(properties) } : {}),
    ...(items ? { items: inGoogleForm(items) } : {}),
  };
}

export function createGemini({ fetchFn, key, usedUp, now, sleep = sleepFor }: {
  fetchFn: typeof fetch;
  /** Null: there is none. */
  key(): Promise<string | null>;
  usedUp: UsedUp;
  now(): number;
  sleep?(ms: number): Promise<void>;
}): Asker<GeminiModel> {
  const to = (path: string, withKey: string, body: object | null, limitMs: number): ReturnType<typeof send> => send(fetchFn, `${GEMINI}/v1beta/${path}`, { 'x-goog-api-key': withKey }, body, limitMs);

  /** What no other model would change. */
  function refuse(status: number, json: Json): void {
    const error = dict(json.error);
    const reasons = list(error.details).map((d) => d.reason);
    if (status === 401 || status === 403 || reasons.includes('API_KEY_INVALID')) throw new AskError('key');
    if (status === 400 && error.status === 'FAILED_PRECONDITION') throw new AskError('place');
  }

  function fateOf<T>(status: number, json: Json, read: (json: unknown) => T | null): Fate<T> {
    refuse(status, json);
    if (status === 429) {
      const details = list(dict(json.error).details);
      if (details.some((d) => list(d.violations).some((v) => /PerDay/i.test(String(v.quotaId))))) return { is: 'used-up' };
      const delay = details.map((d) => /^([\d.]+)s$/.exec(String(d.retryDelay))?.[1]).find(Boolean);
      return { is: 'wait', ms: delay ? Math.ceil(Number(delay) * 1000) : UNSAID_MS };
    }
    if (status >= 500) return { is: 'wait', ms: BUSY_MS };
    if (status !== 200) return { is: 'odd' };
    const [candidate] = list(json.candidates);
    if ([dict(json.promptFeedback).blockReason, candidate?.finishReason].some((r) => REFUSED.includes(String(r)))) return { is: 'blocked' };
    return answerIn(list(dict(candidate?.content).parts).map((p) => (p.thought ? '' : String(p.text ?? ''))).join(''), read);
  }

  return {
    async ask(question, onWait) {
      const mine = await key();
      if (!mine) throw new AskError('key');
      const used = { ...(await usedUp.get()) };
      const models = (question.isNotes ? [FLASH_LITE] as const : [FLASH, FLASH_LITE] as const).filter((m) => (used[m] ?? 0) <= now());
      return askEach(
        models,
        question,
        async (model, system) => {
          const { status, json } = await to(
            `models/${model}:generateContent`,
            mine,
            {
              systemInstruction: { parts: [{ text: system }] },
              contents: question.said.map(({ role, text }) => ({ role, parts: [{ text }] })),
              generationConfig: { responseMimeType: 'application/json', responseSchema: inGoogleForm(question.schema), thinkingConfig: { thinkingLevel: 'MEDIUM' } },
            },
            ANSWER_MS,
          );
          const fate = fateOf(status, json, question.read);
          if (fate.is === 'used-up') {
            used[model] = endOfDay(now());
            await usedUp.set(used).catch(() => {});
          }
          return fate;
        },
        sleep,
        onWait,
      );
    },

    async check(mine) {
      const { status, json } = await to(`models/${FLASH_LITE}`, mine, null, CHECK_MS);
      refuse(status, json);
      if (status !== 200) throw new AskError(status >= 500 || status === 429 ? 'busy' : 'odd');
    },
  };
}
