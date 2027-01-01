/** Plan 7: which books stand on Home's shelves. */
import { describe, expect, it } from 'vitest';
import type { Book, ProgressRecord } from '../../src/ui/stores/app';
import { withoutHidden } from '../../src/core/library/hidden';
import { addedAt, booksOnTrial, homeShelves, nextInSeries } from '../../src/ui/homeShelves';
import type { LibraryState } from '../../src/ui/libraryView';
import { nestedIndex, nestedLibrary, rec } from './nestedFixture';

function state(progress: ProgressRecord[] = [], change: (s: LibraryState) => void = () => {}): LibraryState {
  const s: LibraryState = {
    library: structuredClone(nestedLibrary()),
    index: nestedIndex(),
    progress: Object.fromEntries(progress.map((r) => [r.bookId, r])),
    downloaded: new Set(),
  };
  change(s);
  return s;
}
const shelvesOf = (s: LibraryState, hero?: string, day = 'today'): Record<string, string[]> =>
  Object.fromEntries(homeShelves(s, hero, day).map((x) => [x.id, x.books.map((b) => b.book.id)]));
const day = (n: number): string => `2026-12-${String(n).padStart(2, '0')}T00:00:00Z`;
const ebook = (id: string, seriesIndex: number): Book => ({
  id, kind: 'file', title: id, parts: [], epub: { fileId: id, name: `${id}.epub`, size: 1 }, seriesId: 'ember', seriesIndex, sidecars: {},
});

describe('home shelves', () => {
  it('in progress: the last used first, without the hero and without what was only opened', () => {
    const s = state([rec('lantern', 9, false, day(5)), rec('frost', 9, false, day(3)), rec('thaw', 9, false, day(4)), rec('ash', 0, false, day(6))]);
    expect(shelvesOf(s, 'lantern').reading).toEqual(['thaw', 'frost']);
  });

  it('up next: in the order it has, after what is in progress, and those books stand nowhere else', () => {
    const s = state([rec('kindling', 9, true), rec('thaw', 9)]);
    const next = [s.library.books.lantern!, s.library.books.flame!, s.library.books.thaw!];
    const shelves = homeShelves(s, 'lantern', 'today', s.library, next);
    expect(shelves.map((x) => x.id)).toEqual(['upNext', 'added', 'finished']);
    expect(shelves[0]).toMatchObject({ title: 'Up next', all: '#/up-next' });
    expect(shelves[0]!.books.map((b) => b.book.id)).toEqual(['flame', 'thaw']); // not the hero again
    expect(shelves[1]!.books.map((b) => b.book.id)).not.toContain('flame');
  });

  it('what is only tried has a shelf of its own, the last one first', () => {
    const s = state([rec('kindling', 9, true)]);
    const places = Object.fromEntries([rec('lantern', 9, false, day(5)), rec('thaw', 9, false, day(6)), rec('ash', 9, true)].map((r) => [r.bookId, r]));
    const trying = booksOnTrial(s.library, places, new Set(['lantern', 'thaw', 'ash', 'frost', 'gone']));
    expect(trying.map((b) => b.id)).toEqual(['thaw', 'lantern', 'frost']);
    const shelves = homeShelves(s, undefined, 'today', s.library, [s.library.books.thaw!], trying);
    expect(shelves[0]).toMatchObject({ id: 'trying', books: [{ book: { id: 'thaw' } }, { book: { id: 'lantern' } }, { book: { id: 'frost' } }] });
    expect(JSON.stringify(shelves.slice(1))).not.toContain('"lantern"');
  });

  it('a hidden book stands nowhere, but finished it still tells which comes next', () => {
    const s = state([rec('kindling', 9, true)]);
    const whole = s.library;
    s.library = withoutHidden(whole, new Set(['kindling']));
    const next = homeShelves(s, undefined, 'today', whole);
    expect(next[0]).toMatchObject({ id: 'next', books: [{ book: { id: 'flame' } }] });
    expect(JSON.stringify(next)).not.toContain('kindling');
  });

  it('next in a series: the one after the last finished, by its number', () => {
    const [shelf] = homeShelves(state([rec('kindling', 9, true)]), undefined, 'today');
    expect(shelf).toMatchObject({ id: 'next', books: [{ book: { id: 'flame' }, note: 'The Ember Trilogy, book 2' }] });
  });

  it('no next while another book of the series is under way, also as the hero, or when it was the last', () => {
    expect(shelvesOf(state([rec('kindling', 9, true), rec('flame', 9)]), 'flame').next).toBeUndefined();
    expect(shelvesOf(state([rec('frost', 9, true), rec('thaw', 9, true)])).next).toBeUndefined();
  });

  it('books without a number are no series to go on with, and hundreds of them take no time', () => {
    expect(shelvesOf(state([rec('ash', 9, true)])).next).toBeUndefined();
    const s = state([], ({ library: l }) => {
      for (let i = 0; i < 1500; i++) {
        l.books[`f${i}`] = { ...l.books.ash!, id: `f${i}`, title: `Tale ${i}`, seriesId: 'ember' };
        l.series.ember!.bookIds.push(`f${i}`);
      }
    });
    const before = performance.now();
    homeShelves(s, undefined, 'today');
    expect(performance.now() - before).toBeLessThan(500);
  });

  it('next is of the kind that was finished, and can be opened', () => {
    const withEbooks = (s: LibraryState): void => {
      for (const b of [ebook('e1', 1), ebook('e2', 2), ebook('e3', 3)]) {
        s.library.books[b.id] = b;
        s.library.series.ember!.bookIds.push(b.id);
      }
    };
    expect(shelvesOf(state([rec('e1', 9, true)], withEbooks)).next).toEqual(['e2']);
    const s = state([rec('e1', 9, true)], withEbooks);
    s.index.e2 = { ...s.index.frost!, bookId: 'e2', ebook: { narrated: false, locked: 'protected' } };
    expect(shelvesOf(s).next).toEqual(['e3']);
    expect(Object.values(shelvesOf(s)).flat()).not.toContain('e2');
  });

  it('recently added: by the first of its files, when that came to Drive', () => {
    const s = state([], ({ library: { books } }) => {
      books.lantern!.parts = [
        { ...books.lantern!.parts[0]!, createdTime: day(9), modifiedTime: day(1) },
        { ...books.lantern!.parts[0]!, createdTime: day(20), modifiedTime: day(1) }, // added to it later
      ];
      books.thaw!.parts[0]!.modifiedTime = day(12); // listed before Bard asked when it came
      books.ash!.parts[0]!.createdTime = 'nonsense';
    });
    expect(addedAt(s.library.books.lantern!)).toBe(Date.parse(day(9)));
    expect(addedAt(s.library.books.ash!)).toBe(0);
    expect(shelvesOf(s).added!.slice(0, 2)).toEqual(['thaw', 'lantern']);
  });

  it('something new: what is on no other shelf, the first book of a series only, and the same all day', () => {
    const s = state([], ({ library: { books } }) => {
      for (let i = 0; i < 40; i++) books[`x${i}`] = { ...books.lantern!, id: `x${i}`, parts: [{ ...books.lantern!.parts[0]!, createdTime: day(20) }] };
    });
    const { added, fresh } = shelvesOf(s);
    expect(added).toHaveLength(16);
    expect(fresh).toHaveLength(16);
    expect(fresh!.filter((id) => added!.includes(id))).toEqual([]);
    expect(fresh).toEqual(shelvesOf(s).fresh);
    expect(fresh).not.toEqual(shelvesOf(s, undefined, 'tomorrow').fresh);
    const days = Array.from({ length: 40 }, (_, i) => shelvesOf(s, undefined, `day ${i}`).fresh!).flat();
    expect(days).toContain('frost');
    expect(days).toContain('ash'); // it has no number, so it may only share the folder
    for (const later of ['thaw', 'flame']) expect(days).not.toContain(later);
  });

  it('finished: the last first; a shelf without books is not there', () => {
    const all = Object.keys(nestedLibrary().books).map((id, i) => rec(id, 9, true, day(i + 1)));
    const s = shelvesOf(state(all));
    expect(Object.keys(s)).toEqual(['finished']);
    expect(s.finished![0]).toBe(all.at(-1)!.bookId);
  });
});

