/**
 * What a start does behind the page (covers, entries, looks) would hold up the page and the sound of a book that is
 * tapped meanwhile. So it waits until the book has opened, and for the first seconds of its sound.
 */
const AFTER_MS = 3_000;
/** An opening can wait for Drive for long. */
const MOST_MS = 10_000;

export function createOpenings() {
  let last = 0;
  let until = 0;
  let stopped = false;
  return {
    async during<T>(open: () => Promise<T>): Promise<T> {
      const mine = ++last;
      until = performance.now() + MOST_MS;
      try {
        return await open();
      } finally {
        if (mine === last) until = Math.min(until, performance.now() + AFTER_MS);
      }
    },
    /** Resolves when no book is being opened. */
    async over(): Promise<void> {
      for (let left; !stopped && (left = until - performance.now()) > 0; ) await new Promise((resolve) => setTimeout(resolve, Math.min(left, 250)));
      if (stopped) await new Promise(() => {});
    },
    /** Bard is taken down: what waits never starts. */
    stop: () => void (stopped = true),
  };
}
