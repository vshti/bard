/** Plan 5: asking hardcover.app. Everything it answers was written by anyone, so it is checked before it is used. */
import { limited } from '../covers/ask';

const URL_ = 'https://api.hardcover.app/v1/graphql';
/** Its own limit for an answer is 30 s. */
const ANSWER_MS = 35_000;
const BUSY_MS = 60_000;

/** `offline`: no answer. `signin`: the key or sign-in no longer counts. `busy`: too many requests. `scope`: the key lacks a permission. */
export type HardcoverProblem = 'offline' | 'signin' | 'busy' | 'scope' | 'refused';

export class HardcoverError extends Error {
  constructor(
    readonly why: HardcoverProblem,
    message: string = why,
    /** Hardcover did answer, so the next request may well work. */
    readonly answered = false,
  ) {
    super(message);
    this.name = 'HardcoverError';
  }
}

/** Whether the same request may work later. */
export const mayWorkLater = (e: unknown): boolean => !(e instanceof HardcoverError) || e.why !== 'refused';

/** How Bard gets in: with a key or a sign-in. */
export interface HardcoverAccess {
  /** Rejects with a `HardcoverError` when nobody is signed in. */
  token(): Promise<string>;
  /** Hardcover didn't take this one. True when `token` has another to try. */
  refused(token: string): Promise<boolean>;
}

export type Ask = <T>(query: string, variables?: Record<string, unknown>, signal?: AbortSignal) => Promise<T>;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

function problemOf(status: number, body: Json | null): HardcoverError {
  const text = [body?.error_description, body?.message, body?.error].find((t): t is string => typeof t === 'string') ?? `Hardcover answered ${status}`;
  if (status === 401) return new HardcoverError('signin', text);
  if (status === 403 && body?.error === 'insufficient_scope') return new HardcoverError('scope', text);
  if (status === 429) return new HardcoverError('busy', text);
  if (status === 408 || status >= 500) return new HardcoverError('offline', text, true);
  return new HardcoverError('refused', text);
}

/** Hasura's names for what will never be accepted. Without one it may be a fault of the moment. */
const FINAL = /validation|parse|permission|access-denied|constraint|not-exists|not-supported|bad-request/;

/** A mutation says in its own answer that it did nothing. */
function refusalIn(data: Json): string | null {
  for (const part of Object.values(data)) if (isObject(part) && typeof part.error === 'string' && part.error) return part.error;
  return null;
}

export function createAsk(deps: { fetchFn: typeof fetch; access: HardcoverAccess; now?: () => number }): Ask {
  const now = deps.now ?? Date.now;
  let quietUntil = 0;

  const once = async (token: string, body: string, signal: AbortSignal | undefined): Promise<unknown> => {
    const { status, headers, answer } = await limited(ANSWER_MS, signal, async (ends) => {
      const res = await deps.fetchFn(URL_, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: ends,
      });
      return { status: res.status, headers: res.headers, answer: (await res.json().catch(() => null)) as unknown };
    }).catch((e: unknown) => {
      signal?.throwIfAborted();
      throw new HardcoverError('offline', e instanceof Error ? e.message : String(e));
    });
    const json = isObject(answer) ? answer : null;
    if (status === 429) {
      const seconds = Number(headers.get('retry-after'));
      quietUntil = now() + (seconds > 0 ? seconds * 1000 : BUSY_MS);
    }
    if (status < 200 || status >= 300) throw problemOf(status, json);
    if (Array.isArray(json?.errors) && json.errors.length > 0) {
      const first: Json = isObject(json.errors[0]) ? json.errors[0] : {};
      const code = isObject(first.extensions) ? String(first.extensions.code) : '';
      throw new HardcoverError(FINAL.test(code) ? 'refused' : 'offline', typeof first.message === 'string' ? first.message : 'Hardcover answered with an error', true);
    }
    if (!isObject(json?.data)) throw new HardcoverError('offline', 'Hardcover answered without data', true);
    const refusal = refusalIn(json.data);
    if (refusal) throw new HardcoverError('refused', refusal);
    return json.data;
  };

  return async <T>(query: string, variables: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> => {
    if (now() < quietUntil) throw new HardcoverError('busy');
    const body = JSON.stringify({ query, variables });
    const token = await deps.access.token();
    try {
      return (await once(token, body, signal)) as T;
    } catch (e) {
      // A 401 did nothing there, so this is no second write.
      if (!(e instanceof HardcoverError) || e.why !== 'signin' || !(await deps.access.refused(token))) throw e;
      return (await once(await deps.access.token(), body, signal)) as T;
    }
  };
}
