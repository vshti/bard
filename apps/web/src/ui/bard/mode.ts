/** Bard mode: whether it is on, and which world the open book is in. All that Bard itself loads of it while it is off. */
import { derived, readable, type Readable, type Writable } from 'svelte/store';
import { BARD_MODE_KEY, BARD_WORLD_KEY } from '../../platform/web/storageKeys';
import { saidOf } from '../bookFacts';
import { continueBook } from '../libraryView';
import { controllerState, getAppContext, indexEntries, library, progressByBook, shownLibrary } from '../stores/app';
import { eInk } from '../stores/eInk';
import { persistedStore } from '../stores/playerPrefs';
import { WORLDS, worldOf, type WorldId } from './worlds';

export type WorldChoice = 'book' | WorldId;

/** Off, but for a build that is made to try it. */
export const bardMode: Writable<boolean> = persistedStore(BARD_MODE_KEY, import.meta.env.VITE_BARD_MODE === 'on', (raw) => (raw === 'true' ? true : raw === 'false' ? false : null));
/** Not on an e-ink screen: there nothing may move. */
export const bardOn: Readable<boolean> = derived([bardMode, eInk], ([on, ink]) => on && !ink);
export const worldChoice: Writable<WorldChoice> = persistedStore<WorldChoice>(BARD_WORLD_KEY, 'book', (raw) =>
  raw === 'book' || WORLDS.some((w) => w.id === raw) ? (raw as WorldChoice) : null,
);

/** The open book's world; without one, that of the book that Home offers to go on with. */
export function bookWorld(): Readable<WorldId> {
  const hardcover = getAppContext()?.hardcover;
  const links = hardcover?.links ?? readable({} as Record<string, never>);
  const openId = derived(controllerState, (st) => st?.bookId ?? null);
  return derived([worldChoice, openId, shownLibrary, library, indexEntries, progressByBook, links], ([choice, open, shown, lib, index, progress, all]) => {
    if (choice !== 'book') return choice;
    const book = (open && lib.books[open]) || continueBook({ library: shown, index, progress, downloaded: new Set() });
    if (!book) return 'fantasy';
    const { genres, moods } = saidOf(index[book.id], hardcover?.stateOf(all[book.id], progress[book.id])?.details);
    return worldOf({ id: book.id, title: book.title, genres, moods });
  });
}
