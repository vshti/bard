/** Where a book is in Drive, as names of folders. Empty where that isn't known. */
import { pathIn } from './bookFacts';
import { getAppContext } from './stores/app';

export async function findPath(bookId: string): Promise<string> {
  const ctx = getAppContext();
  if (!ctx) return '';
  try {
    const { trees, old } = await ctx.scanner.cached(ctx.getRootIds());
    const isOld = (treeId: string): boolean => old.includes(treeId);
    // Of a folder that is gone, only where nothing else has the book.
    for (const tree of [...trees.filter((t) => !isOld(t.id)), ...trees.filter((t) => isOld(t.id))]) {
      const names = pathIn(tree, bookId);
      if (names) return names.join(' / ');
    }
  } catch {
    // It is left out then.
  }
  return '';
}
