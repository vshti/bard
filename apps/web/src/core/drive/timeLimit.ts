/** Requests that something else waits for are given up after this. */
const LIMIT_MS = 60_000;

/**
 * Runs a request, its body included, for a minute at most unless told: one that never settles would hold up all that waits for it
 * until Bard is started again. Rejects with what `fetch` gives without a connection, as that is treated as "try later"
 * everywhere. Not for writes, which could still arrive, nor for parts of a book, which may be large.
 */
export function inTime<T>(work: (signal: AbortSignal) => Promise<T>, limitMs = LIMIT_MS): Promise<T> {
  const giveUp = new AbortController();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new TypeError('Network request failed: no answer in time'));
      giveUp.abort();
    }, limitMs);
    work(giveUp.signal).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
