/** Plan 2.3: what a small player outside the page shows of the open book, and what it can ask for. */
import { derived, get, type Readable } from 'svelte/store';
import type { TrayAsk, TrayNow } from '../platform/types';
import { bardOn, bookWorld } from './bard/mode';
import { trayLines } from './trayLines';
import { chapterBounds } from './progress';
import { controllerState, coverUrls, heardCover, hiddenBooks, indexEntries, library, settings, type AppContext } from './stores/app';

/** Null: no book is open. */
export const trayBook: Readable<Omit<TrayNow, 'lines'> | null> = derived([controllerState, library, indexEntries, coverUrls, settings, hiddenBooks], ([st, lib, entries, covers, set, hidden]) => {
  const book = st?.bookId && (st.playing || !hidden.has(st.bookId)) ? lib.books[st.bookId] : undefined;
  if (!st || !book) return null;
  const chapters = entries[book.id]?.chapters ?? [];
  const { startMs, endMs } = chapterBounds(chapters, st.chapterIndex, st.totalMs);
  return {
    bookId: book.id,
    title: book.title,
    chapter: chapters[st.chapterIndex]?.title ?? '',
    cover: covers[heardCover(covers, book.id)] ?? null,
    startMs,
    endMs,
    bookMs: st.bookMs,
    playing: st.playing,
    locked: st.awaitingDecision,
    skipBackMs: set.skipBackMs,
    skipForwardMs: set.skipForwardMs,
    sleep: st.sleep ?? null,
    sleepRemainingMs: st.sleepRemainingMs,
  };
});

export const trayNow = (ctx: Pick<AppContext, 'controller' | 'reading'>): Readable<TrayNow | null> =>
  derived([trayBook, trayLines(ctx), bardOn, bookWorld()], ([book, lines, on, world]) => book && { ...book, lines, ...(on ? { bard: world } : {}) });

/** The small player leaves room for lines, before it opens. */
export const trayHasLines = ({ reading }: Pick<AppContext, 'reading'>): Readable<boolean> =>
  derived(controllerState, (st) => !!st?.bookId && !!reading.heard(st.bookId));

export function doForTray({ controller }: Pick<AppContext, 'controller'>, ask: TrayAsk): void {
  const st = get(controllerState);
  if (!st?.bookId || st.awaitingDecision) return;
  const { skipBackMs, skipForwardMs } = get(settings);
  switch (ask.do) {
    case 'toggle': return void controller.togglePlay();
    case 'back': return void controller.skip(-skipBackMs);
    case 'forward': return void controller.skip(skipForwardMs);
    case 'seek': return void (ask.bookId === st.bookId && controller.seekBook(ask.bookMs));
    case 'sleep': return controller.setSleepTimer(ask.timer);
  }
}
