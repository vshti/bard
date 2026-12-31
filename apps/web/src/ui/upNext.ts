/** Which books of the "Up next" list show. Pure, like `libraryView`. */
import { inOrder, type UpNext } from '../core/library/upNext';
import type { Book } from '../core/types';
import { isUnderWay, type LibraryState } from './libraryView';

/**
 * The list without what is over: a book that was finished, or is well under way, since it was put there. One that was
 * only tried stays, and one that is reset comes back.
 */
export function upNextBooks({ library, index, progress }: Omit<LibraryState, 'downloaded'>, upNext: UpNext): Book[] {
  return inOrder(upNext).flatMap((id) => {
    const book = library.books[id];
    const rec = progress[id];
    const isOver = !!rec && Date.parse(rec.updatedAt) > Date.parse(upNext.books[id]!.at) && (rec.finished || isUnderWay(index[id], rec));
    return book && !isOver ? [book] : [];
  });
}
