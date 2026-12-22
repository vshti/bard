/**
 * Plan 1.2 Task 10: library helpers over nested series (owner report: books
 * in Audiobooks/Author/Series/Book could not be reached).
 */
import { describe, expect, it } from 'vitest';
import { bookStatusText, filterBooks, orderedSeriesBooks, seriesSummary } from '../../src/ui/libraryView';
import { nestedIndex, nestedLibrary, rec } from './nestedFixture';

function state(progress = {}) {
  return { library: nestedLibrary(), index: nestedIndex(), progress, downloaded: new Set<string>() };
}

describe('nested series', () => {
  it('books three levels deep appear in search and the All filter', () => {
    const all = filterBooks(state(), 'all', '').map((b) => b.id);
    expect(all).toEqual(expect.arrayContaining(['frost', 'thaw']));
    // In order: Winter Cycle's books by index.
    expect(all.indexOf('frost')).toBeLessThan(all.indexOf('thaw'));
    expect(filterBooks(state(), 'all', 'frost').map((b) => b.id)).toEqual(['frost']);
    // Search by an enclosing series' title finds the nested books too.
    expect(filterBooks(state(), 'all', 'tales of the north').map((b) => b.id)).toEqual(['frost', 'thaw']);
    expect(filterBooks(state({ thaw: rec('thaw', 0, true) }), 'finished', '').map((b) => b.id)).toEqual(['thaw']);
  });

  it('a series of series counts every book beneath it and takes the first book as its cover', () => {
    expect(seriesSummary(nestedLibrary(), 'north')).toEqual({ bookCount: 2, childCount: 1, coverBookId: 'frost' });
    expect(seriesSummary(nestedLibrary(), 'ember')).toMatchObject({ bookCount: 5, childCount: 0, coverBookId: 'kindling' });
  });

  it('series books are ordered by index, then by natural name', () => {
    expect(orderedSeriesBooks(nestedLibrary(), 'ember').map((b) => b.id)).toEqual(['kindling', 'flame', 'ash', 'ash9', 'ash10']);
  });

  it('status text is time left, Not started or Finished', () => {
    const s = state({ frost: rec('frost', 0 + 60_000), thaw: rec('thaw', 3_600_000, true) });
    expect(bookStatusText(s, s.library.books.frost!)).toBe('6h 9m left');
    expect(bookStatusText(s, s.library.books.thaw!)).toBe('Finished');
    expect(bookStatusText(s, s.library.books.lantern!)).toBe('Not started');
    // Progress but no known duration yet.
    const t = state({ ash: rec('ash', 5_000) });
    expect(bookStatusText(t, t.library.books.ash!)).toBe('Started');
  });
});