describe('the next one, when a book ends', () => {
  const nextOf = (s: LibraryState, id: string, whole?: typeof s.library) => nextInSeries(s, id, whole)?.id;

  it('is the one after it that is not finished, also one that was begun', () => {
    expect(nextOf(state([rec('kindling', 9, true)]), 'kindling')).toBe('flame');
    expect(nextOf(state([rec('kindling', 9, true), rec('flame', 5)]), 'kindling')).toBe('flame');
    expect(nextOf(state([rec('kindling', 9, true), rec('flame', 9, true)]), 'kindling')).not.toBe('flame');
  });

  it('is of the same kind, and can be opened', () => {
    const s = state([], ({ library: l, index }) => {
      for (const [id, n] of [['e1', 1], ['e2', 2], ['e3', 3]] as const) {
        l.books[id] = ebook(id, n);
        l.series.ember!.bookIds.push(id);
      }
      index.e2 = { bookId: 'e2', partsKey: '', meta: { title: 'e2' }, parts: [], chapters: [], ebook: { narrated: false, locked: 'protected' } };
    });
    expect([nextOf(s, 'e1'), nextOf(s, 'kindling'), nextOf(s, 'e3')]).toEqual(['e3', 'flame', undefined]);
  });

  it('is never a hidden one, but one that is hidden still tells', () => {
    const s = state();
    const whole = s.library;
    expect(nextOf({ ...s, library: withoutHidden(whole, new Set(['kindling'])) }, 'kindling', whole)).toBe('flame');
    expect(nextOf({ ...s, library: withoutHidden(whole, new Set(['flame'])) }, 'kindling', whole)).not.toBe('flame');
  });

  it('is none for a book without a number, or without a series', () => {
    expect([nextOf(state(), 'ash'), nextOf(state(), 'lantern'), nextOf(state(), 'nowhere')]).toEqual([undefined, undefined, undefined]);
  });
});
