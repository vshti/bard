/** Several books chosen at once, on any grid or shelf: null while none are being chosen. */
import { derived, get, writable, type Readable } from 'svelte/store';
import { shownLibrary, type Book } from './app';

const ids = writable<ReadonlySet<string> | null>(null);
export const selection: Readable<ReadonlySet<string> | null> = ids;

/** The chosen ones that are still there, in the order they were chosen. */
export const selectedBooks: Readable<Book[]> = derived([ids, shownLibrary], ([$ids, $library]) => [...($ids ?? [])].map((id) => $library.books[id]).filter((b): b is Book => b !== undefined));

export const isSelecting = (): boolean => get(ids) !== null;
export const stopSelecting = (): void => ids.set(null);

/** Begins with these, or adds them. */
export function select(bookIds: string[]): void {
  ids.update((now) => new Set([...(now ?? []), ...bookIds]));
}

/** All of them in, unless they all were: then out. Without any left, choosing is over. */
export function toggleSelected(bookIds: string[]): void {
  ids.update((now) => {
    const next = new Set(now);
    const out = bookIds.every((id) => next.has(id));
    for (const id of bookIds) if (out) next.delete(id);
    else next.add(id);
    return next.size > 0 ? next : null;
  });
}
