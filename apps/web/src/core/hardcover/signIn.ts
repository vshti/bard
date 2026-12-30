/**
 * Plan 5: signing in to hardcover.app. Bard shows a short code, the reader types it at Hardcover, and Bard asks until
 * that is done: the same everywhere, as an app has no address that Hardcover could send the reader back to.
 *
 * A refresh token counts once. Using one again takes the whole sign-in away, so one tab at a time renews it, and the
 * new one is stored before it is used. It stays on this device.
 */
import type { KeyValueStore } from '../../platform/types';
import { limited } from '../covers/ask';
import { numberOf, objectOf } from './catalog';
import { HardcoverError, type HardcoverAccess } from './client';

const HOST = 'https://api.hardcover.app/oauth2/';
const LINK_PAGE = 'https://hardcover.app/link';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
/** To read and change the reader's own books, and to look books up. */
const SCOPE = 'read:me:content read:library write:library read:catalog';
const ANSWER_MS = 35_000;
/** It lasts a week. Early, so that there is time when a renewal fails. */
const RENEW_BEFORE_MS = 24 * 60 * 60_000;
/** In the key-value store. It never leaves the device. */
export const SESSION_KEY = 'bard-hardcover-sign-in';

interface Session {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface SignInCode {
  code: string;
  /** Where it is typed, or is typed in already. */
  url: string;
}

export type SignInProblem = 'offline' | 'denied' | 'late' | 'refused';
export class SignInError extends Error {
  constructor(
    readonly why: SignInProblem,
    message: string = why,
  ) {
    super(message);
    this.name = 'SignInError';
  }
}

export interface HardcoverSignIn extends HardcoverAccess {
  isSignedIn(): Promise<boolean>;
  /** Resolves once the reader has let Bard in. Rejects with a `SignInError`, or when `signal` ends it. */
  signIn(onCode: (c: SignInCode) => void, signal: AbortSignal): Promise<void>;
  /** Forgets the sign-in here, and tells Hardcover if it can be reached, which isn't waited for. */
  signOut(): Promise<void>;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

/** It becomes a link. */
function pageOf(...urls: unknown[]): string {
  const ours = urls.find((u) => typeof u === 'string' && URL.canParse(u) && new URL(u).origin === 'https://hardcover.app');
  return typeof ours === 'string' ? ours : LINK_PAGE;
}

/** Other tabs of Bard share the sign-in. */
const alone = <T>(fn: () => Promise<T>): Promise<T> =>
  globalThis.navigator?.locks ? (navigator.locks.request(SESSION_KEY, fn) as Promise<T>) : fn();

export function createSignIn(deps: { clientId: string; local: KeyValueStore; fetchFn: typeof fetch; now?: () => number }): HardcoverSignIn {
  const { clientId, local, fetchFn } = deps;
  const now = deps.now ?? Date.now;
  let renewing: Promise<Session> | null = null;
  /** A renewal of this one brought no answer. It may have counted, so it isn't tried again before it must be. */
  let unsure = '';

  const post = (path: string, fields: Record<string, string>, signal?: AbortSignal): Promise<{ ok: boolean; answer: Record<string, unknown> }> =>
    limited(ANSWER_MS, signal, async (ends) => {
      const res = await fetchFn(HOST + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, ...fields }),
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        keepalive: path === 'revoke',
        signal: ends,
      });
      if (res.status >= 500) throw new Error(`Hardcover answered ${res.status}`);
      return { ok: res.ok, answer: objectOf(await res.json().catch(() => null)) };
    });

  const stored = async (): Promise<Session | null> => {
    const s = await local.get<Partial<Session>>(SESSION_KEY);
    return typeof s?.accessToken === 'string' && typeof s.refreshToken === 'string' && typeof s.expiresAt === 'number' ? (s as Session) : null;
  };

  const take = async (answer: Record<string, unknown>, before = ''): Promise<Session | null> => {
    if (typeof answer.access_token !== 'string') return null;
    const session: Session = {
      accessToken: answer.access_token,
      refreshToken: typeof answer.refresh_token === 'string' ? answer.refresh_token : before,
      expiresAt: now() + (numberOf(answer.expires_in) ?? 3600) * 1000,
    };
    await local.set(SESSION_KEY, session);
    return session;
  };

  const renew = (used: string): Promise<Session> =>
    (renewing ??= alone(async () => {
      const session = await stored();
      if (!session) throw new HardcoverError('signin');
      if (session.accessToken !== used) return session; // another tab was first
      const { ok, answer } = await post('token', { grant_type: 'refresh_token', refresh_token: session.refreshToken }).catch((e: unknown) => {
        throw new HardcoverError('offline', String(e));
      });
      const next = ok ? await take(answer, session.refreshToken) : null;
      if (next) return next;
      if (answer.error !== 'invalid_grant') throw new HardcoverError('offline', `Hardcover did not renew the sign-in: ${String(answer.error)}`);
      await local.del(SESSION_KEY);
      throw new HardcoverError('signin', 'Hardcover ended the sign-in');
    }).finally(() => (renewing = null)));

  return {
    isSignedIn: async () => (await stored()) !== null,

    async token() {
      const session = await stored();
      if (!session) throw new HardcoverError('signin');
      const left = session.expiresAt - now();
      if (left > RENEW_BEFORE_MS) return session.accessToken;
      // A page that leaves the screen may be stopped before the answer comes.
      const isLeaving = globalThis.document?.visibilityState === 'hidden';
      if (left > 0 && (isLeaving || unsure === session.accessToken)) return session.accessToken;
      try {
        return (await renew(session.accessToken)).accessToken;
      } catch (e) {
        if (!(e instanceof HardcoverError) || e.why !== 'offline') throw e;
        unsure = session.accessToken;
        if (session.expiresAt > now()) return session.accessToken;
        throw e;
      }
    },

    refused: (token) => renew(token).then(() => true),

    async signIn(onCode, signal) {
      const start = await post('device', { scope: SCOPE }, signal).catch((e: unknown) => {
        signal.throwIfAborted();
        throw new SignInError('offline', String(e));
      });
      const { device_code, user_code } = start.answer;
      if (!start.ok || typeof device_code !== 'string' || typeof user_code !== 'string') throw new SignInError('refused', String(start.answer.error));
      const endsAt = now() + (numberOf(start.answer.expires_in) ?? 900) * 1000;
      let every = (numberOf(start.answer.interval) ?? 5) * 1000;
      onCode({ code: user_code, url: pageOf(start.answer.verification_uri_complete, start.answer.verification_uri) });
      while (now() < endsAt) {
        await wait(every, signal);
        // Without an answer it is asked again: a phone may have no connection while the reader is at the other page.
        const said = await post('token', { grant_type: DEVICE_GRANT, device_code }, signal).catch(() => null);
        signal.throwIfAborted();
        if (!said || (!said.ok && typeof said.answer.error !== 'string')) continue;
        if (said.ok && (await take(said.answer))) return;
        const { error } = said.answer;
        if (error === 'slow_down') every += 5000;
        else if (error === 'access_denied') throw new SignInError('denied');
        else if (error === 'expired_token') break;
        else if (error !== 'authorization_pending') throw new SignInError('refused', String(error));
      }
      throw new SignInError('late');
    },

    async signOut() {
      const session = await alone(async () => {
        const s = await stored();
        await local.del(SESSION_KEY);
        return s;
      });
      if (session) void post('revoke', { token: session.refreshToken }).catch(() => {});
    },
  };
}
