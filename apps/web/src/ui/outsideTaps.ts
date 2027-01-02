/**
 * Plan 3.3: a tap on Android's widget shows its book in the player, playing or paused as it was. Plan 3.2: one on the
 * notification of a download shows the Downloads screen. A book in the menu of Bard's icon goes on, heard or read, and one asked for by voice is heard.
 */
import { get } from 'svelte/store';
import { SETUP_PATH } from '../core/setup/code';
import { library, openAndShow, type AppContext } from './stores/app';

/** Until the way back is called. A book that is no longer in the library leaves Bard where it is. */
export function installOutsideTaps(ctx: AppContext): () => void {
  const find = (bookId: string) => get(library).books[bookId];
  return (
    ctx.outsideTaps?.handle({
      book: (bookId) => {
        const book = find(bookId);
        if (book) void openAndShow(book, { plays: false, as: 'listen' });
      },
      goOn: (bookId) => {
        const book = find(bookId);
        if (book) void openAndShow(book);
      },
      listen: (bookId) => {
        const book = find(bookId);
        if (book) void openAndShow(book, { as: 'listen' });
      },
      downloads: () => (location.hash = '#/downloads'),
      setup: (code) => (location.hash = SETUP_PATH + code),
    }) ?? (() => {})
  );
}
