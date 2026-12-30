/** Plan 5: asking Hardcover, and signing in to it. */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createAsk, HardcoverError, mayWorkLater } from '../../../src/core/hardcover/client';
import { createSignIn, SESSION_KEY } from '../../../src/core/hardcover/signIn';
import { FakeHardcover } from '../../../src/dev/fakeHardcover';
import { Kv } from '../../fakes/kv';

let site: FakeHardcover;
let local: Kv;
let time: number;
const now = (): number => time;
const make = () => {
  const signIn = createSignIn({ clientId: 'bard', local, fetchFn: site.fetch, now });
  return { signIn, ask: createAsk({ fetchFn: site.fetch, access: signIn, now }) };
};
const why = (p: Promise<unknown>): Promise<unknown> => p.then(() => 'fine', (e: { why: unknown }) => e.why);
const answer = (body: unknown, status = 200, headers = {}) => () => new Response(JSON.stringify(body), { status, headers });
const ME = 'query BardMe { me { id username } }';

async function connected() {
  site.grant();
  await local.set(SESSION_KEY, { accessToken: site.access, refreshToken: site.refresh, expiresAt: time + 7 * 86_400_000 });
  return make();
}

beforeEach(() => {
  site = new FakeHardcover();
  local = new Kv();
  time = 1_800_000_000_000;
});
afterEach(() => vi.useRealTimers());

describe('signing in', () => {
  test('shows a code and asks until the reader has let Bard in', async () => {
    vi.useFakeTimers();
    const { signIn } = make();
    site.pending = 2;
    const codes: unknown[] = [];
    const done = signIn.signIn((c) => codes.push(c), new AbortController().signal);
    await vi.advanceTimersByTimeAsync(4900);
    expect(codes).toEqual([{ code: 'DEMO-CODE', url: 'https://hardcover.app/link?c=DEMOCODE' }]);
    expect(site.asked).toEqual(['device']);
    await vi.advanceTimersByTimeAsync(10_200);
    await done;
    expect(site.asked).toEqual(['device', 'token', 'token', 'token']);
    expect(await signIn.isSignedIn()).toBe(true);
  });

  test('goes on without a connection, and stops when it is told to', async () => {
    vi.useFakeTimers();
    const { signIn } = make();
    const stop = new AbortController();
    const done = why(signIn.signIn(() => {}, stop.signal).catch(() => Promise.reject({ why: 'stopped' })));
    await vi.advanceTimersByTimeAsync(100);
    site.offline = true;
    await vi.advanceTimersByTimeAsync(20_000);
    stop.abort();
    expect(await done).toBe('stopped');
    expect(await signIn.isSignedIn()).toBe(false);
  });

  test.each([
    ['access_denied', 'denied'],
    ['expired_token', 'late'],
    ['invalid_client', 'refused'],
  ])('%s ends it', async (error, said) => {
    vi.useFakeTimers();
    const fetchFn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => (String(url).endsWith('token') ? answer({ error }, 400)() : site.fetch(url, init)));
    const signIn = createSignIn({ clientId: 'bard', local, fetchFn, now });
    const done = why(signIn.signIn(() => {}, new AbortController().signal));
    await vi.advanceTimersByTimeAsync(6000);
    expect(await done).toBe(said);
  });

  test('links to no other site', async () => {
    const fetchFn = async (): Promise<Response> => answer({ device_code: 'd', user_code: 'C', verification_uri: 'https://hardcover.app.evil.example/link' })();
    const stop = new AbortController();
    let url = '';
    const signIn = createSignIn({ clientId: 'bard', local, fetchFn, now });
    await signIn.signIn((c) => ((url = c.url), stop.abort()), stop.signal).catch(() => {});
    expect(url).toBe('https://hardcover.app/link');
  });

  test('signing out forgets the sign-in, also offline', async () => {
    const { signIn } = await connected();
    site.offline = true;
    await signIn.signOut();
    expect(local.map.size).toBe(0);
  });
});

describe('the sign-in is renewed', () => {
  test('once for all who ask, before it ends', async () => {
    const { ask, signIn } = await connected();
    const before = site.access;
    time += 7 * 86_400_000 - 60_000;
    await Promise.all([ask(ME), ask(ME), signIn.token()]);
    expect(site.access).not.toBe(before);
    expect(site.asked.filter((a) => a === 'token')).toHaveLength(1);
  });

  test('when Hardcover refuses it, and then the question is asked again', async () => {
    const { ask } = await connected();
    site.access = 'another';
    await expect(ask(ME)).resolves.toMatchObject({ me: [{ id: 7 }] });
  });

  test('with what another tab stored, not with a used one', async () => {
    const one = await connected();
    const other = make();
    const old = site.access;
    await one.signIn.refused(old);
    await other.signIn.refused(old);
    await expect(other.ask(ME)).resolves.toBeTruthy();
    expect(site.asked.filter((a) => a === 'token')).toHaveLength(1);
  });

  test('or is over: then nobody is signed in', async () => {
    const { ask, signIn } = await connected();
    site.access = 'gone';
    site.refresh = 'gone';
    expect(await why(ask(ME))).toBe('signin');
    expect(await signIn.isSignedIn()).toBe(false);
  });

  test('once only, when no answer came: it may have counted', async () => {
    const { ask, signIn } = await connected();
    time += 6.5 * 86_400_000;
    const lost = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith('token')) throw new TypeError('lost');
      return site.fetch(url, init);
    });
    const other = createSignIn({ clientId: 'bard', local, fetchFn: lost, now });
    expect(await other.token()).toBe(site.access);
    expect(await other.token()).toBe(site.access);
    expect(lost).toHaveBeenCalledTimes(1);
    await expect(ask(ME)).resolves.toBeTruthy();
    expect(await signIn.isSignedIn()).toBe(true);
  });

  test('without an answer it stays', async () => {
    const { ask, signIn } = await connected();
    time += 8 * 86_400_000;
    site.offline = true;
    expect(await why(ask(ME))).toBe('offline');
    expect(await signIn.isSignedIn()).toBe(true);
    expect(local.map.has(SESSION_KEY)).toBe(true);
  });
});

describe('what can go wrong', () => {
  test.each([
    [answer({ error: 'insufficient_scope' }, 403), 'scope'],
    [answer({ error: 'nope' }, 400), 'refused'],
    [answer({}, 502), 'offline'],
    [answer({ errors: [{ message: 'bad query', extensions: { code: 'validation-failed' } }] }), 'refused'],
    [answer({ errors: [{ message: 'database query error', extensions: { code: 'unexpected' } }] }), 'offline'],
    [answer({ data: { x: { error: 'not allowed' } } }), 'refused'],
    [answer('text'), 'offline'],
  ])('case %#', async (said, expected) => {
    const { ask } = await connected();
    site.answers.set('BardMe', said);
    expect(await why(ask(ME))).toBe(expected);
  });

  test('too many requests: nothing is asked for as long as it says', async () => {
    const { ask } = await connected();
    site.answers.set('BardMe', answer({}, 429, { 'Retry-After': '30' }));
    expect(await why(ask(ME))).toBe('busy');
    site.answers.clear();
    const asked = site.asked.length;
    time += 29_000;
    expect(await why(ask(ME))).toBe('busy');
    expect(site.asked).toHaveLength(asked);
    time += 2000;
    expect(await why(ask(ME))).toBe('fine');
  });

  test('only a refusal is final', () => {
    expect(mayWorkLater(new HardcoverError('refused'))).toBe(false);
    expect(mayWorkLater(new HardcoverError('busy'))).toBe(true);
    expect(mayWorkLater(new Error('disk'))).toBe(true);
  });
});
