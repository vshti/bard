/**
 * Web PKCE auth (plan Task 10 + Addendum A9).
 *
 * `getValidAccessToken` is DOM-free (IndexedDB via `TokenStore` only) so the
 * service worker can import it and refresh tokens itself. `WebPkceAuth` adds
 * the browser-side flow: redirect out with a PKCE challenge, exchange the
 * code with `client_secret`, and keep `state()` derived from the store —
 * re-reading on `visibilitychange` and on the `AUTH_CHANNEL` BroadcastChannel
 * messages (A9).
 */
import { AuthExpiredError } from '../../core/drive/driveClient';
import { inTime } from '../../core/drive/timeLimit';
import { joinKey } from '../keyText';
import type { Auth, AuthState, Credentials } from '../../platform/types';
import { TokenStore, type StoredTokens } from './tokenStore';

import { OAUTH_STATE_KEY, PKCE_VERIFIER_KEY } from './storageKeys';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
/**
 * Global Constraints: exactly these two scopes (and `ADD_SCOPE` once books are added), as full URIs — Google accepts
 * short forms only for `openid`/`email`/`profile` and rejects everything else
 * with `invalid_scope` (plan 1.1 Task 1, finding #2).
 */
const SCOPES =
  'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.appdata';
/** Bard may make new files, and change or delete those it made. Nothing else of Drive opens by it. */
export const ADD_SCOPE = 'https://www.googleapis.com/auth/drive.file';
/** Refresh when fewer than 120 s remain (plan). */
const REFRESH_MARGIN_MS = 120_000;
const VERIFIER_SESSION_KEY = PKCE_VERIFIER_KEY;
const STATE_SESSION_KEY = OAUTH_STATE_KEY;
const ADD_SESSION_KEY = `${OAUTH_STATE_KEY}-add`;
/** RFC 7636 unreserved characters. */
const UNRESERVED = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

export function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function createPkcePair(verifier?: string): Promise<{ verifier: string; challenge: string }> {
  const v = verifier ?? randomVerifier(64);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v));
  return { verifier: v, challenge: base64url(new Uint8Array(digest)) };
}

function randomVerifier(length: number): string {
  const bytes = new Uint8Array(length * 2);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) {
    if (b < 198) {
      // 66 * 3 — rejection sampling keeps the alphabet unbiased.
      out += UNRESERVED[b % UNRESERVED.length];
      if (out.length === length) break;
    }
  }
  if (out.length < length) throw new Error('failed to generate a PKCE verifier');
  return out;
}

export class WebPkceAuth implements Auth {
  private current: AuthState = 'no-credentials';
  private readonly fetchFn: typeof fetch;
  private readonly listeners = new Set<(s: AuthState) => void>();
  private readonly channel: BroadcastChannel | null;
  private readonly onVisibility = (): void => {
    if (document.visibilityState === 'visible') void this.reload();
  };

