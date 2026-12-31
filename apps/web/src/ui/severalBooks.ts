/** What is done to several books at once. Each goes the way that its own menu takes. */
import { get } from 'svelte/store';
import { runPool } from '../app/pool';
import { isEbook } from '../core/types';
import { downloadedIds, downloadStates, indexEntries, justHidden, platformHas, progressByBook, resetDone, severalDone, type AppContext, type Book } from './stores/app';

/** A browser gets no more at a time; the apps have a queue of their own. */
const AT_ONCE = 2;

export const countText = (n: number): string => `${n} ${n === 1 ? 'book' : 'books'}`;

/** A protected ebook, or a damaged one, can only be hidden. */
export const usable = (books: Book[]): Book[] => books.filter((b) => !get(indexEntries)[b.id]?.ebook?.locked);

/** What is neither here nor on its way. */
export const toDownload = (books: Book[]): Book[] => usable(books).filter((b) => !get(downloadedIds).has(b.id) && get(downloadStates)[b.id]?.state !== 'downloading');

function tell(text: string, undo?: () => Promise<void>): void {
  justHidden.set(null); // the bar tells of what was done last
  resetDone.set(null);
  severalDone.set({ text, undo });
}

/** Of an ebook the text only, as a narration is large: that one is asked for in the book's own menu. */
export function downloadSeveral(ctx: Pick<AppContext, 'downloads'>, books: Book[]): void {
  const list = toDownload(books);
  if (list.length === 0) return;
  const { phoneSettings, desktop } = get(platformHas);
  // Each tells of its own failure on its tile and in Downloads.
  void runPool(list, phoneSettings || desktop ? list.length : AT_ONCE, (b) => ctx.downloads.download(b, isEbook(b) ? { narration: false } : undefined).catch(() => {}));
  tell(`Downloading ${countText(list.length)}`);
}

export async function removeSeveral(ctx: Pick<AppContext, 'downloads'>, books: Book[]): Promise<void> {
  const list = books.filter((b) => get(downloadedIds).has(b.id));
  let failed = 0;
  for (const b of list) await ctx.downloads.remove(b.id).catch(() => failed++);
  tell(failed ? `Couldn't remove the download of ${countText(failed)}` : `Downloads of ${countText(list.length)} removed`);
}

const isFinished = (b: Book): boolean => get(progressByBook)[b.id]?.finished ?? false;

/** One after another: each is stored before the next. Those that were so already stay out of it, and of Undo. */
export async function finishSeveral(ctx: Pick<AppContext, 'services'>, books: Book[], finished: boolean): Promise<void> {
  const mark = async (list: Book[], as: boolean): Promise<Book[]> => {
    const done: Book[] = [];
    for (const b of list) {
      await ctx.services.markFinished(b.id, as).then(() => done.push(b), () => {});
    }
    return done;
  };
  const list = usable(books).filter((b) => isFinished(b) !== finished);
  const done = await mark(list, finished);
  if (done.length < list.length) return tell(`Couldn't mark ${countText(list.length - done.length)}. Try again.`, done.length ? () => mark(done, !finished).then(() => {}) : undefined);
  tell(`${countText(done.length)} marked ${finished ? 'finished' : 'unfinished'}`, async () => {
    if ((await mark(done, !finished)).length < done.length) throw new Error('Not all could be marked');
  });
}
