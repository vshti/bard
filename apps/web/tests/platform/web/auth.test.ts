// @vitest-environment jsdom
/**
 * Task 10: web PKCE auth + token store.
 *
 * The token store runs against fake-indexeddb (real `idb` code path);
 * Node's webcrypto replaces jsdom's (jsdom has no `subtle`); the token
 * endpoint is a fake fetch returning plain response-shaped objects.
 */
import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthExpiredError } from '../../../src/core/drive/driveClient';
import { TokenStore } from '../../../src/platform/web/tokenStore';
import { createPkcePair, getValidAccessToken, WebPkceAuth } from '../../../src/platform/web/auth';

const CREDS = { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'sec' };
const REDIRECT = 'https://owner.github.io/bard/';

function fakeResponse(status: number, body: Record<string, unknown>): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const noFetch = vi.fn() as unknown as typeof fetch;

beforeAll(() => {
  // jsdom's crypto has no subtle; Node's webcrypto has both halves.
  vi.stubGlobal('crypto', webcrypto);
});

beforeEach(async () => {
  sessionStorage.clear();
  await new TokenStore().clear();
});

describe('createPkcePair', () => {
  it('generates a 43–128 char unreserved verifier and the SHA-256 challenge', async () => {
    const { verifier, challenge } = await createPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9\-._~]{43,128}$/);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    expect(challenge).toBe(base64url(new Uint8Array(digest)));
  });

  it('matches the RFC 7636 Appendix B vector when the verifier is injected', async () => {
    const { challenge } = await createPkcePair('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');
    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});

describe('WebPkceAuth.signIn', () => {
  it('redirects with both scopes, offline access and the challenge', async () => {
    const store = new TokenStore();
    await store.setCredentials(CREDS);
    const navigated: string[] = [];
    const auth = new WebPkceAuth(store, REDIRECT, noFetch, (u) => navigated.push(u));

    await auth.signIn();

    expect(navigated).toHaveLength(1);
    const url = new URL(navigated[0]);
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    const p = url.searchParams;
    // Drive scopes must be full URIs (finding #2); short forms get invalid_scope.
    expect(p.get('scope')).toBe(
      'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.appdata',
    );
    expect(p.get('access_type')).toBe('offline');
    expect(p.get('prompt')).toBe('consent');
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('code_challenge')).toMatch(/^[A-Za-z0-9\-_]+$/);
    expect(p.get('client_id')).toBe(CREDS.clientId);
    expect(p.get('redirect_uri')).toBe(REDIRECT);
    expect(p.get('state')).toBeTruthy();
    // The verifier and state survive the redirect in sessionStorage.
    expect(sessionStorage.getItem('earmark-pkce-verifier')).toBeTruthy();
    expect(sessionStorage.getItem('earmark-oauth-state')).toBe(p.get('state'));
  });
});

