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
function similar(to: string, given: Record<string, Given>): Similar | null {
  const books: Record<string, Book> = {};
  const index: Record<string, IndexEntry> = {};
  const library: Library = { books, series: {} } as unknown as Library;
  Object.entries(given).forEach(([id, g], i) => {
    books[id] = { ...FROST, id, title: g.title ?? id, seriesId: g.series ?? null, seriesIndex: i };
    index[id] = { bookId: id, chapters: [], meta: { title: id, author: g.author ?? `Writer of ${id}` } } as unknown as IndexEntry;
    if (g.series) (library.series[g.series] ??= { id: g.series, title: g.series, bookIds: [] } as never).bookIds.push(id);
  });
  return similarBooks({ library, index }, books[to]!, (id) => given[id]!, (id) => given[id]!.finished ?? false);
}
const ids = (s: Similar | null): string[] => s?.books.map(({ book }) => book.id) ?? [];

describe('similar books', () => {
  it('by moods first, genres help, and what little fits is left out', () => {
    const found = similar('it', {
      it: { moods: ['dark', 'tense', 'sad'], genres: ['Fantasy', 'War'] },
      genre: { moods: ['funny', 'relaxing'], genres: ['Fantasy', 'War'] },
      mood: { moods: ['dark', 'tense', 'sad'], genres: ['Romance'] },
      both: { moods: ['Dark ', 'tense', 'sad'], genres: ['War', 'Fantasy'] },
      little: { moods: ['funny', 'relaxing', 'hopeful', 'sad'], genres: ['Romance'] },
      nothing: {},
    });
    expect(found?.by).toBe('moods');
    expect(ids(found)).toEqual(['both', 'mood']);
    expect(found!.books[0]!.shared).toEqual(['dark', 'tense']);
  });

  it('a mood that few books have tells more than one that all have', () => {
    const all = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`other${i}`, { moods: ['adventurous', `m${i}`] }]));
    const found = similar('it', {
      ...all,
      it: { moods: ['adventurous', 'dark', 'eerie'] },
      common: { moods: ['adventurous', 'dark', 'funny'] },
      dark: { moods: ['dark'] },
      dark2: { moods: ['dark'] },
      rare: { moods: ['adventurous', 'eerie', 'funny'] },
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

  it('what is finished comes last, and a book that is there twice once', () => {
    const moods = ['dark', 'tense'];
    const twice = { title: 'Twice', author: 'Bo', moods: ['dark', 'tense', 'sad'] };
    expect(ids(similar('it', { it: { moods }, done: { moods, finished: true }, heard: { ...twice, finished: true }, read: twice }))).toEqual(['read', 'done']);
  });

  it('no more than a row of them', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`b${i}`, { moods: ['dark', 'tense'] }]));
    expect(ids(similar('b0', many))).toHaveLength(12);
  });
});
