/** Plan 3.3: a tap on Android's widget shows its book in the player, playing or paused as it was. */
import { get } from 'svelte/store';
import { library, openAndShow, type AppContext } from './stores/app';

/** Until the way back is called. A book that is no longer in the library leaves Bard where it is. */
export function installWidgetTaps(ctx: AppContext): () => void {
  return (
    ctx.widgetTaps?.handle((bookId) => {
      const book = get(library).books[bookId];
      if (book) void openAndShow(book, { plays: false });
    }) ?? (() => {})
  );
}