describe('WebPkceAuth.completeSignIn', () => {
  it('rejects a mismatched state before touching the token endpoint', async () => {
    const store = new TokenStore();
    await store.setCredentials(CREDS);
    sessionStorage.setItem('earmark-oauth-state', 'expected-state');
    sessionStorage.setItem('earmark-pkce-verifier', 'verifier-value');
    const fetchFn = vi.fn() as unknown as typeof fetch;
    const auth = new WebPkceAuth(store, REDIRECT, fetchFn, () => {});

    await expect(auth.completeSignIn(`${REDIRECT}?code=abc&state=WRONG`)).rejects.toThrow(/state mismatch/i);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('exchanges the code with client_secret and stores the tokens', async () => {
    const store = new TokenStore();
    await store.setCredentials(CREDS);
    sessionStorage.setItem('earmark-oauth-state', 'expected-state');
    sessionStorage.setItem('earmark-pkce-verifier', 'verifier-value');
    const exchange = vi.fn(async () =>
      fakeResponse(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1' }),
    );
    const fetchFn = exchange as unknown as typeof fetch;
    const auth = new WebPkceAuth(store, REDIRECT, fetchFn, () => {});

    await auth.completeSignIn(`${REDIRECT}?code=the-code&state=expected-state`);

    expect(exchange).toHaveBeenCalledTimes(1);
    const [url, init] = exchange.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://oauth2.googleapis.com/token');
    const body = new URLSearchParams(init.body as string);
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('the-code');
    expect(body.get('client_id')).toBe(CREDS.clientId);
    expect(body.get('client_secret')).toBe(CREDS.clientSecret);
    expect(body.get('redirect_uri')).toBe(REDIRECT);
    expect(body.get('code_verifier')).toBe('verifier-value');

    const tokens = await store.getTokens();
    expect(tokens?.accessToken).toBe('at-1');
    expect(tokens?.refreshToken).toBe('rt-1');
    expect(tokens!.expiresAt).toBeGreaterThan(Date.now());
    expect(auth.state()).toBe('signed-in');
    // The one-time PKCE material is consumed.
    expect(sessionStorage.getItem('earmark-oauth-state')).toBeNull();
    expect(sessionStorage.getItem('earmark-pkce-verifier')).toBeNull();
  });
});

describe('getValidAccessToken', () => {
  it('returns the cached token when more than 120 s remain', async () => {
    const store = new TokenStore();
    await store.setCredentials(CREDS);
    await store.setTokens({ accessToken: 'cached', expiresAt: Date.now() + 3600_000, refreshToken: 'rt' });
    const fetchFn = vi.fn() as unknown as typeof fetch;

    expect(await getValidAccessToken(store, fetchFn)).toBe('cached');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refreshes when near expiry and stores the new expiry', async () => {
    const store = new TokenStore();
    await store.setCredentials(CREDS);
    const now = Date.now();
    await store.setTokens({ accessToken: 'old', expiresAt: now + 60_000, refreshToken: 'rt' });
    const refresh = vi.fn(async () => fakeResponse(200, { access_token: 'new', expires_in: 3600 }));
    const fetchFn = refresh as unknown as typeof fetch;

    expect(await getValidAccessToken(store, fetchFn)).toBe('new');
    const [, init] = refresh.mock.calls[0] as unknown as [string, RequestInit];
    const body = new URLSearchParams(init.body as string);
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('rt');
    expect(body.get('client_secret')).toBe(CREDS.clientSecret);
    const tokens = await store.getTokens();
    expect(tokens?.accessToken).toBe('new');
    expect(tokens?.refreshToken).toBe('rt'); // kept: Google only issues one on authorize
    expect(tokens!.expiresAt).toBeGreaterThanOrEqual(now + 3600_000);
  });

  it('throws AuthExpiredError on invalid_grant, flags the store expired, keeps credentials', async () => {
    const store = new TokenStore();
    await store.setCredentials(CREDS);
    await store.setTokens({ accessToken: 'old', expiresAt: Date.now() - 1000, refreshToken: 'rt' });
    const fetchFn = vi.fn(async () => fakeResponse(400, { error: 'invalid_grant' })) as unknown as typeof fetch;
    const auth = new WebPkceAuth(store, REDIRECT, fetchFn, () => {});

    await expect(auth.getToken()).rejects.toBeInstanceOf(AuthExpiredError);
    expect(await store.isExpired()).toBe(true);
    expect(await store.getCredentials()).toEqual(CREDS);
    expect(auth.state()).toBe('expired');
  });

  it('getToken(true) forces a refresh even when the token is fresh', async () => {
    const store = new TokenStore();
    await store.setCredentials(CREDS);
    await store.setTokens({ accessToken: 'fresh', expiresAt: Date.now() + 3600_000, refreshToken: 'rt' });
    const fetchFn = vi.fn(async () =>
      fakeResponse(200, { access_token: 'forced', expires_in: 3600 }),
    ) as unknown as typeof fetch;

    expect(await getValidAccessToken(store, fetchFn, true)).toBe('forced');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('gives up a refresh that never settles, and stays signed in', async () => {
    const store = new TokenStore();
    await store.setCredentials(CREDS);
    await store.setTokens({ accessToken: 'old', expiresAt: 0, refreshToken: 'rt' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const fetchFn = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
      const got = getValidAccessToken(store, fetchFn).catch((e: unknown) => e);
      await vi.waitFor(() => expect(fetchFn).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(61_000);
      expect(await Promise.race([got, new Promise((r) => setImmediate(r, 'waits'))])).toBeInstanceOf(TypeError);
    } finally {
      vi.useRealTimers();
    }
    expect(await store.isExpired()).toBe(false);
  });

  it('throws AuthExpiredError when no credentials are configured', async () => {
    const store = new TokenStore();
    await expect(getValidAccessToken(store, noFetch)).rejects.toBeInstanceOf(AuthExpiredError);
  });
});

describe('WebPkceAuth state machine', () => {
  it('derives no-credentials → signed-out → signed-in and back on signOut', async () => {
    const store = new TokenStore();
    const auth = new WebPkceAuth(store, REDIRECT, noFetch, () => {});
    expect(auth.state()).toBe('no-credentials');

    const seen: string[] = [];
    const unsubscribe = auth.subscribe((s) => seen.push(s));
    await auth.setCredentials(CREDS);
    expect(auth.state()).toBe('signed-out');

    await store.setTokens({ accessToken: 'at', expiresAt: Date.now() + 3600_000, refreshToken: 'rt' });
    await auth.reload();
    expect(auth.state()).toBe('signed-in');

    await auth.signOut();
    expect(auth.state()).toBe('signed-out');
    expect(await store.getCredentials()).toEqual(CREDS); // sign-out keeps credentials
    expect(await store.getTokens()).toBeUndefined();

    unsubscribe();
    expect(seen).toEqual(['signed-out', 'signed-in', 'signed-out']);
  });
});
describe('WebPkceAuth with a browser-like fetch', () => {
  // Native window.fetch throws "Illegal invocation" when called as a method of
  // another object (`this.fetchFn(...)`). This fake does the same.
  function strictFetch(this: unknown): Promise<Response> {
    if (this !== undefined && this !== globalThis) {
      return Promise.reject(new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation"));
    }
    return Promise.resolve(fakeResponse(200, { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1' }));
  }

  it('completes sign-in without calling fetch with a foreign `this`', async () => {
    const store = new TokenStore();
    await store.setCredentials(CREDS);
    sessionStorage.setItem('earmark-oauth-state', 'expected-state');
    sessionStorage.setItem('earmark-pkce-verifier', 'verifier-value');
    const auth = new WebPkceAuth(store, REDIRECT, strictFetch as unknown as typeof fetch, () => {});

    await auth.completeSignIn(`${REDIRECT}?code=abc&state=expected-state`);
    expect(auth.state()).toBe('signed-in');
  });
});

describe('WebPkceAuth.clientIdSuffix (plan 1.2 Task 13, M9)', () => {
  it('gives the last four characters of the stored Client ID, or null', async () => {
    const store = new TokenStore();
    await store.clear();
    const auth = new WebPkceAuth(store, REDIRECT, noFetch, () => {});
    expect(await auth.clientIdSuffix()).toBeNull();
    await store.setCredentials(CREDS);
    expect(await auth.clientIdSuffix()).toBe(CREDS.clientId.slice(-4));
  });
});

describe('adding books', () => {
  const FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const signInAdding = async (scope?: string) => {
    const store = new TokenStore();
    await store.setCredentials(CREDS);
    const navigated: string[] = [];
    const answer = { access_token: 'at-1', expires_in: 3600, refresh_token: 'rt-1', ...(scope && { scope }) };
    const auth = new WebPkceAuth(store, REDIRECT, (async () => fakeResponse(200, answer)) as unknown as typeof fetch, (u) => navigated.push(u));
    await auth.signIn({ add: true });
    const asked = new URL(navigated[0]!).searchParams;
    await auth.completeSignIn(`${REDIRECT}?code=c&state=${asked.get('state')}`);
    return { auth, navigated, asked: asked.get('scope')! };
  };

  it('asks for one permission more, and every later sign-in keeps it', async () => {
    const { auth, navigated, asked } = await signInAdding();
    expect(asked.split(' ')).toHaveLength(3);
    expect(asked).toContain(FILE_SCOPE);
    expect(await auth.mayAdd()).toBe(true);
    await auth.getToken(true);
    expect(await auth.mayAdd()).toBe(true);
    await auth.signIn();
    expect(navigated[1]).toContain(encodeURIComponent(FILE_SCOPE));
  });

  it("knows when its box wasn't ticked", async () => {
    const { auth } = await signInAdding('https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.appdata');
    expect([auth.state(), await auth.mayAdd()]).toEqual(['signed-in', false]);
  });
});
