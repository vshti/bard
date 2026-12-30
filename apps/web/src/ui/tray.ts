/** Plan 2.3: what a small player outside the page shows of the open book, and what it can ask for. */
import { derived, get, type Readable } from 'svelte/store';
import type { TrayAsk, TrayLines, TrayNow } from '../platform/types';
import { trayLines } from './trayLines';
import { chapterBounds } from './progress';
import { animatedPlayer, playerBackground, trayText } from './stores/playerPrefs';
import { controllerState, coverUrls, heardCover, hiddenBooks, indexEntries, library, settings, type AppContext } from './stores/app';

/** Null: no book is open. */
export const trayBook: Readable<Omit<TrayNow, 'text' | 'lines' | 'background' | 'animated'> | null> = derived([controllerState, library, indexEntries, coverUrls, settings, hiddenBooks], ([st, lib, entries, covers, set, hidden]) => {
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

export const trayNow = (ctx: Pick<AppContext, 'controller' | 'reading'>): Readable<TrayNow | null> => {
  const all = trayLines(ctx);
  // No words are fetched for a player that shows none.
  const lines = derived(trayText, (text, set: (l: TrayLines | null) => void) => (text === 'none' ? set(null) : all.subscribe(set)), null);
  return derived([trayBook, lines, trayText, playerBackground, animatedPlayer], ([book, lines, text, background, animated]) =>
    book && { ...book, text: ctx.reading.heard(book.bookId) ? text : null, lines, background, animated });
};

export function doForTray({ controller, jumps }: Pick<AppContext, 'controller' | 'jumps'>, ask: TrayAsk): void {
  if (ask.do === 'text') return trayText.set(ask.show);
  const st = get(controllerState);
  if (!st?.bookId || st.awaitingDecision) return;
  const { skipBackMs, skipForwardMs } = get(settings);
  switch (ask.do) {
    case 'toggle': return void controller.togglePlay();
    case 'back': return void controller.skip(-skipBackMs);
    case 'forward': return void controller.skip(skipForwardMs);
    case 'seek': return void (ask.bookId === st.bookId && jumps.by(() => controller.seekBook(ask.bookMs)));
    case 'sleep': return controller.setSleepTimer(ask.timer);
  }
}