  constructor(
    private readonly store: TokenStore,
    private readonly redirectUri: string,
    fetchImpl: typeof fetch = fetch,
    private readonly navigate: (url: string) => void = (url) => location.assign(url),
  ) {
    // Wrapped so fetch is never called as a method of this object: native
    // window.fetch throws "Illegal invocation" when `this` isn't the window.
    this.fetchFn = (input, init) => fetchImpl(input, init);
    void this.reload();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibility);
    }
    this.channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(store.channelName) : null;
    if (this.channel) this.channel.onmessage = () => void this.reload();
  }

  state(): AuthState {
    return this.current;
  }

  subscribe(fn: (s: AuthState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Re-derive `state()` from the store and notify on change (public for tests and the SW hand-off). */
  async reload(): Promise<void> {
    const next = await this.derive();
    if (next !== this.current) {
      this.current = next;
      for (const fn of this.listeners) fn(next);
    }
  }

  private async derive(): Promise<AuthState> {
    const expired = await this.store.isExpired();
    if (expired) return 'expired';
    const tokens = await this.store.getTokens();
    if (tokens?.accessToken) return 'signed-in';
    const creds = await this.store.getCredentials();
    if (creds) return 'signed-out';
    return 'no-credentials';
  }

  async setCredentials(c: Credentials): Promise<void> {
    await this.store.setCredentials(c);
    await this.reload();
  }

  async keyText(): Promise<string | null> {
    const key = await this.store.getCredentials();
    return joinKey(key ? { id: key.clientId, secret: key.clientSecret } : null);
  }

  async mayAdd(): Promise<boolean> {
    return (await this.store.getTokens())?.mayAdd === true;
  }

  async signIn({ add }: { add?: boolean } = {}): Promise<void> {
    const creds = await this.store.getCredentials();
    if (!creds) throw new Error('set credentials before signing in');
    const adds = add || (await this.mayAdd());
    const { verifier, challenge } = await createPkcePair();
    const state = base64url(crypto.getRandomValues(new Uint8Array(24)));
    // The verifier and state must survive the redirect (plan).
    sessionStorage.setItem(VERIFIER_SESSION_KEY, verifier);
    sessionStorage.setItem(STATE_SESSION_KEY, state);
    if (adds) sessionStorage.setItem(ADD_SESSION_KEY, '1');
    else sessionStorage.removeItem(ADD_SESSION_KEY);
    const params = new URLSearchParams({
      client_id: creds.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: adds ? `${SCOPES} ${ADD_SCOPE}` : SCOPES,
      access_type: 'offline',
      prompt: 'consent',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
    });
    this.navigate(`${AUTH_URL}?${params.toString()}`);
  }

  async completeSignIn(url: string): Promise<void> {
    const parsed = new URL(url);
    const error = parsed.searchParams.get('error');
    if (error) throw new Error(`sign-in failed: ${error}`);
    const code = parsed.searchParams.get('code');
    if (!code) throw new Error('sign-in callback has no code');
    const returnedState = parsed.searchParams.get('state');
    const expected = sessionStorage.getItem(STATE_SESSION_KEY);
    const verifier = sessionStorage.getItem(VERIFIER_SESSION_KEY);
    if (!expected || !verifier) throw new Error('sign-in was not started in this tab');
    if (returnedState !== expected) throw new Error('state mismatch — possible CSRF, refusing the code');
    const creds = await this.store.getCredentials();
    if (!creds) throw new Error('no credentials stored');

    const res = await this.fetchFn(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        redirect_uri: this.redirectUri,
        code_verifier: verifier,
      }),
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok || typeof data.access_token !== 'string') {
      throw new Error(`token exchange failed (${res.status}): ${String(data.error ?? 'unknown')}`);
    }
    const asked = sessionStorage.getItem(ADD_SESSION_KEY) !== null;
    await this.store.setTokens({
      accessToken: data.access_token,
      expiresAt: Date.now() + Number(data.expires_in ?? 3600) * 1000,
      refreshToken: String(data.refresh_token ?? ''),
      // Each permission has a box of its own on Google's page. Without `scope`, all were given.
      ...(asked && (typeof data.scope !== 'string' || data.scope.split(' ').includes(ADD_SCOPE)) && { mayAdd: true }),
    });
    await this.store.setExpired(false);
    sessionStorage.removeItem(VERIFIER_SESSION_KEY);
    sessionStorage.removeItem(STATE_SESSION_KEY);
    sessionStorage.removeItem(ADD_SESSION_KEY);
    await this.reload();
  }

  async clientIdSuffix(): Promise<string | null> {
    const creds = await this.store.getCredentials();
    return creds?.clientId ? creds.clientId.slice(-4) : null;
  }

  async signOut(): Promise<void> {
    // Sign-out keeps the credentials (state becomes `signed-out`, not
    // `no-credentials`); only `TokenStore.clear` resets the client pair.
    const creds = await this.store.getCredentials();
    await this.store.clear();
    if (creds) await this.store.setCredentials(creds);
    await this.reload();
  }

  async getToken(forceRefresh = false): Promise<string> {
    try {
      return await getValidAccessToken(this.store, this.fetchFn, forceRefresh);
    } finally {
      // Whatever happened — cached, refreshed or `invalid_grant` — the state
      // derivation may have changed (the expired flag especially).
      await this.reload();
    }
  }
}

/**
 * DOM-free token access shared by `WebPkceAuth` and the service worker
 * (Task 11). Refreshes when fewer than 120 s remain or when `force` is set;
 * on `invalid_grant` it flags the store expired (A9) and throws
 * `AuthExpiredError` — credentials and local data stay intact.
 */
export async function getValidAccessToken(
  store: TokenStore,
  fetchFn: typeof fetch = fetch,
  force = false,
): Promise<string> {
  const creds = await store.getCredentials();
  if (!creds) throw new AuthExpiredError('no Google credentials configured');
  const tokens = await store.getTokens();
  if (!force && tokens && tokens.expiresAt - Date.now() > REFRESH_MARGIN_MS) {
    return tokens.accessToken;
  }
  if (!tokens?.refreshToken) throw new AuthExpiredError('no refresh token — sign in again');

  const { refreshToken } = tokens;
  const { res, data } = await inTime(async (signal) => {
    const res = await fetchFn(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: refreshToken,
      }),
      signal,
    });
    return { res, data: (await res.json()) as Record<string, unknown> };
  });
  if (!res.ok) {
    if (data.error === 'invalid_grant') {
      await store.setExpired(true);
      throw new AuthExpiredError('refresh token rejected (invalid_grant) — sign in again');
    }
    throw new Error(`token refresh failed (${res.status}): ${String(data.error ?? 'unknown')}`);
  }
  if (typeof data.access_token !== 'string') throw new Error('token response has no access_token');

  const next: StoredTokens = {
    accessToken: data.access_token,
    expiresAt: Date.now() + Number(data.expires_in ?? 3600) * 1000,
    // Google only issues a refresh token on authorize, not on refresh.
    refreshToken: tokens.refreshToken,
    ...(tokens.mayAdd && { mayAdd: true }),
  };
  await store.setTokens(next);
  await store.setExpired(false);
  return next.accessToken;
}