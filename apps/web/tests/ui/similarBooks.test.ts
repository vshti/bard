/** Plan 7: books that feel like another one. */
import { describe, expect, it } from 'vitest';
import type { Book, Library } from '../../src/core/types';
import type { IndexEntry } from '../../src/core/library/index';
import { similarBooks, type Similar, type Tags } from '../../src/ui/similarBooks';
import { FROST } from './nestedFixture';

interface Given extends Tags {
  author?: string;
  title?: string;
  series?: string;
  finished?: boolean;
}

/** `id: its tags`, each by somebody else unless told. */
function similar(to: string, given: Record<string, Given>, names: Record<string, string> = {}): Similar | null {
  const books: Record<string, Book> = {};
  const index: Record<string, IndexEntry> = {};
  const library: Library = { books, series: {} } as unknown as Library;
  Object.entries(given).forEach(([id, g], i) => {
    books[id] = { ...FROST, id, title: g.title ?? id, seriesId: g.series ?? null, seriesIndex: i };
    index[id] = { bookId: id, chapters: [], meta: { title: id, author: g.author ?? `Writer of ${id}` } } as unknown as IndexEntry;
    if (g.series) (library.series[g.series] ??= { id: g.series, title: names[g.series] ?? g.series, bookIds: [] } as never).bookIds.push(id);
  });
  return similarBooks({ library, index }, books[to]!, (id) => given[id]!, (id) => given[id]!.finished ?? false);
}
const ids = (s: Similar | null): string[] => s?.books.map(({ book }) => book.id) ?? [];

describe('similar books', () => {
  it('by moods first, genres help, and what little fits is left out', () => {
    const found = similar('it', {
      it: { moods: ['Dark', 'tense', 'sad'], genres: ['Fantasy', 'War'] },
      genre: { moods: ['funny', 'relaxing'], genres: ['Fantasy', 'War'] },
      mood: { moods: ['dark', 'tense', 'sad'], genres: ['Romance'] },
      both: { moods: ['Dark ', 'tense', 'sad'], genres: ['War', 'Fantasy'] },
      little: { moods: ['funny', 'relaxing', 'hopeful', 'sad'], genres: ['Romance'] },
      nothing: {},
    });
    expect(found?.by).toBe('moods');
    expect(ids(found)).toEqual(['both', 'mood']);
    expect(found!.books[0]!.shared).toEqual(['Dark', 'tense']); // as this book has them
  });

  it('a mood that few books have tells more than one that all have', () => {
    const all = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`other${i}`, { moods: ['adventurous', `m${i}`] }]));
    const found = similar('it', {
      ...all,
      it: { moods: ['adventurous', 'dark', 'eerie', 'sad'] },
      common: { moods: ['adventurous', 'dark', 'funny', 'sad'] },
      dark: { moods: ['dark'] },
      dark2: { moods: ['dark'] },
      rare: { moods: ['adventurous', 'eerie', 'funny', 'sad'] },
    });
    expect(ids(found).slice(0, 2)).toEqual(['rare', 'common']);
    expect(found!.books[0]!.shared[0]).toBe('eerie');
  });

  it('without moods by genres, and without either not at all', () => {
    const given: Record<string, Given> = {
      it: { genres: ['Fantasy', 'War'] },
      empty: {},
      war: { moods: ['dark'], genres: ['War', 'Fantasy'] },
      one: { genres: ['Fantasy', 'Romance'] },
    };
    expect(similar('it', given)).toMatchObject({ by: 'genres', books: [{ book: { id: 'war' } }] });
    expect(similar('empty', given)).toBeNull();
    // Moods that no other book shares.
    expect(similar('war', given)).toMatchObject({ by: 'genres', books: [{ book: { id: 'it' } }] });
  });

  it('not its own series or author, and of another series the first that is not finished', () => {
    const moods = ['dark', 'tense'];
    expect(ids(similar('it', {
      it: { moods, series: 'own', author: 'Ann' },
      sister: { moods, series: 'own' },
      same: { moods, author: ' ann ' },
      a1: { moods, series: 'a', finished: true },
      a2: { moods, series: 'a' },
      a3: { moods, series: 'a' },
    }))).toEqual(['a2']);
  });

  it('a series starts with its first book, also when only a later one has moods', () => {
    const moods = ['dark', 'tense'];
    const found = similar('it', { it: { moods }, a1: { series: 'a', author: 'Bo' }, a2: { moods, series: 'a', author: 'Bo' } });
    expect(found?.books).toMatchObject([{ book: { id: 'a1' }, shared: ['dark', 'tense'] }]);
  });

  it('what is finished comes last, but is not pushed out by what fits less', () => {
    const moods = ['dark', 'tense'];
    const less = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`less${i}`, { moods: [...moods, 'sad'] }]));
    const found = ids(similar('it', { it: { moods }, ...less, done: { moods, finished: true } }));
    expect(found).toHaveLength(12);
    expect(found.at(-1)).toBe('done');
  });

  it('a book to read and to hear is one book, finished when either is', () => {
    const moods = ['dark', 'tense'];
    const one = { moods, title: 'One', author: 'Bo' };
    const two = { moods, title: 'Two', author: 'Bo' };
    expect(ids(similar('it', { it: { moods }, heard: { ...one, finished: true }, read: one, fresh: { moods } }))).toEqual(['fresh', 'heard']);
    // As a series in two folders, and with one copy alone.
    const twice = { it: { moods }, h1: { ...one, series: 'hear' }, h2: { ...two, series: 'hear' }, r1: { ...one, series: 'read' }, r2: { ...two, series: 'read' } };
    expect(ids(similar('it', twice, { hear: 'Saga', read: 'Saga' }))).toEqual(['h1']);
    expect(ids(similar('it', { it: { moods }, h1: { ...one, series: 'hear' }, alone: one }))).toEqual(['h1']);
    // Its own other copy, of which the writer isn't known.
    expect(similar('it', { it: { moods, title: 'It' }, copy: { moods, title: 'it', author: '' } })).toBeNull();
  });

  it('two words in common are not enough when the rest differs, and the first words count most', () => {
    const it = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    expect(ids(similar('it', { it: { moods: it }, few: { moods: ['x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'g', 'h'] } }))).toEqual([]);
    const found = similar('it', { it: { moods: it }, last: { moods: ['x', 'c', 'd', 'e', 'f', 'g', 'h'] }, first: { moods: ['a', 'b', 'c', 'd', 'e', 'f', 'x'] } });
    expect(ids(found)).toEqual(['first', 'last']);
  });

  it('no more than a row of them', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`b${i}`, { moods: ['dark', 'tense'] }]));
    expect(ids(similar('b0', many))).toHaveLength(12);
  });
});
