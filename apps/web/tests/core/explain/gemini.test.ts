/** Plan 8: what Bard makes of Google's answers. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskError } from '../../../src/core/explain/asking';
import { createGemini, endOfDay, FLASH, FLASH_LITE, inGoogleForm, type GeminiModel } from '../../../src/core/explain/gemini';

const KEY = 'secret-key-1';
type Reply = () => Response;
const json = (body: unknown, status = 200): Reply => () => Response.json(body, { status });
const says = (text: string, more = {}): Reply => json({ candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text }] }, finishReason: 'STOP', ...more }] });
const good = says('{"a":"yes"}');
const perDay = json({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }, { retryDelay: '34.2s' }] } }, 429);
const perMinute = (delay?: string): Reply => json({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: delay ? [{ violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] }, { retryDelay: delay }] : undefined } }, 429);
const badKey = json({ error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }, 400);

let replies: Reply[];
let calls: Array<{ url: string; init: RequestInit }>;
let used: Partial<Record<GeminiModel, number>>;
let slept: number[];
let now: number;
let key: string | null;
const gemini = createGemini({
  fetchFn: (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return replies.shift()!();
  }) as typeof fetch,
  key: async () => key,
  usedUp: { get: async () => used, set: async (u) => void (used = u) },
  now: () => now,
  sleep: async (ms) => void slept.push(ms),
});
const ask = (isNotes = false, onWait = vi.fn()) =>
  gemini.ask({ isNotes, system: 'Rules', said: [{ role: 'user', text: 'Why?' }], schema: { type: 'object' }, read: (j) => ((j as { a?: string }).a ? (j as { a: string }).a : null) }, onWait);
const why = (p: Promise<unknown>): Promise<string> => p.then(() => 'answered', (e: AskError) => e.why);
const asked = (): string[] => calls.map((c) => /models\/([^:]+)/.exec(c.url)![1]!);

beforeEach(() => {
  calls = [];
  used = {};
  slept = [];
  key = KEY;
  now = Date.parse('2026-12-30T05:30:00Z');
});

it('asks the larger model, with the key in a header and nowhere else', async () => {
  replies = [good];
  expect(await ask()).toEqual({ answer: 'yes', model: FLASH });
  const { url, init } = calls[0]!;
  expect(url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${FLASH}:generateContent`);
  expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
  expect(url + String(init.body)).not.toContain(KEY);
  expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
  const body = JSON.parse(String(init.body));
  expect(body.systemInstruction.parts[0].text).toBe('Rules');
  expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'Why?' }] }]);
  expect(body.generationConfig.temperature).toBeUndefined();
});

describe('limits', () => {
  it('used up for the day: the smaller one, and the larger one is left alone until midnight in California', async () => {
    replies = [perDay, good, good, good];
    expect((await ask()).model).toBe(FLASH_LITE);
    expect(slept).toEqual([]);
    expect(used[FLASH]).toBe(Date.parse('2026-12-30T08:00:00Z'));
    await ask();
    now = Date.parse('2026-12-30T08:00:01Z');
    await ask();
    expect(asked()).toEqual([FLASH, FLASH_LITE, FLASH_LITE, FLASH]);
  });
  it('both used up', async () => {
    replies = [perDay, perDay];
    expect(await why(ask())).toBe('used-up');
    expect(await why(ask())).toBe('used-up');
    expect(calls).toHaveLength(2);
  });
  it('too many in a minute: waits as long as Google says, once', async () => {
    const onWait = vi.fn();
    replies = [perMinute('7s'), good];
    expect((await ask(undefined, onWait)).model).toBe(FLASH);
    expect(slept).toEqual([7000]);
    expect(onWait.mock.calls).toEqual([[true], [false]]);
    replies = [perMinute('7s'), perMinute('7s'), good];
    expect((await ask()).model).toBe(FLASH_LITE);
  });
  it('waits for no longer than is bearable', async () => {
    replies = [perMinute('50s'), good];
    expect((await ask()).model).toBe(FLASH_LITE);
    expect(slept).toEqual([]);
  });
  it('a refusal without details is no used up day', async () => {
    replies = [perMinute(), perMinute(), perMinute(), perMinute()];
    expect(await why(ask())).toBe('busy');
    expect(used).toEqual({});
  });
});

it('Google is overloaded, or a proxy answers: once more, then the other one', async () => {
  replies = [json({}, 503), () => new Response('<html>', { status: 502 }), good];
  expect((await ask()).model).toBe(FLASH_LITE);
  replies = [() => new Response('<html>'), says('{"a":"cut sho'), says('{}')];
  expect(await why(ask())).toBe('odd');
});

it.each([
  ['its answer is too much like the book', says('', { finishReason: 'RECITATION' })],
  ['the question is refused', json({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } })],
])('%s: asks the other one for plain words', async (_, blocked) => {
  replies = [blocked, good];
  expect((await ask()).model).toBe(FLASH_LITE);
  expect(String(calls[1]!.init.body)).toContain('Quote nothing');
  replies = [blocked, blocked];
  expect(await why(ask())).toBe('blocked');
});

it.each<[string, Reply, string]>([
  ['a wrong key', badKey, 'key'],
  ['a key that was taken back', json({ error: { status: 'PERMISSION_DENIED' } }, 403), 'key'],
  ['a country without Gemini', json({ error: { status: 'FAILED_PRECONDITION' } }, 400), 'place'],
  ['no connection', () => { throw new TypeError('Failed to fetch'); }, 'offline'],
])('%s ends it at once', async (_, reply, reason) => {
  replies = [reply];
  expect(await why(ask())).toBe(reason);
  expect(calls).toHaveLength(1);
});

it('without a key nothing is sent', async () => {
  key = null;
  expect(await why(ask())).toBe('key');
  expect(calls).toEqual([]);
});

it('notes are made by the smaller one alone', async () => {
  replies = [json({}, 500), json({}, 500)];
  expect(await why(ask(true))).toBe('busy');
  expect(asked()).toEqual([FLASH_LITE, FLASH_LITE]);
});

it('writes a schema as Google does', () => {
  const text = { type: 'string' };
  const closed = (properties: object) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  expect(inGoogleForm(closed({ b: { type: 'array', items: closed({ a: text }) }, a: text }))).toEqual({
    type: 'OBJECT',
    properties: { b: { type: 'ARRAY', items: { type: 'OBJECT', properties: { a: { type: 'STRING' } }, required: ['a'], propertyOrdering: ['a'] } }, a: { type: 'STRING' } },
    required: ['b', 'a'],
    propertyOrdering: ['b', 'a'],
  });
});

it('checks a key without using up a request', async () => {
  replies = [json({ name: 'models/x' }), badKey];
  await gemini.check('new');
  expect(calls[0]!.init.method).toBe('GET');
  expect(calls[0]!.url).not.toContain('new');
  expect(await why(gemini.check('new'))).toBe('key');
});

it('midnight in California', () => {
  expect(endOfDay(Date.parse('2026-07-01T06:59:59Z'))).toBe(Date.parse('2026-07-01T07:00:00Z'));
  expect(endOfDay(Date.parse('2026-07-01T07:00:00Z'))).toBe(Date.parse('2026-07-02T07:00:00Z'));
});
