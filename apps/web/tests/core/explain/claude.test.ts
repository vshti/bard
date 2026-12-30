/** Plan 8: what Bard makes of Claude's answers. */
import { beforeEach, expect, it, vi } from 'vitest';
import type { AskError } from '../../../src/core/explain/asking';
import { createClaude, HAIKU, OPUS } from '../../../src/core/explain/claude';
import { notesFor, questionFor } from '../../../src/core/explain/prompts';

const KEY = 'secret-key-1';
type Reply = () => Response;
const json = (body: unknown, status = 200, headers = {}): Reply => () => Response.json(body, { status, headers });
const error = (status: number, type: string, more = {}, headers = {}): Reply => json({ type: 'error', error: { type, message: 'x', ...more } }, status, headers);
const says = (text: string, stop_reason = 'end_turn'): Reply => json({ content: [{ type: 'thinking', thinking: '{' }, { type: 'text', text }], stop_reason });
const good = says('{"a":"yes"}');

let replies: Reply[];
let calls: Array<{ url: string; init: RequestInit }>;
let slept: number[];
let key: string | null;
const claude = createClaude({
  fetchFn: (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return replies.shift()!();
  }) as typeof fetch,
  key: async () => key,
  sleep: async (ms) => void slept.push(ms),
});
const said = [{ role: 'user' as const, text: 'Explain' }, { role: 'model' as const, text: 'So' }, { role: 'user' as const, text: 'Why?' }];
const ask = (isNotes = false, onWait = vi.fn()) => claude.ask({ isNotes, system: 'Rules', said, schema: { type: 'object' }, read: (j) => (j as { a?: string }).a ?? null }, onWait);
const why = (p: Promise<unknown>): Promise<string> => p.then(() => 'answered', (e: AskError) => e.why);
const body = (i: number) => JSON.parse(String(calls[i]!.init.body));
const asked = (): string[] => calls.map((_, i) => body(i).model);

beforeEach(() => {
  calls = [];
  slept = [];
  key = KEY;
});

it('asks the larger model, with the key in a header and nowhere else', async () => {
  replies = [good];
  expect(await ask()).toEqual({ answer: 'yes', model: OPUS });
  const { url, init } = calls[0]!;
  expect(url).toBe('https://api.anthropic.com/v1/messages');
  expect(init.headers).toMatchObject({ 'x-api-key': KEY, 'anthropic-dangerous-direct-browser-access': 'true' });
  expect(url + String(init.body)).not.toContain(KEY);
  expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
  expect(body(0)).toMatchObject({ system: 'Rules', output_config: { format: { type: 'json_schema', schema: { type: 'object' } } } });
  expect(body(0).messages).toEqual([{ role: 'user', content: 'Explain' }, { role: 'assistant', content: 'So' }, { role: 'user', content: 'Why?' }]);
  for (const refused of ['temperature', 'top_p', 'top_k', 'thinking']) expect(body(0)).not.toHaveProperty(refused);
});

it('the schemas of Bard are closed, as Claude wants them', () => {
  const look = (s: { type: string; properties?: object; items?: object; required?: string[]; additionalProperties?: boolean }): void => {
    expect(['string', 'integer', 'array', 'object']).toContain(s.type);
    if (s.type === 'object') expect([s.additionalProperties, s.required]).toEqual([false, Object.keys(s.properties!)]);
    for (const inner of [...Object.values(s.properties ?? {}), ...(s.items ? [s.items] : [])]) look(inner as never);
  };
  const material = { notes: [], scenes: [], before: '', sentence: 'x' };
  for (const { schema } of [questionFor(material, [], null), questionFor(material, [], 'Why?'), notesFor([{ where: 'One', text: 'x' }])]) look(schema as never);
});

it('notes are made by the small one alone', async () => {
  replies = [says('{}')];
  expect(await why(ask(true))).toBe('odd');
  expect(asked()).toEqual([HAIKU]);
});

it.each<[string, Reply]>([
  ['it refuses', says('', 'refusal')],
  ['its answer is cut short', says('{"a":"cut sho', 'max_tokens')],
  ['its answer has another form', says('{"a":"half"}', 'schema_enforcement_failed')],
  ['there is no such model any more', error(404, 'not_found_error')],
])('%s: the small one is asked', async (_, reply) => {
  replies = [reply, good];
  expect((await ask()).model).toBe(HAIKU);
});

it('after a refusal it asks for plain words, and then gives up', async () => {
  replies = [says('', 'refusal'), says('', 'refusal')];
  expect(await why(ask())).toBe('blocked');
  expect(body(1).system).toContain('Quote nothing');
});

it('too many at once, or overloaded: waits, once', async () => {
  const onWait = vi.fn();
  replies = [error(429, 'rate_limit_error', {}, { 'retry-after': '7' }), good];
  expect((await ask(false, onWait)).model).toBe(OPUS);
  expect(slept).toEqual([7000]);
  expect(onWait.mock.calls).toEqual([[true], [false]]);
  replies = [error(429, 'rate_limit_error', {}, { 'retry-after': '700' }), error(529, 'overloaded_error'), error(529, 'overloaded_error')];
  expect(await why(ask())).toBe('busy');
});

it.each<[string, Reply]>([
  ['no credit', error(402, 'billing_error')],
  ['a limit of their own', error(400, 'invalid_request_error')],
  ['the limit of the account', error(429, 'rate_limit_error', { details: { error_code: 'enforced_spend_limit_reached' } })],
])('%s: it says that it is about money, and doesn’t wait', async (_, reply) => {
  replies = [reply, reply];
  expect(await why(ask())).toBe('credit');
  expect(slept).toEqual([]);
});

it.each<[string, Reply, string]>([
  ['a wrong key', error(401, 'authentication_error'), 'key'],
  ['a key without the right', error(403, 'permission_error'), 'key'],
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

it('checks a key without a question, which would cost money', async () => {
  replies = [json({ id: OPUS }), error(401, 'authentication_error')];
  await claude.check('new');
  expect(calls[0]!.init.method).toBe('GET');
  expect(calls[0]!.url).not.toContain('new');
  expect(await why(claude.check('new'))).toBe('key');
});
