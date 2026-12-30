/** Asking a site of others: without cookies, without telling which page asks, and never for ever. */

/** Runs with a signal that ends it after `ms`, or when `outer` does. */
export async function limited<T>(ms: number, outer: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  outer?.throwIfAborted();
  const own = new AbortController();
  const stop = (): void => own.abort();
  outer?.addEventListener('abort', stop);
  const timer = setTimeout(stop, ms);
  try {
    return await run(own.signal);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', stop);
  }
}

export const request = (signal: AbortSignal): RequestInit => ({ credentials: 'omit', referrerPolicy: 'no-referrer', signal });

const LONGEST_TEXT = 200;

/** On one line, and without the characters that turn the direction of what follows. */
export function textOf(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .slice(0, 10 * LONGEST_TEXT)
    .replace(/[\p{Cc}\s\u202a-\u202e\u2066-\u2069]+/gu, ' ')
    .trim()
    .slice(0, LONGEST_TEXT);
}
