/** Plan 2.3: what a small player outside the page shows of the open book, and what it can ask for. */
import { derived, get, writable, type Readable } from 'svelte/store';
import type { TrayAsk, TrayLines, TrayNow } from '../platform/types';
import { linesOf, trayLines, type TrayWords } from './trayLines';
import { chapterBounds } from './progress';
import { playerBackground, trayCover, trayText } from './stores/playerPrefs';
import { controllerState, coverUrls, heardCover, hiddenBooks, indexEntries, library, pairedBooks, settings, type AppContext } from './stores/app';

/** The small player shows what was just said. */
const saidOpen = writable(false);
const mute = writable(false);

/** Null: no book is open. */
export const trayBook: Readable<Omit<TrayNow, 'text' | 'lines' | 'said' | 'background' | 'coverBehindText'> | null> = derived([controllerState, library, indexEntries, coverUrls, settings, hiddenBooks], ([st, lib, entries, covers, set, hidden]) => {
  const book = st?.bookId && (st.playing || !hidden.has(st.bookId)) ? lib.books[st.bookId] : undefined;
  if (!st || !book) return null;
  const chapters = entries[book.id]?.chapters ?? [];
  const { startMs, endMs } = chapterBounds(chapters, st.chapterIndex, st.totalMs);
  return {
    bookId: book.id,
    title: book.title,
    author: entries[book.id]?.meta?.author ?? '',
    chapter: chapters[st.chapterIndex]?.title ?? '',
    cover: covers[heardCover(covers, book.id, get(pairedBooks))] ?? null,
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

export const trayNow = (ctx: Pick<AppContext, 'controller' | 'reading' | 'sayAgain'> & Partial<Pick<AppContext, 'spoken'>>): Readable<TrayNow | null> => {
  const all = trayLines(ctx);
  // No words are fetched for a player that shows none.
  const wanted = derived([trayText, saidOpen], ([text, open]) => open || text !== 'none');
  const words = derived(wanted, (on, set: (w: TrayWords | null) => void) => (on ? all.subscribe(set) : set(null)), null);
  return derived([trayBook, words, trayText, saidOpen, ctx.sayAgain.saying, mute, playerBackground, trayCover], ([book, words, text, open, saying, mute, background, coverBehindText]) => {
    if (!book) return null;
    const narrated = !!linesOf(ctx, book.bookId);
    const { said: sentences = [], failed = false, ...lines } = words ?? {};
    return {
      ...book,
      text: narrated ? text : null,
      lines: words && text !== 'none' ? (lines as TrayLines) : null,
      said: narrated && open ? { sentences, saying, mute, failed } : null,
      background: background === 'picture' ? 'cover' : background, // its card is too small for one
      coverBehindText,
    };
  });
};

export function doForTray({ controller, jumps, reading, sayAgain, spoken }: Pick<AppContext, 'controller' | 'jumps' | 'reading' | 'sayAgain'> & Partial<Pick<AppContext, 'spoken'>>, ask: TrayAsk): void {
  if (ask.do === 'text') return trayText.set(ask.show);
  if (ask.do === 'cover') return trayCover.set(ask.behindText);
  if (ask.do === 'said') {
    mute.set(false);
    saidOpen.set(ask.open);
    if (!ask.open) sayAgain.stop();
    return;
  }
  const st = get(controllerState);
  if (!st?.bookId || st.awaitingDecision) return;
  const { skipBackMs, skipForwardMs } = get(settings);
  switch (ask.do) {
    case 'toggle': return void controller.togglePlay();
    case 'back': return void controller.skip(-skipBackMs);
    case 'forward': return void controller.skip(skipForwardMs);
    case 'seek': return void (ask.bookId === st.bookId && jumps.by(() => controller.seekBook(ask.bookMs)));
    case 'again': {
      const s = ask.bookId === st.bookId ? linesOf({ reading, spoken }, ask.bookId)?.sentence(ask.index) : undefined;
      mute.set(false);
      return void (s && sayAgain.say(s).catch(() => mute.set(true)));
    }
    case 'sleep': return controller.setSleepTimer(ask.timer);
  }
}
