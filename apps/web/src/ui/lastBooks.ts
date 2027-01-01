/** The listener's last three books, for the menu of Bard's icon on Android. */
import { derived, get, type Readable } from 'svelte/store';
import type { Book } from '../core/types';
import type { ProgressRecord } from '../core/sync/records';
import { coverUrls, countedProgress, shownLibrary, type AppContext } from './stores/app';

const MOST = 3;
/** Covers and places come one after the other: they go in one piece. */
const WAIT_MS = 1_500;

/** Begun and not finished, the last one first. */
export function lastBooks(books: Record<string, Book>, progress: Record<string, ProgressRecord>): Book[] {
  const usedAt = (b: Book): string => progress[b.id]?.updatedAt ?? '';
  return Object.values(books)
    .filter((b) => !progress[b.id]?.finished && (progress[b.id]?.bookPositionMs ?? 0) > 0)
    .sort((a, b) => (usedAt(a) < usedAt(b) ? 1 : usedAt(a) > usedAt(b) ? -1 : 0))
    .slice(0, MOST);
}

/** Sends them whenever they, their names or their covers change, until the way back is called. */
export function installLastBooks(ctx: AppContext): () => void {
  const put = ctx.putLastBooks;
  if (!put) return () => {};
  const now: Readable<Array<{ bookId: string; title: string; cover: string | null }> | null> = derived([shownLibrary, countedProgress, coverUrls], ([$library, $progress, $covers]) =>
    // Not before the library is there: what the phone has is from the last time.
    Object.keys($library.books).length === 0 ? null : lastBooks($library.books, $progress).map((b) => ({ bookId: b.id, title: b.title, cover: $covers[b.id] ?? null })),
  );
  let sent = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = async (): Promise<void> => {
    timer = undefined;
    const books = get(now);
    const text = JSON.stringify(books);
    if (!books || text === sent) return;
    sent = text;
    await put(books).catch(() => {
      if (sent === text) sent = ''; // the next change tries again
    });
  };
  const stop = now.subscribe((books) => {
    if (books && JSON.stringify(books) !== sent) timer ??= setTimeout(() => void send(), WAIT_MS);
  });
  return () => {
    stop();
    clearTimeout(timer);
  };
}
