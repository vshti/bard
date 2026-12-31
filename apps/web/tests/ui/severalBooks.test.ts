import { get } from 'svelte/store';
import { beforeEach, expect, it, vi } from 'vitest';
import { downloadSeveral, finishSeveral, toDownload } from '../../src/ui/severalBooks';
import { downloadedIds, downloadStates, hiddenBooks, indexEntries, library, platformHas, severalDone, WEB_FEATURES, type Book } from '../../src/ui/stores/app';
import { select, selectedBooks, selection, stopSelecting, toggleSelected } from '../../src/ui/stores/selection';

const book = (id: string, over = {}) => ({ id, title: id, kind: 'file', parts: [], seriesId: null, seriesIndex: null, sidecars: {}, ...over }) as unknown as Book;
const all = ['a', 'b', 'c', 'd'].map((id) => book(id)).concat(book('e', { epub: { fileId: 'e', size: 1 } }), book('locked', { epub: { fileId: 'l', size: 1 } }));

beforeEach(() => {
  stopSelecting();
  hiddenBooks.set(new Set());
  library.set({ rootId: 'r', books: Object.fromEntries(all.map((b) => [b.id, b])), series: {}, top: [] });
  indexEntries.set({ locked: { ebook: { locked: 'protected' } } } as never);
  downloadedIds.set(new Set(['a']));
  downloadStates.set({ b: { state: 'downloading', bytesDone: 0, bytesTotal: 1 } });
  platformHas.set(WEB_FEATURES);
});

it('a series goes in whole, and out only when it was whole; without any the choosing ends', () => {
  select(['a']);
  toggleSelected(['a', 'b']);
  expect([...get(selection)!]).toEqual(['a', 'b']);
  toggleSelected(['a', 'b']);
  expect(get(selection)).toBeNull();
});

it('forgets one that was hidden meanwhile', () => {
  select(['a', 'b']);
  hiddenBooks.set(new Set(['a']));
  expect(get(selectedBooks).map((b) => b.id)).toEqual(['b']);
});

it('downloads what is neither here nor on its way, two at a time in a browser, an ebook without its narration', async () => {
  expect(toDownload(all).map((b) => b.id)).toEqual(['c', 'd', 'e']);
  const ends: Array<() => void> = [];
  const download = vi.fn((_: Book, _opts?: object) => new Promise<void>((done) => ends.push(done)));
  downloadSeveral({ downloads: { download } } as never, all);
  expect(get(severalDone)?.text).toBe('Downloading 3 books');
  expect(download).toHaveBeenCalledTimes(2);
  ends[0]!();
  await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(3));
  expect(download.mock.calls[2]![1]).toEqual({ narration: false });
});

it('says how many could not be marked, and Undo is for the others', async () => {
  const markFinished = vi.fn(async (id: string, _: boolean) => {
    if (id === 'b') throw new Error('disk');
  });
  await finishSeveral({ services: { markFinished } } as never, [all[0]!, all[1]!, all[5]!], true);
  expect(get(severalDone)?.text).toBe("Couldn't mark 1 book. Try again.");
  await get(severalDone)!.undo!();
  expect(markFinished.mock.calls).toEqual([['a', true], ['b', true], ['a', false]]);
});
